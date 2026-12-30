import type { AppearanceInfo } from '../shared/types';

/** `accentColor` is `RRGGBBAA` hex, as `systemPreferences.getAccentColor()` returns it. */
export function appearanceFromAccent(accentColor: string): AppearanceInfo {
  const hex = accentColor.slice(0, 6).toLowerCase();
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // `--accent-fill` is 80% of the accent, the rest black, in OKLab: every linear
  // channel times 0.8³. Whichever of black and white stands out more on it has at
  // least 4.58:1.
  const fill = luminance * 0.8 ** 3 + 0.05;
  return {
    accent: `#${hex}`,
    onAccent: fill / 0.05 > 1.05 / fill ? '#000000' : '#ffffff',
  };
}
