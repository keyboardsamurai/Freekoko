import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { usePlayerStore, type PlayerOrigin } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { abortTTS, generateTTSStream, isIpcError } from './ipc';
import type { IpcError, TtsRequest } from './types';

/** Counts starts and stops, so a late answer can tell that it is late. */
let run = 0;

/**
 * Generates and plays a text, in place of whatever is being generated.
 *
 * Returns the error if it could not start (the player then keeps its clip), or
 * null if a newer `speak` or a stop overtook it. A stream that breaks later
 * reports through `onTtsError` with the returned `requestId`.
 */
export async function speak(
  req: TtsRequest,
  origin: PlayerOrigin = 'generate'
): Promise<{ requestId: string } | IpcError | null> {
  const own = ++run;
  const running = usePlayerStore.getState();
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
  if (isIpcError(res)) return res;
  usePlayerStore.getState().start(res.requestId, req, origin);
  useVoiceStore.getState().markUsed(makeVoiceRef(req.model ?? DEFAULT_MODEL, req.voice));
  return res;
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
  const { generating, requestId, reset } = usePlayerStore.getState();
  reset();
  if (generating && requestId) void abortTTS(requestId);
}
