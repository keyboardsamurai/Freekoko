import { beforeEach, expect, it, vi } from 'vitest';

const KEY = 'freekoko.text-size';
const size = () => document.documentElement.style.getPropertyValue('--text-editor');
/** As after a relaunch with `saved` on disk. */
async function launch(saved?: unknown) {
  localStorage.clear();
  if (saved !== undefined) localStorage.setItem(KEY, JSON.stringify({ state: saved, version: 0 }));
  vi.resetModules();
  return (await import('./useTextSizeStore')).useTextSizeStore;
}

beforeEach(() => document.documentElement.removeAttribute('style'));

it('goes up to twice the normal size, back, and is remembered', async () => {
  const store = await launch();
  expect(size()).toBe('15px');
  for (let i = 0; i < 20; i++) store.getState().step(1);
  expect(size()).toBe('30px');
  expect(JSON.parse(localStorage.getItem(KEY)!).state).toEqual({ size: 30 });
  store.getState().step(-1);
  expect(size()).toBe('24px');
  for (let i = 0; i < 20; i++) store.getState().step(-1);
  expect(size()).toBe('11px');
  store.getState().reset();
  expect(size()).toBe('15px');
});

it('starts with the saved size, and ignores one it does not offer', async () => {
  await launch({ size: 20 });
  expect(size()).toBe('20px');
  await launch({ size: '1px; color: red' });
  expect(size()).toBe('15px');
});
