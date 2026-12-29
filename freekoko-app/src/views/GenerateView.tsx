import { useCallback, useEffect, useRef, useState } from 'react';

import { ServerNotice } from '../components/ServerNotice';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { Icon } from '../components/Icon';
import { ParamFields } from '../components/ParamField';
import { VoicePicker } from '../components/VoicePicker';
import { useSharedSpeed } from '../hooks/useDefaultsChanged';
import { useRunKeys } from '../hooks/useRunKeys';
import { useDefaultVoice, useVoiceParams } from '../hooks/useVoices';
import {
  abortTTS,
  generateTTSStream,
  getAllSettings,
  isIpcError,
  onTtsError,
} from '../lib/ipc';
import { friendlyError } from '../lib/errors';
import { formatSpeechEstimate } from '../lib/format';
import type { AppSettings, VoiceRef } from '../lib/types';
import { parseVoiceRef } from '@shared/voiceRef';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useDraftStore } from '../store/useDraftStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';

/** A failure in the notice strip. */
interface Notice {
  text: string;
  /** Offer to generate again. */
  retry?: boolean;
}

function generateFailure(code: string, model: string): Notice {
  return {
    text: `Couldn't generate audio. ${friendlyError(code, model)}`,
    retry: true,
  };
}

export function GenerateView() {
  const status = useAppStore((s) => s.status);
  // Re-use Text → reads pending prefill from useAppStore (single canonical
  // store; the previously-orphaned `useHistoryStore.consumePrefill` was
  // removed in the IPC contract cleanup). The `nonce` field forces this
  // effect to re-run when the user clicks Re-use Text on the same item
  // twice in a row.
  const pendingGenerate = useAppStore((s) => s.pendingGenerate);
  const consumePendingGenerate = useAppStore((s) => s.consumePendingGenerate);

  const { text, setText } = useDraftStore();
  /** `VoiceRef`; split into model + voice id when a request is sent. */
  const { ref: voice, missing, select } = useDefaultVoice();
  const { model, params } = useVoiceParams(voice);
  const [speed, setSpeed] = useState(1.0);
  const catalogError = useCatalogStore((s) => s.error);
  /** Generate was pressed; the request has no id yet. */
  const [starting, setStarting] = useState(false);
  const isGenerating = usePlayerStore((s) => s.generating) || starting;
  const [error, setError] = useState<Notice | null>(null);
  const requestRef = useRef<{ id: string; model: string } | null>(null);

  const active = useAppStore((s) => s.currentTab === 'generate');
  const serverRunning = status.state === 'running';

  // Load defaults on mount.
  useEffect(() => {
    let alive = true;
    getAllSettings()
      .then((s: AppSettings) => {
        if (!alive) return;
        setSpeed((prev) => (prev === 1.0 ? s.defaultSpeed : prev));
      })
      .catch(() => {
        /* ignore — server-not-running state will suppress generation anyway */
      });
    return () => {
      alive = false;
    };
  }, []);

  const reportUnsaved = useCallback((saved: Awaited<ReturnType<typeof select>>, what: string) => {
    if (!isIpcError(saved)) return;
    const text = `Couldn't save this ${what}. ${friendlyError(saved.error)}`;
    // A generation error that got here first matters more.
    setError((prev) => prev ?? { text });
  }, []);

  const changeSpeed = useSharedSpeed(
    setSpeed,
    useCallback((saved) => reportUnsaved(saved, 'speed as the default'), [reportUnsaved])
  );

  const pickVoice = useCallback(
    async (ref: VoiceRef) => reportUnsaved(await select(ref), 'voice as the default'),
    [reportUnsaved, select]
  );

  // Tells a server failure from a server without voices.
  useEffect(() => {
    if (catalogError === null) return;
    const notice = { text: `Couldn't load the voices. ${friendlyError(catalogError)}` };
    setError(notice);
    // A later attempt may succeed; don't take down any other notice then.
    return () => setError((prev) => (prev === notice ? null : prev));
  }, [catalogError]);

  const failGeneration = useCallback((code: string, model: string) => {
    setError(generateFailure(code, model));
    // The notice can't be seen from another view; the shell points to it.
    if (useAppStore.getState().currentTab !== 'generate') {
      useAppStore.setState({ generateFailed: true });
    }
  }, []);

  useEffect(() => {
    if (active) useAppStore.setState({ generateFailed: false });
  }, [active]);

  // Progress and completion live in the player store; only errors show here.
  useEffect(
    () =>
      onTtsError((evt) => {
        // Silent for user-driven aborts; surface everything else.
        const request = requestRef.current;
        if (evt.requestId !== request?.id || evt.code === 'aborted') return;
        failGeneration(evt.code, request.model);
      }),
    [failGeneration]
  );

  // Consume pending prefill (from HistoryView's "Re-use Text"). The
  // `pendingGenerate.nonce` dependency causes this effect to re-fire even
  // when the user clicks Re-use Text on the same item twice in a row.
  useEffect(() => {
    if (!pendingGenerate) return;
    const p = consumePendingGenerate();
    if (p) {
      setText(p.text);
      if (p.voice) void pickVoice(p.voice);
    }
    // We intentionally key on `nonce` (not the whole `pendingGenerate`)
    // so that when this effect calls `consumePendingGenerate()` and clears
    // the store, we don't re-run on the resulting `null`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingGenerate?.nonce]);

  const canGenerate = !isGenerating && serverRunning && !!text.trim() && !!voice;

  const handleGenerate = useCallback(async () => {
    if (!canGenerate) return;
    setStarting(true);
    setError(null);
    requestRef.current = null;
    const req = { text, ...parseVoiceRef(voice), speed, params };
    try {
      const res = await generateTTSStream(req);
      if (isIpcError(res)) {
        // The player keeps its clip: a failed start shouldn't destroy it.
        failGeneration(res.error, req.model);
        return;
      }
      requestRef.current = { id: res.requestId, model: req.model };
      usePlayerStore.getState().start(res.requestId, req);
      useVoiceStore.getState().markUsed(voice);
    } catch {
      failGeneration('ipc_failed', req.model);
      return;
    } finally {
      setStarting(false);
    }

    // The last voice and speed used are the defaults everywhere.
    reportUnsaved(
      await select(voice, { defaultSpeed: speed }),
      'voice and speed as the defaults'
    );
  }, [canGenerate, failGeneration, params, reportUnsaved, select, speed, text, voice]);

  const handleStop = useCallback(async () => {
    const rid = requestRef.current?.id;
    if (!rid) return;
    // Even if the abort fails, free up the UI — the renderer can't recover the
    // generation anyway.
    if (isIpcError(await abortTTS(rid))) usePlayerStore.getState().fail(rid);
  }, []);

  useRunKeys({
    active,
    running: isGenerating,
    onStart: () => void handleGenerate(),
    onStop: () => void handleStop(),
  });

  const estimate = formatSpeechEstimate(text, speed);
  const disabledReason =
    serverRunning || isGenerating ? undefined : 'Start the server to generate';

  return (
    <section className="view generate-view">
      <Toolbar title="Generate" />
      <ServerNotice />

      {error && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">{error.text}</span>
          {error.retry && (
            <button
              type="button"
              className="btn"
              aria-disabled={!canGenerate}
              title={disabledReason}
              onClick={handleGenerate}
            >
              Try Again
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setError(null);
              // The notice takes the focused button with it.
              document.getElementById('tts-text')?.focus();
            }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      <label className="sr-only" htmlFor="tts-text">
        Text to speak
      </label>
      <textarea
        id="tts-text"
        className="tts-editor"
        placeholder="Type or paste text to speak."
        value={text}
        onChange={(e) => setText(e.target.value)}
        readOnly={isGenerating}
      />

      <div className="composer">
        <VoicePicker
          value={voice}
          missing={missing}
          onChange={pickVoice}
          disabled={isGenerating}
        />
        <SpeedSlider value={speed} onChange={changeSpeed} disabled={isGenerating} />
        <ParamFields model={model} params={params} disabled={isGenerating} />

        <div className="composer-end">
          {estimate && <span className="text-meta">{estimate}</span>}
          {/* One element for both, so it keeps keyboard focus. */}
          <button
            type="button"
            className={`btn composer-action${isGenerating ? '' : ' btn-primary'}`}
            aria-disabled={!isGenerating && !canGenerate}
            aria-keyshortcuts={isGenerating ? 'Escape Meta+.' : 'Meta+Enter'}
            title={disabledReason}
            onClick={isGenerating ? handleStop : handleGenerate}
          >
            {isGenerating ? (
              'Stop'
            ) : (
              <>
                Generate <kbd aria-hidden="true">⌘↩</kbd>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
