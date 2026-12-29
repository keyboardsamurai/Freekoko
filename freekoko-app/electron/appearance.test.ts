import { describe, expect, it } from 'vitest';
import { appearanceFromAccent } from './appearance';

describe('appearanceFromAccent', () => {
  it.each([
    ['007AFFFF', '#007aff', '#ffffff'], // macOS blue
    ['FFC600FF', '#ffc600', '#1d1d1f'], // macOS yellow
    ['000000FF', '#000000', '#ffffff'],
    ['FFFFFFFF', '#ffffff', '#1d1d1f'],
    // Either side of the 0.35 threshold (greys at luminance 0.347 and 0.352).
    ['9F9F9FFF', '#9f9f9f', '#ffffff'],
    ['A0A0A0FF', '#a0a0a0', '#1d1d1f'],
  ])('%s → accent %s, text %s', (input, accent, onAccent) => {
    expect(appearanceFromAccent(input)).toEqual({ accent, onAccent });
  });
});
