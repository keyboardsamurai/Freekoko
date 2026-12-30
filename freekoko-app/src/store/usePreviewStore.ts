import { create } from 'zustand';
import { parseVoiceRef } from '@shared/voiceRef';
import { friendlyError } from '../lib/errors';
import { isIpcError, previewVoice } from '../lib/ipc';
import { serverHint } from '../lib/serverStatus';
import type { ParamValue, VoiceRef } from '../lib/types';
import { useAppStore } from './useAppStore';
import { usePlayerStore } from './usePlayerStore';
import { useStudioStore } from './useStudioStore';

interface PreviewState {
  /** The voice being auditioned, from the press until its sample ends. */
  playing: VoiceRef | null;
  error: string | null;
}

export const usePreviewStore = create<PreviewState>(() => ({ playing: null, error: null }));

const CACHE_SIZE = 32;
/** Samples by voice and parameters, least recently used first. */
const cache = new Map<string, Blob>();
let audio: HTMLAudioElement | null = null;
/** Counts starts and stops, so a late answer can tell that it is late. */
let run = 0;

export function stopPreview() {
  if (usePreviewStore.getState().playing === null) return;
  run++;
  if (audio) {
    audio.pause();
    URL.revokeObjectURL(audio.src);
    audio = null;
  }
  usePreviewStore.setState({ playing: null });
}

async function loadSample(ref: VoiceRef, params: Record<string, ParamValue>): Promise<Blob> {
  const key = JSON.stringify([ref, params]);
  let blob = cache.get(key);
  if (!blob) {
    const res = await previewVoice({ voiceRef: ref, params });
    if (isIpcError(res)) throw new Error(res.error);
    blob = new Blob([res.bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
  }
  cache.delete(key);
  cache.set(key, blob);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return blob;
}

/** Plays a voice's sample, or stops it if it is the one playing. */
export async function togglePreview(ref: VoiceRef, params: Record<string, ParamValue>) {
  const stopOnly = usePreviewStore.getState().playing === ref;
  stopPreview();
  if (stopOnly) return;
  const own = run;
  usePreviewStore.setState({ playing: ref, error: null });
  try {
    const blob = await loadSample(ref, params);
    if (own !== run) return;
    audio = new Audio(URL.createObjectURL(blob));
    audio.onended = stopPreview;
    await audio.play();
  } catch (err) {
    if (own !== run) return;
    stopPreview();
    // An `IpcError` code; anything else gets the general sentence.
    const reason = friendlyError(err instanceof Error ? err.message : '', parseVoiceRef(ref).model);
    usePreviewStore.setState({ error: `Couldn't play the preview. ${reason}` });
  }
}

/** Why no voice can be auditioned right now. */
export function usePreviewBlocked(): string | undefined {
  const noServer = useAppStore((s) => serverHint(s.status, 'preview voices'));
  const converting = useAppStore((s) => s.audiobook?.running);
  const generating = usePlayerStore((s) => s.generating);
  const studio = useStudioStore((s) => s.running);
  if (generating || converting || studio) {
    return noServer ?? 'Previews are available when generating or converting has finished.';
  }
  return noServer;
}
