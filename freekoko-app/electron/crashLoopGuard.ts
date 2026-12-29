/**
 * Returns a function that says whether another reload is allowed: at most
 * `max` within any `windowMs`, so a renderer that dies on load can't loop.
 */
export function createCrashLoopGuard(
  max = 3,
  windowMs = 60_000
): (now?: number) => boolean {
  let reloads: number[] = [];
  return (now = Date.now()) => {
    reloads = reloads.filter((t) => now - t < windowMs);
    if (reloads.length >= max) return false;
    reloads.push(now);
    return true;
  };
}
