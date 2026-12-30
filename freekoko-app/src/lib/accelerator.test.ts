import { describe, expect, it } from 'vitest';
import { buildDefaults, settingsPatchError } from '../../electron/store/SettingsStore';
import {
  acceleratorFromEvent,
  formatAccelerator,
  shortcutError,
  shortcutNote,
  speakAccelerator,
} from './accelerator';

const none = { speakClipboard: '', speakSelection: '', togglePlayback: '', stop: '' };

/** `mods`: c(ontrol), a(lt), s(hift), m(eta). */
const press = (code: string, mods = '') =>
  acceleratorFromEvent({
    code,
    ctrlKey: mods.includes('c'),
    altKey: mods.includes('a'),
    shiftKey: mods.includes('s'),
    metaKey: mods.includes('m'),
  });

const accepted = (accelerator: string) =>
  settingsPatchError({ shortcuts: { ...none, stop: accelerator } }) === null;

describe('acceleratorFromEvent', () => {
  it.each([
    ['KeyS', 'ca', 'Control+Alt+S', '⌃⌥S', 'Control Option S'],
    ['KeyS', 'msac', 'Control+Alt+Shift+Command+S', '⌃⌥⇧⌘S', 'Control Option Shift Command S'],
    ['Digit1', 'm', 'Command+1', '⌘1', 'Command 1'],
    ['Period', 'ca', 'Control+Alt+.', '⌃⌥.', 'Control Option .'],
    ['Quote', 'c', "Control+'", "⌃'", "Control '"],
    ['Backslash', 'c', 'Control+\\', '⌃\\', 'Control \\'],
    ['Equal', 'c', 'Control+=', '⌃=', 'Control ='],
    ['F5', '', 'F5', 'F5', 'F5'],
    ['F24', 'a', 'Alt+F24', '⌥F24', 'Option F24'],
    ['ArrowUp', 'ca', 'Control+Alt+Up', '⌃⌥↑', 'Control Option Up'],
    ['Space', 'a', 'Alt+Space', '⌥Space', 'Option Space'],
    ['Tab', 'a', 'Alt+Tab', '⌥⇥', 'Option Tab'],
    ['Enter', 'c', 'Control+Return', '⌃↩', 'Control Return'],
    ['Escape', 'c', 'Control+Escape', '⌃⎋', 'Control Escape'],
    ['Backspace', 'c', 'Control+Backspace', '⌃⌫', 'Control Backspace'],
    ['PageDown', 'c', 'Control+PageDown', '⌃⇟', 'Control PageDown'],
    ['Numpad5', 'c', 'Control+num5', '⌃Num 5', 'Control num5'],
    ['NumpadAdd', 'c', 'Control+numadd', '⌃Num +', 'Control numadd'],
  ])('%s + "%s" → %s', (code, mods, accelerator, glyphs, spoken) => {
    expect(press(code, mods)).toBe(accelerator);
    expect(formatAccelerator(accelerator)).toBe(glyphs);
    expect(speakAccelerator(accelerator)).toBe(spoken);
    expect(shortcutError(accelerator, 'stop', none)).toBeNull();
    expect(accepted(accelerator)).toBe(true);
  });

  it.each(['MetaLeft', 'ShiftRight', 'F25', 'NumpadEnter', 'IntlBackslash', 'KeyboardX', ''])(
    'has none for %s',
    (code) => expect(press(code, 'c')).toBeNull()
  );

  it('gives main only keys it accepts', () => {
    const codes = [
      ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `Key${c}`),
      ...[...'0123456789'].flatMap((d) => [`Digit${d}`, `Numpad${d}`]),
      ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
      ...'Minus Equal BracketLeft BracketRight Backslash Semicolon Quote Backquote Comma Period Slash'.split(' '),
      ...'ArrowUp ArrowDown ArrowLeft ArrowRight Enter Space Tab Backspace Delete Insert Home End PageUp PageDown Escape'.split(' '),
      ...'NumpadDecimal NumpadAdd NumpadSubtract NumpadMultiply NumpadDivide'.split(' '),
    ];
    const refused = codes.filter((code) => !accepted(press(code, 'c') ?? 'nothing'));
    expect(refused).toEqual([]);
  });
});

describe('shortcutError', () => {
  const shortcuts = { ...none, togglePlayback: 'Control+Alt+P', stop: 'Control+Alt+.' };

  it.each(['S', 'Shift+S', 'Shift+F5', 'Return'])('wants a modifier for %s, as main does', (acc) => {
    expect(shortcutError(acc, 'stop', none)).toBe('Add ⌘, ⌃ or ⌥.');
    expect(accepted(acc)).toBe(false);
  });

  it.each(['Command+Q', 'Command+Tab', 'Command+Space', 'Shift+Command+Tab', 'cmd+c'])(
    'keeps %s for macOS',
    (acc) => expect(shortcutError(acc, 'stop', none)).toBe('macOS uses this shortcut. Choose another.')
  );

  it('finds duplicates, however they are spelled', () => {
    expect(shortcutError('Control+Alt+.', 'speakSelection', shortcuts)).toBe(
      'Already used for Stop Speaking. Choose another.'
    );
    expect(
      shortcutError('Control+Alt+Return', 'stop', { ...none, togglePlayback: 'option+ctrl+enter' })
    ).toBe('Already used for Pause/Resume. Choose another.');
    expect(shortcutError('Control+Alt+.', 'stop', shortcuts)).toBeNull();
  });
});

it('notes VoiceOver’s ⌃⌥, which the defaults stay clear of', () => {
  expect(shortcutNote('Control+Alt+S')).toMatch(/VoiceOver/);
  expect(shortcutNote('ctrl+option+Command+H')).toMatch(/VoiceOver/);
  expect(shortcutNote('Control+Command+S')).toBeNull();
  expect(shortcutNote('')).toBeNull();

  const { shortcuts } = buildDefaults('/tmp');
  for (const action of ['speakClipboard', 'togglePlayback', 'stop'] as const) {
    expect(shortcutNote(shortcuts[action])).toBeNull();
    expect(shortcutError(shortcuts[action], action, shortcuts)).toBeNull();
    expect(accepted(shortcuts[action])).toBe(true);
  }
});
