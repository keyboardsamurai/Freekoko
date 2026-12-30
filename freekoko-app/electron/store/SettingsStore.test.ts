import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SettingsStore,
  createSettingsStore,
  buildDefaults,
  settingsPatchError,
  type StoreLike,
} from './SettingsStore';

vi.mock('electron-log', () => ({ default: { error: vi.fn() } }));
// Reads its file when it is made and throws if that is damaged, like the real one.
const file = vi.hoisted(() => ({ path: '' }));
vi.mock('electron-store', () => ({
  default: class {
    store: Record<string, unknown>;
    constructor() {
      this.store = fs.existsSync(file.path) ? JSON.parse(fs.readFileSync(file.path, 'utf8')) : {};
    }
    get(key: string) {
      return this.store[key];
    }
    set(key: string, value: unknown) {
      this.store[key] = value;
    }
  },
}));

function makeInMemoryStore(): StoreLike {
  const backing: Record<string, unknown> = {};
  return {
    get<T>(key: string): T | undefined {
      return backing[key] as T | undefined;
    },
    set(key: string, value: unknown) {
      backing[key] = value;
    },
    get store(): Record<string, unknown> {
      return backing;
    },
  };
}

const SHORTCUTS = {
  speakClipboard: 'Control+Shift+Command+S',
  speakSelection: '',
  togglePlayback: 'Control+Shift+Command+P',
  stop: 'Control+Shift+Command+.',
};
const BLEND = { name: 'Warm', expression: 'af_heart*0.6+bf_emma*0.4' };

describe('SettingsStore', () => {
  it('returns defaults when the backing store is empty', () => {
    const defaults = buildDefaults('/tmp/freekoko-test');
    const store = new SettingsStore(makeInMemoryStore(), defaults);
    expect(store.getAll()).toEqual(defaults);
    expect(store.get('port')).toBe(5002);
    expect(store.get('defaultVoice')).toBe('kokoro:af_heart');
    expect(store.get('autoStartServer')).toBe(true);
    expect(store.get('launchOnLogin')).toBe(false);
    expect(store.get('defaultSpeed')).toBe(1.0);
    expect(store.get('outputDir')).toBe('/tmp/freekoko-test/freekoko');
  });

  it.each([
    ['/data/history', '/Music/freekoko'],
    ['/data/history/', '/Music/freekoko'],
    ['/Users/me/Desktop', '/Users/me/Desktop'],
    ['/data/history/mine', '/data/history/mine'],
    [42, '/Music/freekoko'],
  ])('saves in Music only for those who never chose a folder: %j', (stored, expected) => {
    const impl = makeInMemoryStore();
    impl.set('outputDir', stored);
    new SettingsStore(impl, buildDefaults('/Music'), '/data/history');
    expect(impl.get('outputDir')).toBe(expected);
  });

  it('normalises a bare defaultVoice once and leaves refs alone', () => {
    const defaults = buildDefaults('/tmp/freekoko-test');
    const legacy = makeInMemoryStore();
    legacy.set('defaultVoice', 'bf_alice');
    new SettingsStore(legacy, defaults);
    expect(legacy.get('defaultVoice')).toBe('kokoro:bf_alice');

    const current = makeInMemoryStore();
    current.set('defaultVoice', 'kartoffel-nano:m10');
    new SettingsStore(current, defaults);
    expect(current.get('defaultVoice')).toBe('kartoffel-nano:m10');
  });

  it.each([42, null, {}, [], true, '', ' '])(
    'resets an unusable stored defaultVoice (%j) to the default',
    (bad) => {
      const impl = makeInMemoryStore();
      impl.set('defaultVoice', bad);
      new SettingsStore(impl, buildDefaults('/tmp/freekoko-test'));
      expect(impl.get('defaultVoice')).toBe('kokoro:af_heart');
    }
  );

  it('starts with the default shortcuts and empty lists', () => {
    const all = new SettingsStore(makeInMemoryStore(), buildDefaults('/tmp/x')).getAll();
    expect(all.shortcuts).toEqual(SHORTCUTS);
    expect(all.pronunciations).toEqual([]);
    expect(all.voiceBlends).toEqual([]);
  });

  it('leaves the shortcuts of an existing installation alone', () => {
    const old = {
      speakClipboard: 'Control+Alt+S',
      speakSelection: '',
      togglePlayback: 'Control+Alt+P',
      stop: 'Control+Alt+.',
    };
    const impl = makeInMemoryStore();
    impl.set('shortcuts', old);
    expect(new SettingsStore(impl, buildDefaults('/tmp/x')).getAll().shortcuts).toEqual(old);
  });

  it.each([
    ['not an object', 'x', SHORTCUTS],
    ['a missing action', { stop: 'F6' }, { ...SHORTCUTS, stop: 'F6' }],
    [
      'an unusable value and an unknown action',
      { ...SHORTCUTS, stop: 'S', speakSelection: 'Command+Alt+R', other: 'F1' },
      { ...SHORTCUTS, speakSelection: 'Command+Alt+R' },
    ],
    [
      'a duplicate',
      { ...SHORTCUTS, togglePlayback: 'F5', stop: 'f5' },
      { ...SHORTCUTS, togglePlayback: 'F5' },
    ],
    [
      'a default that a kept shortcut already uses',
      { ...SHORTCUTS, speakSelection: 'Shift+Ctrl+Cmd+P', togglePlayback: 7 },
      { ...SHORTCUTS, speakSelection: 'Shift+Ctrl+Cmd+P', togglePlayback: '' },
    ],
  ])('repairs stored shortcuts with %s', (_name, stored, expected) => {
    const impl = makeInMemoryStore();
    impl.set('shortcuts', stored);
    new SettingsStore(impl, buildDefaults('/tmp/x'));
    expect(impl.get('shortcuts')).toEqual(expected);
  });

  it('drops the unusable entries of stored lists and keeps the rest', () => {
    const load = (pronunciations: unknown, voiceBlends: unknown) => {
      const impl = makeInMemoryStore();
      impl.set('pronunciations', pronunciations);
      impl.set('voiceBlends', voiceBlends);
      const { pronunciations: p, voiceBlends: v } = new SettingsStore(
        impl,
        buildDefaults('/tmp/x')
      ).getAll();
      return [p, v];
    };
    const pair = { from: 'SQL', to: 'sequel' };
    const other = { ...BLEND, name: 'Other' };
    expect(
      load(
        [pair, { from: ' ', to: 'x' }, null, pair],
        [{ ...BLEND, expression: 'a*.5+b*.5' }, BLEND, { ...other, name: 'Warm' }, 7, other]
      )
    ).toEqual([
      [pair, pair],
      [BLEND, other],
    ]);
    expect(load(Array(501).fill(pair), 'x')).toEqual([Array(500).fill(pair), []]);
  });

  it.each([' ', '\t\n', '\u00a0', '\u0085', ' \u0301', '\ud83d', 'a\ude00'])(
    'refuses the pronunciation of %j, which would break every request',
    (from) => expect(settingsPatchError({ pronunciations: [{ from, to: 'x' }] })).not.toBeNull()
  );

  it('refuses a lone surrogate in `to`, and accepts emoji', () => {
    expect(settingsPatchError({ pronunciations: [{ from: 'a', to: '\ud83d' }] })).not.toBeNull();
    expect(settingsPatchError({ pronunciations: [{ from: '😀', to: ' 😀' }] })).toBeNull();
  });

  it.each(['a*.5+b*.5', 'a*0+b', 'a*0.0+b', 'a*101+b', 'a*100.1+b', 'a*1.+b', 'a+a', 'a*2+b+a*3', 'a+', 'a*-1+b'])(
    'refuses the blend %s, as the sidecar does',
    (expression) =>
      expect(settingsPatchError({ voiceBlends: [{ ...BLEND, expression }] })).not.toBeNull()
  );

  it.each(['', 'F5', 'Command+F24', 'Cmd+Shift+Plus', 'Alt+/', 'Meta+Space'])(
    'accepts the shortcut %j',
    (stop) => expect(settingsPatchError({ shortcuts: { ...SHORTCUTS, stop } })).toBeNull()
  );

  it.each(['S', 'Shift+S', 'Shift+F5', 'F25', 'Control', 'Control+', 'Hyper+S', 'Control+ä', 'Control++', 5])(
    'refuses the shortcut %j',
    (stop) =>
      expect(settingsPatchError({ shortcuts: { ...SHORTCUTS, stop } })).toEqual(expect.any(String))
  );

  it('settingsPatchError checks the shortcut set and both lists', () => {
    const pair = { from: 'a'.repeat(100), to: 'b'.repeat(200) };
    const blends = (n: number) => Array.from({ length: n }, (_, i) => ({ ...BLEND, name: `b${i}` }));
    for (const ok of [
      { pronunciations: Array(500).fill(pair) },
      { voiceBlends: blends(50) },
      { voiceBlends: [{ name: 'n'.repeat(40), expression: 'a+b*0.5+c*100+d' }] },
    ]) {
      expect(settingsPatchError(ok)).toBeNull();
    }
    for (const bad of [
      { shortcuts: {} },
      { shortcuts: { ...SHORTCUTS, extra: '' } },
      { shortcuts: { ...SHORTCUTS, stop: 'Cmd+Shift+Ctrl+s' } },
      { pronunciations: {} },
      { pronunciations: [null] },
      { pronunciations: [{ from: 'a'.repeat(101), to: 'x' }] },
      { pronunciations: [{ from: 'a', to: '' }] },
      { pronunciations: [{ from: 'a', to: 'b'.repeat(201) }] },
      { pronunciations: Array(501).fill(pair) },
      { voiceBlends: blends(51) },
      { voiceBlends: [BLEND, BLEND] },
      { voiceBlends: [{ ...BLEND, name: '' }] },
      { voiceBlends: [{ ...BLEND, name: 'n'.repeat(41) }] },
      { voiceBlends: [{ ...BLEND, expression: 'af_heart' }] },
      { voiceBlends: [{ ...BLEND, expression: 'a+b+c+d+e' }] },
      { voiceBlends: [{ ...BLEND, expression: `a+${'b'.repeat(199)}` }] },
    ]) {
      expect(settingsPatchError(bad), JSON.stringify(bad).slice(0, 80)).toEqual(expect.any(String));
    }
  });

  it('settingsPatchError accepts known keys in range and refuses the rest', () => {
    for (const ok of [
      {},
      buildDefaults('/tmp/freekoko-test'),
      { port: 1024, defaultSpeed: 0.5 },
      { port: 65535, defaultSpeed: 2 },
    ]) {
      expect(settingsPatchError(ok)).toBeNull();
    }
    for (const bad of [
      null,
      undefined,
      [],
      'port',
      { port: 1023 },
      { port: 65536 },
      { port: 5002.5 },
      { port: '5002' },
      { defaultSpeed: 0.49 },
      { defaultSpeed: 2.01 },
      { defaultSpeed: NaN },
      { defaultVoice: 42 },
      { outputDir: '' },
      { launchOnLogin: 1 },
      { autoStartServer: 'true' },
      { windowBounds: {} },
      { toString: 'x' },
    ]) {
      expect(settingsPatchError(bad), JSON.stringify(bad)).toEqual(expect.any(String));
    }
  });

  it('refuses the ports that fetch refuses, and says why', () => {
    for (const port of [2049, 5060, 5061, 6000, 6665, 6669, 10080]) {
      expect(settingsPatchError({ port })).toBe('That port is reserved. Choose another.');
    }
    expect(settingsPatchError({ port: 6670 })).toBeNull();
  });

  it('persists writes and returns them from get()', () => {
    const defaults = buildDefaults('/tmp/freekoko-test');
    const store = new SettingsStore(makeInMemoryStore(), defaults);
    store.set('port', 5050);
    expect(store.get('port')).toBe(5050);
    expect(store.getAll().port).toBe(5050);
  });

  it('emits a changed event on set()', () => {
    const defaults = buildDefaults('/tmp/freekoko-test');
    const store = new SettingsStore(makeInMemoryStore(), defaults);
    const spy = vi.fn();
    store.on('changed', spy);
    store.set('defaultSpeed', 1.25);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0][0].defaultSpeed).toBe(1.25);
  });

  it('supports partial updates via setMany()', () => {
    const defaults = buildDefaults('/tmp/freekoko-test');
    const store = new SettingsStore(makeInMemoryStore(), defaults);
    const spy = vi.fn();
    store.on('changed', spy);
    store.setMany({ port: 5099, defaultVoice: 'kokoro:bf_alice' });
    expect(store.get('port')).toBe(5099);
    expect(store.get('defaultVoice')).toBe('kokoro:bf_alice');
    // Unchanged keys remain at defaults.
    expect(store.get('defaultSpeed')).toBe(1.0);
    expect(spy).toHaveBeenCalledOnce();
  });

  it('remembers that closing the window was explained, without calling it a setting', () => {
    const impl = makeInMemoryStore();
    const store = new SettingsStore(impl, buildDefaults('/tmp/fk'));
    const changed = vi.fn();
    store.on('changed', changed);
    expect(store.getCloseExplained()).toBe(false);
    store.setCloseExplained();
    expect(new SettingsStore(impl, buildDefaults('/tmp/fk')).getCloseExplained()).toBe(true);
    expect(store.getAll()).not.toHaveProperty('closeExplained');
    expect(changed).not.toHaveBeenCalled();
  });

  it('leaves launchOnLogin to macOS, and writes it only when it is set', () => {
    const store = new SettingsStore(makeInMemoryStore(), buildDefaults('/tmp'));
    const loginItem = { on: true, get: vi.fn(() => loginItem.on), set: vi.fn((on: boolean) => void (loginItem.on = on)) };
    store.loginItem = loginItem;
    expect(store.get('launchOnLogin')).toBe(true);
    store.set('port', 5050);
    expect(loginItem.set).not.toHaveBeenCalled();
    loginItem.on = false;
    expect(store.getAll().launchOnLogin).toBe(false);
    expect(store.setMany({ launchOnLogin: true }).launchOnLogin).toBe(true);
    expect(loginItem.set.mock.calls).toEqual([[true]]);
  });
});

it('starts with defaults when the settings file is damaged, and keeps that file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freekoko-settings-'));
  file.path = path.join(dir, 'config.json');
  fs.writeFileSync(file.path, '{"port": 5051, "shor');
  const store = await createSettingsStore(dir);
  expect(store.get('port')).toBe(5002);
  const [kept] = fs.readdirSync(dir);
  expect(kept).toMatch(/^config\.damaged-.*\.json$/);
  expect(fs.readFileSync(path.join(dir, kept), 'utf8')).toContain('5051');
  fs.rmSync(dir, { recursive: true });
});
