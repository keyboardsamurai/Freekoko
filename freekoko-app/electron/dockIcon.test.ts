import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DockIcon } from './dockIcon';

/** Behaves like Electron's: deaf to `hide` for a second after `show`. */
function fakeDock() {
  let visible = false;
  let shownAt = -Infinity;
  return {
    show: vi.fn(async () => {
      visible = true;
      shownAt = Date.now();
    }),
    hide: vi.fn(() => {
      if (Date.now() - shownAt >= 1000) visible = false;
    }),
    isVisible: () => visible,
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('goes away even when the window is closed right after it was opened', () => {
  const dock = fakeDock();
  const icon = new DockIcon(dock);
  icon.show();
  icon.hide();
  expect(dock.isVisible()).toBe(true);
  vi.advanceTimersByTime(2000);
  expect(dock.isVisible()).toBe(false);
});

it('stays when the window is opened again before the late hide', () => {
  const dock = fakeDock();
  const icon = new DockIcon(dock);
  icon.show();
  icon.hide();
  icon.show();
  vi.advanceTimersByTime(5000);
  expect(dock.isVisible()).toBe(true);
});

it('shows the icon once however often an open window is brought to the front', () => {
  const dock = fakeDock();
  const icon = new DockIcon(dock);
  icon.show();
  icon.show();
  expect(dock.show).toHaveBeenCalledTimes(1);
});
