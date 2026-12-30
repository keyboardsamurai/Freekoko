import { describe, expect, it } from 'vitest';
import { appearanceFromAccent } from './appearance';

const luminance = (hex: string) =>
  [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);

describe('appearanceFromAccent', () => {
  it.each([
    ['007AFFFF', '#007aff', '#ffffff'], // macOS blue
    ['FFC600FF', '#ffc600', '#000000'], // macOS yellow
    ['F7821BFF', '#f7821b', '#000000'], // macOS orange
    ['62BA46FF', '#62ba46', '#000000'], // macOS green
    ['000000FF', '#000000', '#ffffff'],
    ['FFFFFFFF', '#ffffff', '#000000'],
    // Either side of the 0.35 threshold (greys at luminance 0.347 and 0.352).
    ['9F9F9FFF', '#9f9f9f', '#ffffff'],
    ['A0A0A0FF', '#a0a0a0', '#000000'],
  ])('%s → accent %s, text %s', (input, accent, onAccent) => {
    expect(appearanceFromAccent(input)).toEqual({ accent, onAccent });
  });

  it('keeps 4.5:1 on the main button with every shade of accent', () => {
    for (let grey = 0; grey < 256; grey++) {
      const hex = grey.toString(16).padStart(2, '0').repeat(3);
      const { accent, onAccent } = appearanceFromAccent(`${hex}ff`);
      // `--accent-fill`: 80% of the accent and 20% black in OKLab.
      const fill = luminance(accent) * 0.8 ** 3 + 0.05;
      const text = luminance(onAccent) + 0.05;
      expect(Math.max(fill / text, text / fill)).toBeGreaterThan(4.5);
    }
  });
});
