import { expect, it } from 'vitest';
import { createCrashLoopGuard } from './crashLoopGuard';

it('allows three reloads a minute, then recovers once the minute passes', () => {
  const allow = createCrashLoopGuard();
  expect([0, 1_000, 2_000, 3_000].map((t) => allow(t))).toEqual([
    true,
    true,
    true,
    false,
  ]);
  expect(allow(60_000)).toBe(true);
  expect(allow(60_500)).toBe(false);
});
