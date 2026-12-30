import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { useAppStore } from '../store/useAppStore';
import { usePlayerStore, type ClipInfo, type PlayerOrigin } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { friendlyError, incompleteSpeech } from './errors';
import { abortTTS, generateTTSStream, isIpcError } from './ipc';
import { isServerError } from './serverStatus';
import type { IpcError, TtsErrorEvent, TtsRequest } from './types';

/** Counts starts and stops, so a late answer can tell that it is late. */
let run = 0;
/** What the server has been asked for and not answered yet. */
let starting: { clip: ClipInfo; origin: PlayerOrigin } | null = null;

/** Shows a failure in the shell. With `code`, one that the server is to blame
 * for goes away once that runs again. */
export const showSpeakError = (speakError: string, code = '') =>
  useAppStore.setState({ speakError, speakErrorByServer: isServerError(code) });

/**
 * Generates and plays a text, in place of whatever is being generated.
 *
 * Returns the error if it could not start (the player then keeps its clip), or
 * null if a newer `speak` or a stop overtook it. A stream that breaks later
 * reports through `onTtsError` with the returned `requestId`. If `external`
 * speech replaces a text of the user's, the shell says so.
 */
export async function speak(
  req: TtsRequest,
  origin: PlayerOrigin = 'generate'
): Promise<{ requestId: string } | IpcError | null> {
  const own = ++run;
  useAppStore.setState({ savedPath: null });
  const running = usePlayerStore.getState();
  const replaced =
    starting ??
    (running.generating && running.clip ? { clip: running.clip, origin: running.origin } : null);
  if (origin === 'external' && replaced && replaced.origin !== 'external') {
    const saved = replaced !== starting && running.receivedChunks > 0;
    useAppStore.setState({ interrupted: { ...replaced, saved } });
  }
  starting = { clip: req, origin };
  if (running.generating && running.requestId) {
    // Even if the abort fails, let go of it: nothing else can stop it.
    if (isIpcError(await abortTTS(running.requestId))) running.fail(running.requestId);
    if (own !== run) return null;
  }

  const res = await generateTTSStream(req);
  if (own !== run) {
    if (!isIpcError(res)) void abortTTS(res.requestId);
    return null;
  }
  starting = null;
  if (isIpcError(res)) return res;
  usePlayerStore.getState().start(res.requestId, req, origin);
  useAppStore.setState({ speakError: null, ...(origin !== 'external' && { interrupted: null }) });
  useVoiceStore.getState().markUsed(makeVoiceRef(req.model ?? DEFAULT_MODEL, req.voice));
  return res;
}

/** The last `speakAgain`; no view reports its failure. */
let again: { id: string; model?: string } | null = null;

/** Generates a clip once more, from a button in the shell. */
export async function speakAgain(
  { text, voice, model, speed, params }: ClipInfo,
  origin: PlayerOrigin
): Promise<void> {
  useAppStore.setState({ speakError: null });
  const res = await speak({ text, voice, model, speed, params }, origin);
  if (!res) return;
  if (isIpcError(res)) {
    showSpeakError(`Couldn't generate audio. ${friendlyError(res.error, model)}`, res.error);
  } else again = { id: res.requestId, model };
}

/** Listener for `onStreamFailure`. */
export function reportAgainFailure({ requestId, code, saved }: TtsErrorEvent & { saved: boolean }) {
  if (requestId !== again?.id) return;
  if (saved) showSpeakError(incompleteSpeech(code, again.model));
  else showSpeakError(`Couldn't generate audio. ${friendlyError(code, again.model)}`, code);
}

const RETRY_MS = 500;

/** `speak` as soon as `ready`, asked every half second from now on. Null, too,
 * if another `speak` or a stop came first. */
export async function speakWhen(ready: () => boolean, req: TtsRequest, origin?: PlayerOrigin) {
  const own = run;
  do {
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    if (own !== run) return null;
  } while (!ready());
  return speak(req, origin);
}

/** Ends the generation and pauses its voice. What has been made stays loaded,
 * so Play goes on from there. */
export async function stopGenerating() {
  // Not always the caller's own: a shortcut can start one too.
  const { generating, requestId, playing, controls } = usePlayerStore.getState();
  if (!generating || !requestId) return;
  if (playing) controls?.toggle();
  // Even if the abort fails, free up the UI: nothing else can stop it.
  if (isIpcError(await abortTTS(requestId))) usePlayerStore.getState().fail(requestId);
}

/** Silence at once: ends the generation, its scheduled audio and any queue,
 * and unloads the player. */
export function stopSpeaking() {
  run++;
  starting = null;
  const { generating, requestId, reset } = usePlayerStore.getState();
  reset();
  if (generating && requestId) void abortTTS(requestId);
}
