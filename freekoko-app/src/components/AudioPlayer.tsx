import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import {
  onTtsChunk,
  onTtsDone,
  onTtsError,
  readHistoryWav,
  saveHistoryWav,
} from '../lib/ipc';
import { friendlyError } from '../lib/errors';
import { formatDuration } from '../lib/format';
import type { HistoryItem } from '../lib/types';
import { DEFAULT_SAMPLE_RATE } from '@shared/types';
import type { PlayerControls } from '../store/usePlayerStore';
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
  /** Takes Space and ⌘S; off while the bar is hidden. */
  keys?: boolean;
  /** Where the clip comes from; opens that view. */
  source?: ReactNode;
  /** Text the clip speaks. */
  text?: string;
  /** Voice and language. */
  label?: string;
  /** "1.0×". */
  speed?: string;
  /** Static playback starts from 0 whenever this changes; 0 loads the item
   * without playing it. */
  playCount?: number;
  /** Set while the clip is being generated. */
  progress?: { received: number; total: number | null };
  /** Generation was stopped before the end. */
  partial?: boolean;
  /** Recording that Save Audio… writes out; without one, Save is hidden. */
  saveItemId?: string;
  /** Where a save put the file; null when one begins. */
  onSaved?: (path: string | null) => void;
  /** Set while blocks play one after another; goes to a neighbour. */
  onSkip?: (by: -1 | 1) => void;
  isFirst?: boolean;
  isLast?: boolean;
  onClose?: () => void;
  /** Ends the generation; takes the place of Close meanwhile. */
  onStop?: () => void;
  /** Offered when the recording's file is missing. */
  onGenerateAgain?: () => void;
  /** Why it can't be done right now. */
  againBlocked?: string;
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
  /** The playback position, every frame while playing and after each seek. */
  onTime?: (seconds: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  /** The clip played to its end, live or from its recording. */
  onEnded?: () => void;
  controlsRef?: Ref<PlayerControls>;
  /** Whether the clip's text is showing. */
  textShown?: boolean;
  /** Without it, or without text, Show Text is hidden. */
  onToggleText?: () => void;
}

/** Inter-chunk silence (in seconds) — must match main-process WAV assembly. */
const INTER_CHUNK_SILENCE_SECONDS = 0.15;
/** Lead time before scheduling the first source, gives the audio thread headroom. */
const FIRST_CHUNK_LEAD_SECONDS = 0.05;

/** Elements that use Space themselves. */
const SPACE_OWNERS =
  'input, textarea, select, button, a, summary, [contenteditable], [role="option"], [role="listbox"]';

const formatTime = (seconds: number) => formatDuration(seconds * 1000);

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
  keys = true,
  source,
  text,
  label,
  speed,
  playCount = 0,
  progress,
  partial,
  saveItemId,
  onSaved,
  onSkip,
  isFirst,
  isLast,
  onClose,
  onStop,
  onGenerateAgain,
  againBlocked,
  streamingSource,
  onStreamDone,
  onTime,
  onPlayingChange,
  onEnded,
  controlsRef,
  textShown = false,
  onToggleText,
}: Props) {
  // Tagged with its item so that a clip never plays under the next one's name.
  const [loaded, setLoaded] = useState<{ id: string; url: string } | null>(null);
  const url = loaded && loaded.id === historyItemId ? loaded.url : null;
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);

  // Transport state
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  /** Where the pointer is dragging to, 0 to 1. */
  const [drag, setDrag] = useState<number | null>(null);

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
  /** Where the recording has to start once its audio has loaded. */
  const pendingSeekRef = useRef<{ id: string; t: number; play: boolean } | null>(null);
  /** Paused before the recording had loaded: load it, but don't play. */
  const holdRef = useRef(false);
  const onStreamDoneRef = useRef(onStreamDone);
  const onTimeRef = useRef(onTime);
  const onPlayingChangeRef = useRef(onPlayingChange);
  const onEndedRef = useRef(onEnded);
  useEffect(() => {
    onStreamDoneRef.current = onStreamDone;
    onTimeRef.current = onTime;
    onPlayingChangeRef.current = onPlayingChange;
    onEndedRef.current = onEnded;
  });

  const isStreaming = !!streamingSource && !historyItemId;

  useEffect(() => {
    onPlayingChangeRef.current?.(isPlaying);
  }, [isPlaying]);

  const reportTime = useCallback((t: number) => {
    setCurrentTime(t);
    onTimeRef.current?.(t);
  }, []);

  /** Plays the recording from `t`; its audio must have loaded. */
  const playFrom = useCallback(
    (t: number) => {
      const a = audioRef.current;
      if (!a) return;
      a.currentTime = t;
      reportTime(t);
      const p = a.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    },
    [reportTime]
  );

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
          setMissing(true);
          return;
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: 'audio/wav' });
        createdUrl = URL.createObjectURL(blob);
        setLoaded({ id: historyItemId, url: createdUrl });
      })
      .catch(() => {
        if (alive) setError('The recording couldn’t be loaded. Try again.');
      });

    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
      // The <audio> element goes away without firing `pause`.
      setLoaded(null);
      setMissing(false);
      setDrag(null);
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
    };
  }, [historyItemId]);

  // --- Play on request ---------------------------------------------------
  // Before the next effect: a new request ends the hold of the one before.
  useEffect(() => {
    const seek = pendingSeekRef.current;
    holdRef.current = seek?.id === historyItemId && !seek?.play;
  }, [historyItemId, playCount]);

  useEffect(() => {
    const a = audioRef.current;
    if (!url || !a) return;
    const seek = pendingSeekRef.current;
    pendingSeekRef.current = null;
    // `seek` has reported its time already.
    if (seek?.id === historyItemId) a.currentTime = seek.t;
    if (holdRef.current) return;
    if (seek?.id === historyItemId) a.play()?.catch(() => {});
    else if (playCount > 0) playFrom(0);
  }, [url, historyItemId, playCount, playFrom]);

  // `timeupdate` comes about four times a second, too coarse for `onTime`.
  useEffect(() => {
    if (!isPlaying || isStreaming) return;
    let frame = requestAnimationFrame(function tick() {
      if (audioRef.current) onTimeRef.current?.(audioRef.current.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, isStreaming]);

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
      onEndedRef.current?.();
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
        // Never past the audio there is: a late chunk leaves a silence that
        // the recording doesn't have.
        const total = nextStartTimeRef.current - startedAtRef.current;
        if (streamDoneRef.current && elapsed >= total) {
          reportTime(total);
          return;
        }
        if (startedAtRef.current > 0) {
          reportTime(Math.min(total, Math.max(0, elapsed)));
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
        // A late chunk: `start` in the past would play it now, over the next
        // one. Move the whole timeline instead, so that times stay positions
        // in the recording. The clock stands still during a pause, which
        // therefore never counts as lateness.
        const slip = Math.max(0, c.currentTime - nextStartTimeRef.current);
        startedAtRef.current += slip;
        const startAt = nextStartTimeRef.current + slip;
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
            reportTime(total);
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
        reportTime(total);
        triggerFinalHandoff();
      }
    });

    const offErr = onTtsError((evt) => {
      if (evt.requestId !== activeRequestIdRef.current) return;
      if (evt.code === 'aborted') return; // user-driven, silent
      setError(friendlyError(evt.code));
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
        // `ended` comes after this, when a new stream may already be counting.
        s.onended = null;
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

  const generating = !!progress;
  const canSave = !!saveItemId && !missing;
  /** A finished stream can be sought in once: that switches to its recording. */
  const seekable = !generating && !missing && (!!url || (canSave && duration > 0));

  // --- Save --------------------------------------------------------------
  async function handleSave() {
    if (!saveItemId || !canSave || saving) return;
    setSaving(true);
    setError(null);
    onSaved?.(null);
    try {
      const res = await saveHistoryWav(saveItemId);
      if (res.savedPath) onSaved?.(res.savedPath);
      if (!res.ok && !res.canceled) setError('Couldn’t save the recording. Check the folder and the free disk space.');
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
    if (!a) {
      // Still loading: decides whether it will play once it has.
      holdRef.current = !holdRef.current;
      return;
    }
    if (a.paused || a.ended) {
      const p = a.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else {
      a.pause();
    }
  }, [isStreaming]);

  const seek = useCallback(
    (seconds: number, play = true) => {
      const t = Math.max(0, seconds);
      if (!isStreaming) {
        if (url) playFrom(t);
        else if (historyItemId) {
          pendingSeekRef.current = { id: historyItemId, t, play };
          holdRef.current = !play;
          reportTime(t);
        }
        return;
      }
      // Played buffers are gone, so a stream can't go back. Once its recording
      // is saved, hand off to that early; until then there is nothing to seek in.
      const item = pendingDoneItemRef.current;
      if (!item || finalHandoffFiredRef.current) return;
      finalHandoffFiredRef.current = true;
      pendingSeekRef.current = { id: item.id, t, play };
      onStreamDoneRef.current?.(item);
      reportTime(t);
    },
    [historyItemId, isStreaming, playFrom, reportTime, url]
  );

  useImperativeHandle(controlsRef, () => ({ toggle: togglePlay, seek: (t) => seek(t) }), [
    togglePlay,
    seek,
  ]);

  // --- Keyboard: Space and Cmd+S, from any view ----------------------------
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      // A modal sheet owns the keyboard.
      if (document.querySelector('dialog[open]')) return;
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.metaKey) {
        if (e.key.toLowerCase() === 's' && canSave) {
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

  /** Moves there, playing or paused as before; `controls.seek` plays. */
  function scrubTo(seconds: number) {
    const t = Math.min(duration, Math.max(0, seconds));
    if (url && audioRef.current) {
      audioRef.current.currentTime = t;
      reportTime(t);
    } else {
      seek(t, historyItemId ? !holdRef.current : isPlaying);
    }
  }

  function ratioFromPointer(clientX: number): number {
    const rect = scrubRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  }

  // Seeks on release: on a stream it swaps the audio source, which can happen
  // only once.
  function handleScrubPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (!seekable || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(ratioFromPointer(e.clientX));
  }

  function handleScrubPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (drag !== null) setDrag(ratioFromPointer(e.clientX));
  }

  function handleScrubPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (drag === null) return;
    setDrag(null);
    if (seekable) scrubTo(ratioFromPointer(e.clientX) * duration);
  }

  function handleScrubKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      togglePlay();
      return;
    }
    const step = 5; // seconds
    const target = {
      ArrowLeft: currentTime - step,
      ArrowRight: currentTime + step,
      Home: 0,
      End: duration,
    }[e.key];
    if (!seekable || target === undefined) return;
    e.preventDefault();
    scrubTo(target);
  }

  // --- Audio element events ---------------------------------------------
  const handleLoadedMetadata = () => {
    const a = audioRef.current;
    if (!a) return;
    setDuration(Number.isFinite(a.duration) ? a.duration : 0);
  };
  const handleTimeUpdate = () => {
    const a = audioRef.current;
    if (!a) return;
    reportTime(a.currentTime);
  };
  const handlePlay = () => {
    setIsPlaying(true);
    stopPreview();
  };
  const handlePause = () => setIsPlaying(false);
  const handleEnded = () => {
    setIsPlaying(false);
    reportTime(duration);
    onEnded?.();
  };

  // Render guard — neither static nor streaming source available.
  if (!historyItemId && !isStreaming) return null;

  const shownTime = drag === null ? currentTime : drag * duration;
  const progressRatio =
    duration > 0 ? Math.min(1, Math.max(0, shownTime / duration)) : 0;
  const progressPct = `${progressRatio * 100}%`;
  const transportDisabled = isStreaming ? !ctxRef.current : !url;
  const total = generating ? '–:––' : formatTime(duration);
  const generatedRatio = progress?.total ? progress.received / progress.total : 0;

  const skipButton = (by: -1 | 1, atEnd: boolean | undefined) => {
    const name = by < 0 ? 'Previous Block' : 'Next Block';
    return (
      onSkip && (
        <button
          type="button"
          className="btn btn-icon audio-skip"
          onClick={() => onSkip(by)}
          aria-disabled={atEnd || undefined}
          aria-label={name}
          title={name}
        >
          <Icon name={by < 0 ? 'previous' : 'skip'} />
        </button>
      )
    );
  };

  let status: ReactNode = null;
  if (progress) {
    status =
      progress.total && progress.received > 0 ? (
        <>
          Generating… <span className="audio-status-part">part </span>
          {progress.received} of {progress.total}
        </>
      ) : (
        'Generating…'
      );
  } else if (partial) {
    status = 'Partial recording';
  }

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
      {source}
      {skipButton(-1, isFirst)}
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
      {skipButton(1, isLast)}
      <span className="audio-time" aria-hidden>
        {formatTime(shownTime)}
      </span>
      <div
        ref={scrubRef}
        className="audio-scrub"
        role="slider"
        tabIndex={transportDisabled && !isStreaming ? -1 : 0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, Math.round(duration))}
        aria-valuenow={Math.round(shownTime)}
        aria-valuetext={
          generating
            ? formatTime(shownTime)
            : `${formatTime(shownTime)} of ${total}`
        }
        aria-disabled={!seekable || undefined}
        title={generating ? 'Seeking is available when generation finishes' : undefined}
        data-dragging={drag !== null || undefined}
        onPointerDown={handleScrubPointerDown}
        onPointerMove={handleScrubPointerMove}
        onPointerUp={handleScrubPointerUp}
        onPointerCancel={() => setDrag(null)}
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
        <span className="audio-label" title={speed ? `${label} · ${speed}` : label}>
          <span>{label}</span>
          {speed && <span className="audio-speed"> · {speed}</span>}
        </span>
      </div>
      {onToggleText && text?.trim() && (
        <button
          type="button"
          className="btn btn-icon audio-show-text"
          onClick={onToggleText}
          aria-pressed={textShown}
          aria-label="Show Text"
          title="Show Text"
        >
          <Icon name="text" />
        </button>
      )}
      {missing && onGenerateAgain && (
        <button
          type="button"
          className="btn"
          aria-disabled={!!againBlocked || undefined}
          title={againBlocked}
          onClick={() => {
            if (!againBlocked) onGenerateAgain();
          }}
        >
          Generate Again
        </button>
      )}
      {canSave && (
        <button
          type="button"
          className="btn"
          onClick={() => void handleSave()}
          aria-disabled={saving || undefined}
          title="Save Audio… (⌘S)"
        >
          {saving ? 'Saving…' : 'Save Audio…'}
        </button>
      )}
      {/* One element for both, so it keeps keyboard focus. */}
      <button
        type="button"
        className={generating ? 'btn' : 'btn btn-icon'}
        onClick={(e) => {
          if (generating) onStop?.();
          // Not the second click of a double click on Stop.
          else if (e.detail < 2) onClose?.();
        }}
        aria-label={generating ? 'Stop Generating' : 'Close'}
        title={generating ? 'Stop Generating' : 'Close'}
      >
        {generating ? 'Stop' : <Icon name="close" />}
      </button>
    </div>
  );
}
