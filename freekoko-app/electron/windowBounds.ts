import type { Rectangle } from 'electron';

export const MIN_WINDOW_WIDTH = 760;
export const MIN_WINDOW_HEIGHT = 520;

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(v, hi));

/**
 * Turn whatever was persisted into bounds that are fully on a current display,
 * or null when it is unusable (caller falls back to the default size).
 */
export function restoreWindowBounds(
  saved: unknown,
  workAreaFor: (bounds: Rectangle) => Rectangle
): Rectangle | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const { x, y, width, height } = saved as Rectangle;
  if (![x, y, width, height].every(Number.isSafeInteger)) return null;

  const area = workAreaFor({ x, y, width, height });
  const w = clamp(width, MIN_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, area.width));
  const h = clamp(height, MIN_WINDOW_HEIGHT, Math.max(MIN_WINDOW_HEIGHT, area.height));
  return {
    // Lower bound wins, so the title bar stays reachable on a tiny display.
    x: Math.max(area.x, Math.min(x, area.x + area.width - w)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - h)),
    width: w,
    height: h,
  };
}
