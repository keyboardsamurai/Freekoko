import { useEffect } from 'react';
import { parseVoiceRef } from '@shared/voiceRef';
import { friendlyError, incompleteSpeech } from '../lib/errors';
import {
  getAllSettings,
  isIpcError,
  onPlayerCommand,
  onSpeak,
  onSpeakFailed,
  onStreamFailure,
  takeSpeakRequest,
} from '../lib/ipc';
import { showSpeakError, speak, speakWhen, stopSpeaking } from '../lib/speak';
import type { TtsRequest } from '../lib/types';
import { effectiveParams, resolveDefaultVoice, resolveVoice } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { selectModelLoading, useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';

/** The server answers before every model has loaded; this is how long a request
 * waits for its own. */
const MODEL_WAIT_MS = 10_000;

const showFailure = (code: string, reason: string) =>
  showSpeakError(`Couldn't speak the text. ${reason}`, code);

type SpokenRequest = TtsRequest & { model: string };

/** Speech and player commands from outside the window: hotkeys, tray, URLs.
 * Mount once, in App. */
export function useSpeakRequests() {
  useEffect(() => {
    let alive = true;
    /** The last request spoken from here; Generate reports its own. */
    let current: { id: string; request: SpokenRequest; waitUntil: number } | null = null;

    const started = (
      res: Awaited<ReturnType<typeof speak>>,
      request: SpokenRequest,
      waitUntil: number
    ) => {
      if (!res) return;
      if (isIpcError(res)) showFailure(res.error, friendlyError(res.error, request.model));
      else current = { id: res.requestId, request, waitUntil };
    };

    const speakPending = async (announced: boolean) => {
      // Before taking the request: once it is taken, main can't cancel it, so
      // nothing slow may come between that and `speak`.
      const settings = await getAllSettings().catch(() => null);
      if (!alive) return;
      const req = await takeSpeakRequest();
      if (isIpcError(req)) {
        // The look on mount is routine; nobody is waiting for its answer.
        if (announced) showFailure(req.error, friendlyError(req.error));
        return;
      }
      if (!req) return;
      useAppStore.setState({ speakError: null });

      const { catalog, live } = useCatalogStore.getState();
      const { defaultVoice, params } = useVoiceStore.getState();
      // On a fresh page the store hasn't heard of the setting yet.
      const saved = defaultVoice ?? settings?.defaultVoice ?? null;
      const ref = req.voice ?? resolveDefaultVoice(catalog, live, saved).ref;
      const { model } = resolveVoice(catalog, ref);
      const request = {
        text: req.text,
        ...parseVoiceRef(ref),
        speed: req.speed ?? settings?.defaultSpeed ?? 1,
        params: effectiveParams(model, model && params[model.id]),
      };
      started(await speak(request, 'external'), request, Date.now() + MODEL_WAIT_MS);
    };

    const offs = [
      onSpeak(() => void speakPending(true)),
      onSpeakFailed(({ code, message }) => showFailure(code, message || friendlyError(code))),
      onPlayerCommand(({ command }) => {
        if (command === 'toggle') usePlayerStore.getState().controls?.toggle();
        else stopSpeaking();
      }),
      onStreamFailure((evt) => {
        if (evt.requestId !== current?.id) return;
        const { request, waitUntil } = current;
        if (evt.saved) {
          showSpeakError(incompleteSpeech(evt.code, request.model));
          return;
        }
        if (evt.code !== 'model_not_loaded' || Date.now() >= waitUntil) {
          showFailure(evt.code, friendlyError(evt.code, request.model));
          return;
        }
        // Not while the catalogue still says "loading": each try shows in the player.
        const ready = () =>
          Date.now() >= waitUntil ||
          !selectModelLoading(request.model)(useCatalogStore.getState());
        void speakWhen(ready, request, 'external').then((res) => started(res, request, waitUntil));
      }),
    ];
    // A page that was still loading missed the event.
    void speakPending(false);
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, []);
}
