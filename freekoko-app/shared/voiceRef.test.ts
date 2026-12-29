import { describe, expect, it } from 'vitest';
import { makeVoiceRef, parseVoiceRef } from './voiceRef';

describe('voiceRef', () => {
  it('splits a qualified ref', () => {
    expect(parseVoiceRef('kartoffel-nano:m10')).toEqual({ model: 'kartoffel-nano', voice: 'm10' });
  });

  it('treats a bare voice id as Kokoro', () => {
    expect(parseVoiceRef('af_heart')).toEqual({ model: 'kokoro', voice: 'af_heart' });
  });

  it('round-trips through makeVoiceRef', () => {
    expect(makeVoiceRef('kokoro', 'af_heart')).toBe('kokoro:af_heart');
    expect(parseVoiceRef(makeVoiceRef('a', 'b:c'))).toEqual({ model: 'a', voice: 'b:c' });
  });
});
