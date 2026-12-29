import type { AppearanceInfo } from '../shared/types';

/** `accentColor` is `RRGGBBAA` hex, as `systemPreferences.getAccentColor()` returns it. */
export function appearanceFromAccent(accentColor: string): AppearanceInfo {
  const hex = accentColor.slice(0, 6).toLowerCase();
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return {
    accent: `#${hex}`,
    onAccent: luminance > 0.35 ? '#1d1d1f' : '#ffffff',
  };
}
