import { describe, expect, it } from 'vitest';
import { MAX_LOCAL_TEXT, cleanText, parseSpeakUrl } from './speakText';

const speak = (text: string, more = {}) => ({
  kind: 'speak',
  request: { text, source: 'url', ...more },
});
const invalid = (code: string) => ({ kind: 'invalid', failure: { code } });

describe('parseSpeakUrl', () => {
  it.each([
    ['freekoko://speak?text=Hello%20world', speak('Hello world')],
    ['FREEKOKO://SPEAK/?text=Hi', speak('Hi')],
    ['freekoko://speak?text=%20a%00%1Bb%0Ac%20', speak('ab\nc')],
    ['freekoko://speak?text=Gr%C3%BC%C3%9Fe%20%F0%9F%98%80', speak('Grüße 😀')],
    [`freekoko://speak?text=${'a'.repeat(8000)}`, speak('a'.repeat(8000))],
    ['freekoko://speak?text=a&voice=af_heart', speak('a', { voice: 'kokoro:af_heart' })],
    ['freekoko://speak?text=a&voice=kartoffel-nano:m10', speak('a', { voice: 'kartoffel-nano:m10' })],
    ['freekoko://speak?text=a&voice=af_heart*0.6+bf_emma*0.4', speak('a', { voice: 'kokoro:af_heart*0.6+bf_emma*0.4' })],
    ['freekoko://speak?text=a&voice=af_heart%2Bbf_emma', speak('a', { voice: 'kokoro:af_heart+bf_emma' })],
    ['freekoko://speak?text=a&voice=af_heart*0.6%20%2B%20bf_emma*0.4', speak('a', { voice: 'kokoro:af_heart*0.6+bf_emma*0.4' })],
    ['freekoko://speak?text=a&voice=af_heart%20*%200.6%20%2Bbf_emma', speak('a', { voice: 'kokoro:af_heart*0.6+bf_emma' })],
    ['freekoko://speak?text=a&voice=%20af_heart%20', speak('a', { voice: 'kokoro:af_heart' })],
    ['freekoko://speak?text=a&voice=+kartoffel-nano:m10+', speak('a', { voice: 'kartoffel-nano:m10' })],
    ['freekoko://speak?text=a&voice=%20', speak('a')],
    ['freekoko://speak?text=a&speed=1.25', speak('a', { speed: 1.25 })],
    ['freekoko://speak?text=a&speed=9', speak('a', { speed: 2 })],
    ['freekoko://speak?text=a&speed=-1', speak('a', { speed: 0.5 })],
    ['freekoko://speak?text=a&speed=', speak('a')],
    ['freekoko://speak?text=a&source=clipboard&tab=settings', speak('a')],
    ['freekoko://toggle', { kind: 'toggle' }],
    ['freekoko://stop/', { kind: 'stop' }],
    ['freekoko://speak', invalid('text_empty')],
    ['freekoko://speak?text=%20%07%0A', invalid('text_empty')],
    [`freekoko://speak?text=${'a'.repeat(8001)}`, invalid('text_too_long')],
    ['freekoko://speak?text=a&voice=../etc', invalid('invalid_voice')],
    [`freekoko://speak?text=a&voice=${'v'.repeat(201)}`, invalid('invalid_voice')],
    ['freekoko://speak?text=a&speed=fast', invalid('invalid_speed')],
    ['freekoko://settings', invalid('invalid_url')],
    ['freekoko://speak/more?text=a', invalid('invalid_url')],
    ['https://speak?text=a', invalid('invalid_url')],
    ['freekoko:speak?text=a', invalid('invalid_url')],
    ['nonsense', invalid('invalid_url')],
  ])('%.70s', (url, expected) => {
    const result = parseSpeakUrl(url);
    if (expected.kind === 'invalid') expect(result).toMatchObject(expected);
    else expect(result).toEqual(expected);
  });
});

describe('cleanText', () => {
  it('drops lone surrogates and keeps pairs, tabs and line breaks', () => {
    expect(cleanText('a\ud83db😀\tc\r\nd', 100)).toEqual({ text: 'ab😀\tc\r\nd' });
  });
  it('refuses text over the cap instead of cutting it', () => {
    expect(cleanText('a'.repeat(MAX_LOCAL_TEXT), MAX_LOCAL_TEXT)).toHaveProperty('text');
    expect(cleanText('a'.repeat(MAX_LOCAL_TEXT + 1), MAX_LOCAL_TEXT)).toMatchObject({
      failure: { code: 'text_too_long' },
    });
  });
});
