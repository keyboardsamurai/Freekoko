import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { Rectangle } from 'electron';

import type { AppSettings } from '../types';
import { portError } from '../../shared/ports';
import { DEFAULT_MODEL, makeVoiceRef } from '../../shared/voiceRef';

/**
 * Typed wrapper around electron-store. Broadcasts `changed` events via
 * its EventEmitter; the IPC layer wires these to `on:settings-changed`.
 *
 * We import `electron` and `electron-store` lazily so the module can be
 * imported by Vitest tests running outside Electron without blowing up.
 */

export const DEFAULT_PORT = 5002;

export function buildDefaults(userDataDir: string): AppSettings {
  return {
    port: DEFAULT_PORT,
    defaultVoice: makeVoiceRef(DEFAULT_MODEL, 'af_heart'),
    defaultSpeed: 1.0,
    autoStartServer: true,
    launchOnLogin: false,
    outputDir: path.join(userDataDir, 'history'),
  };
}

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '';
const isBoolean = (v: unknown): boolean => typeof v === 'boolean';

const VALIDATORS: Record<keyof AppSettings, (v: unknown) => boolean> = {
  port: (v) => portError(v) === null,
  defaultVoice: isNonEmptyString,
  defaultSpeed: (v) => typeof v === 'number' && v >= 0.5 && v <= 2,
  autoStartServer: isBoolean,
  launchOnLogin: isBoolean,
  outputDir: isNonEmptyString,
};

/** Why an untrusted settings patch must be refused, or null when it is valid. */
export function settingsPatchError(patch: unknown): string | null {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    return 'Settings must be an object.';
  }
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(VALIDATORS, key)) return `Unknown setting: ${key}.`;
    if (!VALIDATORS[key as keyof AppSettings](value)) {
      return (key === 'port' && portError(value)) || `Invalid value for ${key}.`;
    }
  }
  return null;
}

export interface StoreLike {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  store: Record<string, unknown>;
}

export class SettingsStore extends EventEmitter {
  private impl: StoreLike;
  private defaults: AppSettings;

  constructor(impl: StoreLike, defaults: AppSettings) {
    super();
    this.impl = impl;
    this.defaults = defaults;
    // Hydrate any missing keys with defaults.
    for (const [k, v] of Object.entries(defaults)) {
      if (this.impl.get(k) === undefined) {
        this.impl.set(k, v);
      }
    }
    // Stores written before multi-model support hold a bare Kokoro voice id.
    // The file can be hand-edited, so the value may be anything.
    const voice = this.impl.get<unknown>('defaultVoice');
    if (!isNonEmptyString(voice)) {
      this.impl.set('defaultVoice', defaults.defaultVoice);
    } else if (!voice.includes(':')) {
      this.impl.set('defaultVoice', makeVoiceRef(DEFAULT_MODEL, voice));
    }
  }

  get<K extends keyof AppSettings>(key: K): AppSettings[K] {
    const v = this.impl.get<AppSettings[K]>(key as string);
    return (v === undefined ? this.defaults[key] : v) as AppSettings[K];
  }

  set<K extends keyof AppSettings>(key: K, value: AppSettings[K]): AppSettings {
    this.impl.set(key as string, value);
    const all = this.getAll();
    this.emit('changed', all);
    return all;
  }

  setMany(patch: Partial<AppSettings>): AppSettings {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      this.impl.set(k, v);
    }
    const all = this.getAll();
    this.emit('changed', all);
    return all;
  }

  getAll(): AppSettings {
    const out = { ...this.defaults };
    for (const k of Object.keys(this.defaults) as (keyof AppSettings)[]) {
      const v = this.impl.get(k as string);
      if (v !== undefined) (out as Record<string, unknown>)[k as string] = v;
    }
    return out;
  }

  // Window bounds share the store file but are not an app setting: they stay
  // out of getAll() and never emit `changed`.
  getWindowBounds(): unknown {
    return this.impl.get('windowBounds');
  }

  setWindowBounds(bounds: Rectangle): void {
    this.impl.set('windowBounds', bounds);
  }
}

/**
 * Factory that wires up a real electron-store instance. Kept separate
 * so unit tests can bypass the electron-store dependency entirely.
 */
export async function createSettingsStore(userDataDir: string): Promise<SettingsStore> {
  const defaults = buildDefaults(userDataDir);
  // electron-store v10 is ESM-only — use dynamic import.
  const mod = (await import('electron-store')) as unknown as {
    default: new (opts: { defaults: AppSettings }) => StoreLike;
  };
  const Ctor = mod.default;
  const impl = new Ctor({ defaults });
  return new SettingsStore(impl, defaults);
}
