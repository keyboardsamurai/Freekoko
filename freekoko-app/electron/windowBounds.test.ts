import { describe, expect, it } from 'vitest';

import { restoreWindowBounds } from './windowBounds';

const area = { x: 0, y: 25, width: 1440, height: 875 };
const restore = (saved: unknown) => restoreWindowBounds(saved, () => area);

describe('restoreWindowBounds', () => {
  it('keeps bounds that fit the display', () => {
    const b = { x: 100, y: 80, width: 1000, height: 700 };
    expect(restore(b)).toEqual(b);
  });

  it('pulls a window from a disconnected display back on screen', () => {
    expect(restore({ x: 3000, y: -900, width: 1000, height: 700 })).toEqual({
      x: 440,
      y: 25,
      width: 1000,
      height: 700,
    });
  });

  it('supports displays at negative coordinates', () => {
    const b = { x: -1800, y: 100, width: 960, height: 680 };
    const left = { x: -1920, y: 0, width: 1920, height: 1080 };
    expect(restoreWindowBounds(b, () => left)).toEqual(b);
  });

  it('limits the size to the display and the window minimum', () => {
    expect(restore({ x: 0, y: 25, width: 5000, height: 5000 })).toEqual(area);
    expect(restore({ x: 0, y: 25, width: 10, height: 10 })).toEqual({
      x: 0,
      y: 25,
      width: 760,
      height: 520,
    });
  });

  it.each([
    undefined,
    null,
    'x',
    {},
    { x: 0, y: 0, width: 960 },
    { x: 0, y: 0, width: NaN, height: 680 },
    { x: '0', y: 0, width: 960, height: 680 },
  ])('rejects malformed value %j', (saved) => {
    expect(restore(saved)).toBeNull();
  });
});
