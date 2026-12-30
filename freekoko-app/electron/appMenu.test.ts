import type { MenuItemConstructorOptions } from 'electron';
import { expect, it, vi } from 'vitest';
import type { MenuState } from '../shared/types';
import { INITIAL_MENU_STATE, buildAppMenu } from './appMenu';

const actions = {
  navigate: vi.fn(),
  command: vi.fn(),
  speakClipboard: vi.fn(),
  togglePlayback: vi.fn(),
  stopSpeaking: vi.fn(),
  openUrl: vi.fn(),
};
const items = (state: Partial<MenuState> = {}) =>
  buildAppMenu('freekoko', { ...INITIAL_MENU_STATE, ...state }, actions).flatMap(
    (menu) => menu.submenu as MenuItemConstructorOptions[]
  );
const find = (label: string, state?: Partial<MenuState>) =>
  items(state).find((i) => i.label === label);

it('lists every shortcut of the app that works in the whole window, each once', () => {
  const keys = items().flatMap((i) => (i.accelerator ? [String(i.accelerator)] : []));
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toEqual(
    expect.arrayContaining([
      'Command+,',
      'Command+O',
      'Shift+Command+O',
      'Command+Return',
      'Command+.',
      'Command+S',
      'Command+K',
      ...[1, 2, 3, 4, 5, 6].map((n) => `Command+${n}`),
    ])
  );
});

it('names the work of the view on screen and offers to start or to stop it', () => {
  expect(find('Generate All', { tab: 'studio' })?.enabled).toBe(true);
  expect(find('Stop Generating', { tab: 'studio' })?.enabled).toBe(false);
  expect(find('Convert', { tab: 'audiobook', running: true })?.enabled).toBe(false);
  expect(find('Stop Converting', { tab: 'audiobook', running: true })?.enabled).toBe(true);
  const inLogs = items({ tab: 'logs' }).filter((i) =>
    ['Command+Return', 'Command+.'].includes(String(i.accelerator))
  );
  expect(inLogs.map((i) => i.enabled)).toEqual([false, false]);
  expect(find('Clear Logs', { tab: 'logs' })?.enabled).toBe(true);
  expect(find('Clear Logs')?.enabled).toBe(false);
});

it('offers playback and saving only when there is something to play or save', () => {
  for (const label of ['Play', 'Stop Speaking', 'Show Text', 'Save Audio…']) {
    expect(find(label)?.enabled, label).toBe(false);
  }
  const loaded = { clip: true, canSave: true, playing: true, textShown: true };
  for (const label of ['Pause', 'Stop Speaking', 'Show Text', 'Save Audio…']) {
    expect(find(label, loaded)?.enabled, label).toBe(true);
  }
  expect(find('Show Text', loaded)?.checked).toBe(true);
  expect(find('Export Script…', { ...loaded, tab: 'studio' })).toBeDefined();
});

it('sizes the reading text where there is any, also with ⌘= for ⌘+', () => {
  const run = (key: string) =>
    (items().find((i) => i.accelerator === key)!.click as unknown as () => void)();
  ['Command+Plus', 'Command+=', 'Command+-', 'Command+0'].forEach(run);
  expect(actions.command.mock.calls.slice(-4).flat()).toEqual([
    'text-bigger',
    'text-bigger',
    'text-smaller',
    'text-reset',
  ]);
  expect(find('Bigger Text')?.enabled).toBe(true);
  expect(find('Bigger Text', { tab: 'studio' })?.enabled).toBe(true);
  expect(find('Bigger Text', { tab: 'logs' })?.enabled).toBe(false);
});
