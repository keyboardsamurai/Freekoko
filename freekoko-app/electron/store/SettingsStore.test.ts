import { describe, expect, it, vi } from 'vitest';
import {
  SettingsStore,
  buildDefaults,
  settingsPatchError,
  type StoreLike,
} from './SettingsStore';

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
    expect(store.get('outputDir')).toContain('history');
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
});
