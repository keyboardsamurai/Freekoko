import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  onTtsChunk,
  onTtsDone,
  onTtsError,
  readHistoryWav,
  saveHistoryWav,
} from '../lib/ipc';
import type { HistoryItem } from '../lib/types';
import { DEFAULT_SAMPLE_RATE } from '@shared/types';
import { stopPreview, usePreviewStore } from '../store/usePreviewStore';
import { Icon } from './Icon';

interface StreamingSource {
  requestId: string;
  /** Optimistic sample rate; the real value comes in with each chunk. */
  sampleRate: number;
  totalChunks: number | null;
}

interface Props {
  historyItemId: string | null;
  /** Text the clip speaks. */
  text?: string;
  /** Voice, model and speed. */
  label?: string;
  /** Static playback starts from 0 whenever this changes; 0 loads the item
   * without playing it. */
  playCount?: number;
  /** Set while the clip is being generated. */
  progress?: { received: number; total: number | null };
  /** Generation was stopped before the end. */
  partial?: boolean;
  /** Recording that Save Audio… writes out; without one, Save is hidden. */
  saveItemId?: string;
  onClose?: () => void;
  /**
   * When provided AND `historyItemId` is null, the player enters streaming
   * mode: it lazily creates an `AudioContext`, subscribes to `tts:chunk`
   * events filtered by `requestId`, and schedules each PCM chunk for
   * playback. On `tts:done`, the parent should set `historyItemId` to the
   * returned item's id so the player swaps to static-playback mode.
   */
  streamingSource?: StreamingSource;
  /** Called when the streaming generation completes (either fully or as a partial). */
  onStreamDone?: (item: HistoryItem) => void;
}

/** Inter-chunk silence (in seconds) — must match main-process WAV assembly. */
const INTER_CHUNK_SILENCE_SECONDS = 0.15;
/** Lead time before scheduling the first source, gives the audio thread headroom. */
const FIRST_CHUNK_LEAD_SECONDS = 0.05;

/** Elements that use Space themselves. */
const SPACE_OWNERS =
  'input, textarea, select, button, a, summary, [contenteditable], [role="option"], [role="listbox"]';

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

type AudioContextCtor = typeof AudioContext;
function getAudioContextCtor(): AudioContextCtor | null {
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function AudioPlayer({
  historyItemId,
  text,
  label,
  playCount = 0,
  progress,
  partial,
  saveItemId,
  onClose,
  streamingSource,
  onStreamDone,
}: Props) {
  // Tagged with its item so that a clip never plays under the next one's name.
  const [loaded, setLoaded] = useState<{ id: string; url: string } | null>(null);
  const url = loaded && loaded.id === historyItemId ? loaded.url : null;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Transport state
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [dragging, setDragging] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrubRef = useRef<HTMLDivElement | null>(null);

  // Streaming-mode refs (only meaningful when `streamingSource` is set and
  // `historyItemId` is null).
  const ctxRef = useRef<AudioContext | null>(null);
  const startedAtRef = useRef<number>(0);
  const nextStartTimeRef = useRef<number>(0);
  // Slots are nulled as each source finishes playing so its AudioBuffer
  // (full Float32 PCM — ~5.8 MB/min) can be GC'd mid-stream; the array
  // length stays intact because the done-handoff logic counts slots.
  const sourcesRef = useRef<(AudioBufferSourceNode | null)[]>([]);
  const lastSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const streamDoneRef = useRef<boolean>(false);
  const chunksReceivedRef = useRef<number>(0);
  const totalChunksKnownRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  // Handoff coordination: `pendingDoneItemRef` holds the persisted item
  // that tts:done delivered; `finalHandoffFiredRef` guarantees at-most-one
  // onStreamDone call per stream (and suppresses firing during teardown);
  // `endedCountRef` tracks how many scheduled buffer sources have ended,
  // so a late tts:done (arriving after the last source already finished
  // playing — rare but possible) still produces a handoff.
  const pendingDoneItemRef = useRef<HistoryItem | null>(null);
  const finalHandoffFiredRef = useRef<boolean>(false);
  const endedCountRef = useRef<number>(0);
  const userPausedRef = useRef<boolean>(false);
  const onStreamDoneRef = useRef(onStreamDone);
  useEffect(() => {
    onStreamDoneRef.current = onStreamDone;
  }, [onStreamDone]);

  const isStreaming = !!streamingSource && !historyItemId;

  // --- Load audio bytes (static playback) -------------------------------
  useEffect(() => {
    let alive = true;
    let createdUrl: string | null = null;

    if (!historyItemId) return;

    setError(null);
    readHistoryWav(historyItemId)
      .then((bytes) => {
        if (!alive) return;
        if (!bytes) {
          setError('Audio file is missing.');
          return;
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: 'audio/wav' });
        createdUrl = URL.createObjectURL(blob);
        setLoaded({ id: historyItemId, url: createdUrl });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Failed to load audio');
      });

    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
      // The <audio> element goes away without firing `pause`.
      setLoaded(null);
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
    };
  }, [historyItemId]);

  // --- Play on request ---------------------------------------------------
  useEffect(() => {
    if (url && playCount > 0 && audioRef.current) {
      audioRef.current.currentTime = 0;
      const p = audioRef.current.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }, [url, playCount]);

  // --- Streaming mode: AudioContext lifecycle ---------------------------
  useEffect(() => {
    if (!streamingSource || historyItemId) return;
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      setError('Audio playback is not supported in this environment.');
      return;
    }

    // Reset state for a fresh stream.
    setError(null);
    setIsPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    chunksReceivedRef.current = 0;
    totalChunksKnownRef.current = streamingSource.totalChunks;
    streamDoneRef.current = false;
    startedAtRef.current = 0;
    nextStartTimeRef.current = 0;
    sourcesRef.current = [];
    lastSourceRef.current = null;
    activeRequestIdRef.current = streamingSource.requestId;
    pendingDoneItemRef.current = null;
    finalHandoffFiredRef.current = false;
    endedCountRef.current = 0;
    userPausedRef.current = false;

    /**
     * Fires `onStreamDone` exactly once. Called from two sites:
     *  - the final scheduled source's `onended` (normal case)
     *  - the `tts:done` handler, if all scheduled sources have already
     *    ended by the time the main process signals completion (race).
     * Guarded so effect teardown can null out `activeRequestIdRef` to
     * prevent spurious handoffs during unmount.
     */
    const triggerFinalHandoff = () => {
      if (finalHandoffFiredRef.current) return;
      if (activeRequestIdRef.current !== streamingSource.requestId) return;
      const item = pendingDoneItemRef.current;
      if (!item) return;
      finalHandoffFiredRef.current = true;
      onStreamDoneRef.current?.(item);
    };

    const ctx = new Ctor({ sampleRate: streamingSource.sampleRate });
    ctxRef.current = ctx;

    const onState = () => {
      const running = ctx.state === 'running';
      setIsPlaying(running);
      if (running) {
        stopPreview();
        scheduleRaf();
      }
    };
    ctx.onstatechange = onState;

    // Resume on first user gesture if the context is auto-suspended (Chrome
    // autoplay policies). Electron is usually permissive but this is cheap.
    // Never undo a pause the user asked for.
    const resumeOnGesture = () => {
      if (ctx.state === 'suspended' && !userPausedRef.current) {
        ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', resumeOnGesture, { once: true });
    window.addEventListener('keydown', resumeOnGesture, { once: true });

    const scheduleRaf = () => {
      if (rafRef.current != null) return;
      const tick = () => {
        rafRef.current = null;
        const c = ctxRef.current;
        if (!c) return;
        const elapsed = c.currentTime - startedAtRef.current;
        // Snap to duration when stream is done and final source has played.
        if (streamDoneRef.current) {
          const total = nextStartTimeRef.current - startedAtRef.current;
          if (elapsed >= total) {
            setCurrentTime(total);
            return;
          }
        }
        if (startedAtRef.current > 0) {
          setCurrentTime(Math.max(0, elapsed));
        }
        if (c.state === 'running') {
          rafRef.current = requestAnimationFrame(tick);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    // Subscribe to stream events.
    const offChunk = onTtsChunk((evt) => {
      if (evt.requestId !== activeRequestIdRef.current) return;
      const c = ctxRef.current;
      if (!c) return;
      try {
        const pcm = new Float32Array(
          evt.pcm.buffer,
          evt.pcm.byteOffset,
          evt.pcm.byteLength / 4
        );
        if (pcm.length === 0) return;
        const buf = c.createBuffer(1, pcm.length, evt.sampleRate);
        // copyToChannel exists on real BaseAudioBuffer; guard for stubs.
        // The view's backing buffer is always a plain ArrayBuffer at the IPC
        // boundary (structured-clone); the cast satisfies strict lib.dom.
        if (typeof (buf as AudioBuffer).copyToChannel === 'function') {
          (buf as AudioBuffer).copyToChannel(
            pcm as Float32Array<ArrayBuffer>,
            0
          );
        }
        const src = c.createBufferSource();
        src.buffer = buf;
        src.connect(c.destination);
        if (nextStartTimeRef.current === 0) {
          const start = c.currentTime + FIRST_CHUNK_LEAD_SECONDS;
          startedAtRef.current = start;
          nextStartTimeRef.current = start;
        }
        const startAt = nextStartTimeRef.current;
        try {
          src.start(startAt);
        } catch {
          // Some stubs don't implement start(). Swallow for resilience.
        }
        const slotIndex = sourcesRef.current.length;
        sourcesRef.current.push(src);
        lastSourceRef.current = src;
        nextStartTimeRef.current =
          startAt + buf.duration + INTER_CHUNK_SILENCE_SECONDS;
        chunksReceivedRef.current += 1;
        if (evt.totalChunks > 0) {
          totalChunksKnownRef.current = evt.totalChunks;
        }
        // Every scheduled source reports its end so we can tell when all
        // scheduled PCM has actually played. When the final source ends
        // AFTER `tts:done` has arrived, that's the moment to hand off to
        // static-playback mode.
        src.onended = () => {
          endedCountRef.current += 1;
          if (
            streamDoneRef.current &&
            lastSourceRef.current === src &&
            ctxRef.current
          ) {
            setIsPlaying(false);
            const total =
              nextStartTimeRef.current - startedAtRef.current;
            setCurrentTime(total);
            triggerFinalHandoff();
          }
          // This source has played out — drop its AudioBuffer so the PCM
          // can be GC'd during long streams. Only null the slot (length is
          // load-bearing for the scheduled-count check in tts:done).
          try {
            src.disconnect();
          } catch {
            /* already disconnected */
          }
          sourcesRef.current[slotIndex] = null;
        };
        // Update the displayed (growing) duration estimate.
        setDuration(nextStartTimeRef.current - startedAtRef.current);
        scheduleRaf();
      } catch (err) {
        console.error('AudioPlayer: failed to schedule chunk', err);
      }
    });

    const offDone = onTtsDone((evt) => {
      if (evt.requestId !== activeRequestIdRef.current) return;
      streamDoneRef.current = true;
      pendingDoneItemRef.current = evt.item;
      // Snap to the exact duration once we know sampleCount.
      if (evt.item.sampleCount > 0) {
        setDuration(
          evt.item.sampleCount / (evt.item.sampleRate ?? DEFAULT_SAMPLE_RATE)
        );
      }
      // Race: if every scheduled source has already fired onended before
      // tts:done arrived (can happen on very short inputs or if persistence
      // lags), trigger the handoff right now — otherwise no `onended` will
      // fire again and we'd strand the player in streaming mode.
      const scheduled = sourcesRef.current.length;
      if (scheduled > 0 && endedCountRef.current >= scheduled) {
        setIsPlaying(false);
        const total = nextStartTimeRef.current - startedAtRef.current;
        setCurrentTime(total);
        triggerFinalHandoff();
      }
    });

    const offErr = onTtsError((evt) => {
      if (evt.requestId !== activeRequestIdRef.current) return;
      if (evt.code === 'aborted') return; // user-driven, silent
      setError(evt.message || 'Streaming generation failed.');
    });

    return () => {
      // Suppress the handoff before stopping sources: `s.stop()` below
      // can synchronously invoke `onended`, which would otherwise race the
      // static-mode transition (e.g., if the parent started a new stream
      // or unmounted).
      finalHandoffFiredRef.current = true;
      activeRequestIdRef.current = null;
      offChunk();
      offDone();
      offErr();
      window.removeEventListener('pointerdown', resumeOnGesture);
      window.removeEventListener('keydown', resumeOnGesture);
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      // Stop any in-flight buffer sources (played-out slots are null).
      for (const s of sourcesRef.current) {
        if (!s) continue;
        try {
          s.stop();
        } catch {
          /* already stopped or not yet started */
        }
        try {
          s.disconnect();
        } catch {
          /* */
        }
      }
      sourcesRef.current = [];
      lastSourceRef.current = null;
      try {
        ctx.onstatechange = null;
      } catch {
        /* */
      }
      try {
        ctx.close();
      } catch {
        /* already closed */
      }
      ctxRef.current = null;
      setIsPlaying(false);
    };
    // We intentionally key the effect on requestId only — re-running on
    // every prop tick would tear down the AudioContext mid-stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamingSource?.requestId, historyItemId]);

  // --- Voice previews hold playback ---------------------------------------
  const previewing = usePreviewStore((s) => s.playing !== null);
  useEffect(() => {
    if (!previewing) return;
    const ctx = ctxRef.current;
    if (ctx?.state === 'running') {
      userPausedRef.current = true;
      ctx.suspend().catch(() => {});
      return () => {
        if (ctx.state === 'closed') return;
        userPausedRef.current = false;
        ctx.resume().catch(() => {});
      };
    }
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
      return () => {
        if (audio.isConnected) audio.play().catch(() => {});
      };
    }
  }, [previewing]);

  // --- Save --------------------------------------------------------------
  async function handleSave() {
    if (!saveItemId || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await saveHistoryWav(saveItemId);
      if (!res.ok && !res.canceled) setError('Couldn’t save the audio.');
    } finally {
      setSaving(false);
    }
  }

  // --- Transport handlers ------------------------------------------------
  const togglePlay = useCallback(() => {
    if (isStreaming) {
      const c = ctxRef.current;
      if (!c) return;
      userPausedRef.current = c.state === 'running';
      if (userPausedRef.current) {
        c.suspend().catch(() => {});
      } else {
        c.resume().catch(() => {});
      }
      return;
    }
    const a = audioRef.current;
    if (!a) return;
    if (a.paused || a.ended) {
      const p = a.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else {
      a.pause();
    }
  }, [isStreaming]);

  // --- Keyboard: Space and Cmd+S, from any view ----------------------------
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.metaKey) {
        if (e.key.toLowerCase() === 's' && saveItemId) {
          e.preventDefault();
          void handleSave();
        }
        return;
      }
      if (e.key !== ' ' || (e.target as Element | null)?.closest?.(SPACE_OWNERS)) return;
      e.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const seekToRatio = useCallback((ratio: number) => {
    const a = audioRef.current;
    if (!a) return;
    const d = a.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    a.currentTime = clamped * d;
    setCurrentTime(a.currentTime);
  }, []);

  const ratioFromPointer = useCallback(
    (clientX: number): number => {
      const el = scrubRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      return (clientX - rect.left) / rect.width;
    },
    [],
  );

  const handleScrubPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!url || isStreaming) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      seekToRatio(ratioFromPointer(e.clientX));
    },
    [isStreaming, ratioFromPointer, seekToRatio, url],
  );

  const handleScrubPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragging || isStreaming) return;
      seekToRatio(ratioFromPointer(e.clientX));
    },
    [dragging, isStreaming, ratioFromPointer, seekToRatio],
  );

  const handleScrubPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDragging(false);
    },
    [],
  );

  const handleScrubKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (isStreaming) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          togglePlay();
        }
        return;
      }
      const a = audioRef.current;
      if (!a || !url) return;
      const step = 5; // seconds
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        a.currentTime = Math.max(0, a.currentTime - step);
        setCurrentTime(a.currentTime);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        a.currentTime = Math.min(a.duration || 0, a.currentTime + step);
        setCurrentTime(a.currentTime);
      } else if (e.key === 'Home') {
        e.preventDefault();
        a.currentTime = 0;
        setCurrentTime(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (Number.isFinite(a.duration)) {
          a.currentTime = a.duration;
          setCurrentTime(a.duration);
        }
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        togglePlay();
      }
    },
    [isStreaming, togglePlay, url],
  );

  // --- Audio element events ---------------------------------------------
  const handleLoadedMetadata = () => {
    const a = audioRef.current;
    if (!a) return;
    setDuration(Number.isFinite(a.duration) ? a.duration : 0);
  };
  const handleTimeUpdate = () => {
    const a = audioRef.current;
    if (!a || dragging) return;
    setCurrentTime(a.currentTime);
  };
  const handlePlay = () => {
    setIsPlaying(true);
    stopPreview();
  };
  const handlePause = () => setIsPlaying(false);
  const handleEnded = () => {
    setIsPlaying(false);
    setCurrentTime(duration);
  };

  // Render guard — neither static nor streaming source available.
  if (!historyItemId && !isStreaming) return null;

  const generating = !!progress;
  const progressRatio =
    duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const progressPct = `${progressRatio * 100}%`;
  const transportDisabled = isStreaming ? !ctxRef.current : !url;
  const total = generating ? '–:––' : formatTime(duration);
  const generatedRatio = progress?.total ? progress.received / progress.total : 0;

  let status: string | null = null;
  if (progress) {
    status =
      progress.total && progress.received > 0
        ? `Generating… part ${progress.received} of ${progress.total}`
        : 'Generating…';
  } else if (partial) {
    status = 'Stopped · partial audio';
  }

  let seekHint: string | undefined;
  if (generating) seekHint = 'Seeking is available when generation finishes';
  else if (isStreaming) seekHint = 'Seeking is available when playback finishes';

  return (
    <div className="audio-player">
      {generating && (
        <div
          className="audio-progress"
          role="progressbar"
          aria-label="Generation progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(generatedRatio * 100)}
        >
          <div style={{ transform: `scaleX(${generatedRatio})` }} />
        </div>
      )}
      {url && (
        <audio
          ref={audioRef}
          src={url}
          preload="auto"
          onLoadedMetadata={handleLoadedMetadata}
          onDurationChange={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          onPlay={handlePlay}
          onPause={handlePause}
          onEnded={handleEnded}
          hidden
        />
      )}
      {/* aria-disabled, not disabled: the handoff passes through a moment
          without a source, and that must not drop keyboard focus. */}
      <button
        type="button"
        className="audio-playpause"
        onClick={togglePlay}
        aria-disabled={transportDisabled || undefined}
        data-state={isPlaying ? 'playing' : 'paused'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        title={isPlaying ? 'Pause' : 'Play'}
      >
        <Icon name={isPlaying ? 'pause' : 'play'} />
      </button>
      <span className="audio-time" aria-hidden>
        {formatTime(currentTime)}
      </span>
      <div
        ref={scrubRef}
        className="audio-scrub"
        role="slider"
        tabIndex={transportDisabled && !isStreaming ? -1 : 0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, Math.round(duration))}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={
          generating
            ? formatTime(currentTime)
            : `${formatTime(currentTime)} of ${total}`
        }
        aria-disabled={transportDisabled || isStreaming || undefined}
        title={seekHint}
        data-dragging={dragging || undefined}
        onPointerDown={handleScrubPointerDown}
        onPointerMove={handleScrubPointerMove}
        onPointerUp={handleScrubPointerUp}
        onPointerCancel={handleScrubPointerUp}
        onKeyDown={handleScrubKeyDown}
      >
        <div className="audio-scrub-track">
          <div className="audio-scrub-fill" style={{ width: progressPct }} />
        </div>
        <div className="audio-scrub-thumb" style={{ left: progressPct }} />
      </div>
      <span className="audio-time" aria-hidden>
        {total}
      </span>
      <div className="audio-info">
        {error ? (
          <span className="audio-text audio-error" role="alert" title={error}>
            {error}
          </span>
        ) : status ? (
          <span className="audio-status">{status}</span>
        ) : (
          <span className="audio-text" title={text}>
            “{text}”
          </span>
        )}
        <span className="audio-label" title={label}>
          {label}
        </span>
      </div>
      {saveItemId && (
        <button
          type="button"
          className="btn"
          onClick={() => void handleSave()}
          disabled={saving}
          title="Save Audio… (⌘S)"
        >
          {saving ? 'Saving…' : 'Save Audio…'}
        </button>
      )}
      <button
        type="button"
        className="btn btn-icon"
        onClick={onClose}
        disabled={generating}
        aria-label="Close"
        title="Close"
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
