import type { SpeakFailure, SpeakRequest } from '../types';
import { DEFAULT_MODEL, makeVoiceRef } from '../../shared/voiceRef';

/** For text the user picked themselves: clipboard and selection. */
export const MAX_LOCAL_TEXT = 200_000;
/** For text any web page can hand over. */
export const MAX_URL_TEXT = 8000;

export const URL_SCHEME = 'freekoko';

const VOICE = /^[\w.:*+ -]{1,200}$/;

/** Speakable text without control characters, or why there is none. */
export function cleanText(
  raw: string,
  max: number
): { text: string } | { failure: SpeakFailure } {
  // Lone surrogates (Cs) go too: they are not valid JSON for the sidecar.
  const text = raw.replace(/(?![\t\n\r])[\p{Cc}\p{Cs}]/gu, '').trim();
  if (!text) {
    return { failure: { code: 'text_empty', message: 'There is no text to speak.' } };
  }
  if (text.length > max) {
    return {
      failure: {
        code: 'text_too_long',
        message: `The text is longer than ${max.toLocaleString('en-US')} characters.`,
      },
    };
  }
  return { text };
}

export type UrlCommand =
  | { kind: 'speak'; request: SpeakRequest }
  | { kind: 'toggle' }
  | { kind: 'stop' }
  | { kind: 'invalid'; failure: SpeakFailure };

const invalid = (code: string, message: string): UrlCommand => ({
  kind: 'invalid',
  failure: { code, message },
});

/**
 * Validate a `freekoko://` link. Links are untrusted, so all they can do is
 * speak, pause and stop. Failures never quote the link.
 */
export function parseSpeakUrl(raw: string): UrlCommand {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid('invalid_url', 'The link is not valid.');
  }
  const action = url.hostname.toLowerCase();
  if (
    url.protocol !== `${URL_SCHEME}:` ||
    !['', '/'].includes(url.pathname) ||
    !['speak', 'toggle', 'stop'].includes(action)
  ) {
    return invalid('invalid_url', 'The link is not one freekoko knows.');
  }
  if (action !== 'speak') return { kind: action as 'toggle' | 'stop' };

  const cleaned = cleanText(url.searchParams.get('text') ?? '', MAX_URL_TEXT);
  if ('failure' in cleaned) return { kind: 'invalid', failure: cleaned.failure };
  const request: SpeakRequest = { text: cleaned.text, source: 'url' };

  const voice = url.searchParams.get('voice')?.trim();
  if (voice) {
    if (!VOICE.test(voice)) return invalid('invalid_voice', 'The voice in the link is not valid.');
    // An unescaped "+" in a query decodes to a space, and a blend may be spaced
    // out. Ids have no spaces, so every other run of them stands for a "+".
    const id = voice.replace(/ *\* */g, '*').replace(/[ +]+/g, '+');
    request.voice = id.includes(':') ? id : makeVoiceRef(DEFAULT_MODEL, id);
  }

  const speed = url.searchParams.get('speed');
  if (speed?.trim()) {
    const value = Number(speed);
    if (!Number.isFinite(value)) {
      return invalid('invalid_speed', 'The speed in the link is not a number.');
    }
    request.speed = Math.min(2, Math.max(0.5, value));
  }
  return { kind: 'speak', request };
}
