import type { VoiceRef } from './types';

/** Model assumed when a request, history item or voice ref names none. */
export const DEFAULT_MODEL = 'kokoro';

export function parseVoiceRef(ref: VoiceRef): { model: string; voice: string } {
  const i = ref.indexOf(':');
  return i < 0
    ? { model: DEFAULT_MODEL, voice: ref }
    : { model: ref.slice(0, i), voice: ref.slice(i + 1) };
}

export function makeVoiceRef(model: string, voice: string): VoiceRef {
  return `${model}:${voice}`;
}
