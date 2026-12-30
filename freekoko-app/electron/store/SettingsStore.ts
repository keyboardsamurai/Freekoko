import { renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { Rectangle } from 'electron';

import log from '../log';
import { damagedPath } from '../setAside';
import type { AppSettings, ShortcutAction } from '../types';
import { portError } from '../../shared/ports';
import { DEFAULT_SHORTCUTS } from '../../shared/shortcuts';
import { DEFAULT_MODEL, makeVoiceRef } from '../../shared/voiceRef';

/**
 * Typed wrapper around electron-store. Broadcasts `changed` events via
 * its EventEmitter; the IPC layer wires these to `on:settings-changed`.
 *
 * We import `electron` and `electron-store` lazily so the module can be
 * imported by Vitest tests running outside Electron without blowing up.
 */

export const DEFAULT_PORT = 5002;

const SHORTCUT_ACTIONS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[];

export function buildDefaults(musicDir: string): AppSettings {
  return {
    port: DEFAULT_PORT,
    defaultVoice: makeVoiceRef(DEFAULT_MODEL, 'af_heart'),
    defaultSpeed: 1.0,
    autoStartServer: true,
    launchOnLogin: false,
    outputDir: path.join(musicDir, 'freekoko'),
    shortcuts: { ...DEFAULT_SHORTCUTS },
    pronunciations: [],
    voiceBlends: [],
  };
}

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '';
const isBoolean = (v: unknown): boolean => typeof v === 'boolean';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringOfLength = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length >= 1 && v.length <= max;

// The names Electron accepts for the four macOS modifiers.
const MODIFIERS: Record<string, string> = {
  command: 'command',
  cmd: 'command',
  commandorcontrol: 'command',
  cmdorctrl: 'command',
  super: 'command',
  meta: 'command',
  control: 'control',
  ctrl: 'control',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
};
const F_KEY = /^f([1-9]|1\d|2[0-4])$/;
// One printable ASCII character except "+", or a key Electron knows by name.
const PLAIN_KEY =
  /^([!-*,-~]|plus|space|tab|backspace|delete|insert|return|enter|up|down|left|right|home|end|pageup|pagedown|escape|esc|num\d|numdec|numadd|numsub|nummult|numdiv)$/;
const KEY_ALIASES: Record<string, string> = { enter: 'return', esc: 'escape' };

/**
 * One spelling per key combination, so that duplicates can be compared, or null
 * when the accelerator is not usable as a global shortcut.
 */
function canonicalAccelerator(accelerator: string): string | null {
  const parts = accelerator.toLowerCase().split('+');
  const key = parts.pop() ?? '';
  if (!parts.every((p) => Object.hasOwn(MODIFIERS, p))) return null;
  const modifiers = [...new Set(parts.map((p) => MODIFIERS[p]))].sort();
  const usable = modifiers.some((m) => m !== 'shift')
    ? F_KEY.test(key) || PLAIN_KEY.test(key)
    : modifiers.length === 0 && F_KEY.test(key);
  return usable ? [...modifiers, KEY_ALIASES[key] ?? key].join('+') : null;
}

/**
 * Keep each usable stored shortcut and give the other actions their default, or
 * none when a kept shortcut already uses it.
 */
function repairShortcuts(stored: unknown): Record<ShortcutAction, string> {
  const out = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a, ''])) as Record<
    ShortcutAction,
    string
  >;
  const used = new Set<string>();
  const assign = (action: ShortcutAction, accelerator: unknown): boolean => {
    if (accelerator === '') return true;
    if (typeof accelerator !== 'string') return false;
    const canonical = canonicalAccelerator(accelerator);
    if (canonical === null || used.has(canonical)) return false;
    used.add(canonical);
    out[action] = accelerator;
    return true;
  };
  const source = isObject(stored) ? stored : {};
  const unset = SHORTCUT_ACTIONS.filter((a) => !assign(a, source[a]));
  for (const action of unset) assign(action, DEFAULT_SHORTCUTS[action]);
  return out;
}

/** Valid when there is nothing to repair. */
function areShortcuts(v: unknown): boolean {
  if (!isObject(v) || Object.keys(v).length !== SHORTCUT_ACTIONS.length) return false;
  const repaired = repairShortcuts(v);
  return SHORTCUT_ACTIONS.every((a) => v[a] === repaired[a]);
}

// The sidecar refuses a request with a blank `from`, or with a lone surrogate
// anywhere, and the list goes along with every request.
const VISIBLE = /[^\s\p{M}\p{Cc}\p{Cf}]/u;
const LONE_SURROGATE = /\p{Cs}/u;

const isPronunciation = (p: unknown): boolean =>
  isObject(p) &&
  isStringOfLength(p.from, 100) &&
  isStringOfLength(p.to, 200) &&
  VISIBLE.test(p.from) &&
  !LONE_SURROGATE.test(p.from + '\n' + p.to);

/** The sidecar's grammar (`VoiceBlend.swift`), without its optional spaces. */
function isBlendExpression(expression: string): boolean {
  const terms = expression.split('+').map((term) => /^(\w+)(?:\*(\d+(?:\.\d+)?))?$/.exec(term));
  return (
    terms.length >= 2 &&
    terms.length <= 4 &&
    terms.every((t) => t !== null && Number(t[2] ?? 1) > 0 && Number(t[2] ?? 1) <= 100) &&
    new Set(terms.map((t) => t?.[1])).size === terms.length
  );
}

const usablePronunciations = (v: unknown): unknown[] =>
  Array.isArray(v) ? v.filter(isPronunciation).slice(0, 500) : [];

function usableVoiceBlends(v: unknown): unknown[] {
  if (!Array.isArray(v)) return [];
  const names = new Set<string>();
  return v
    .filter((b: unknown) => {
      if (!isObject(b) || !isStringOfLength(b.name, 40) || names.has(b.name)) return false;
      if (!isStringOfLength(b.expression, 200) || !isBlendExpression(b.expression)) return false;
      names.add(b.name);
      return true;
    })
    .slice(0, 50);
}

/** Valid when every entry is usable. */
const allUsable =
  (usable: (v: unknown) => unknown[]) =>
  (v: unknown): boolean =>
    Array.isArray(v) && usable(v).length === v.length;

const VALIDATORS: Record<keyof AppSettings, (v: unknown) => boolean> = {
  port: (v) => portError(v) === null,
  defaultVoice: isNonEmptyString,
  defaultSpeed: (v) => typeof v === 'number' && v >= 0.5 && v <= 2,
  autoStartServer: isBoolean,
  launchOnLogin: isBoolean,
  outputDir: isNonEmptyString,
  shortcuts: areShortcuts,
  pronunciations: allUsable(usablePronunciations),
  voiceBlends: allUsable(usableVoiceBlends),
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

/** macOS keeps this setting: it can be changed in System Settings too. */
export interface LoginItem {
  get(): boolean;
  set(on: boolean): void;
}

export class SettingsStore extends EventEmitter {
  private impl: StoreLike;
  private defaults: AppSettings;
  /** Stands in for the stored `launchOnLogin`, which nothing reads then. */
  loginItem?: LoginItem;

  /** `historyDir` was the default for `outputDir` once: the app's own store, in a
   * folder Finder hides. */
  constructor(impl: StoreLike, defaults: AppSettings, historyDir?: string) {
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
    const outputDir = this.impl.get<unknown>('outputDir');
    if (!isNonEmptyString(outputDir) || (historyDir && path.resolve(outputDir) === historyDir)) {
      this.impl.set('outputDir', defaults.outputDir);
    }
    const shortcuts = this.impl.get<unknown>('shortcuts');
    if (!areShortcuts(shortcuts)) this.impl.set('shortcuts', repairShortcuts(shortcuts));
    // One bad entry must not cost the user the others.
    for (const [key, usable] of [
      ['pronunciations', usablePronunciations],
      ['voiceBlends', usableVoiceBlends],
    ] as const) {
      const stored = this.impl.get(key);
      if (!VALIDATORS[key](stored)) this.impl.set(key, usable(stored));
    }
  }

  get<K extends keyof AppSettings>(key: K): AppSettings[K] {
    if (key === 'launchOnLogin' && this.loginItem) return this.loginItem.get() as AppSettings[K];
    const v = this.impl.get<AppSettings[K]>(key as string);
    return (v === undefined ? this.defaults[key] : v) as AppSettings[K];
  }

  set<K extends keyof AppSettings>(key: K, value: AppSettings[K]): AppSettings {
    return this.setMany({ [key]: value } as Partial<AppSettings>);
  }

  setMany(patch: Partial<AppSettings>): AppSettings {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (k === 'launchOnLogin' && this.loginItem) this.loginItem.set(v === true);
      else this.impl.set(k, v);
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
    if (this.loginItem) out.launchOnLogin = this.loginItem.get();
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

  // Kept the same way: whether closing the window has been explained.
  getCloseExplained(): boolean {
    return this.impl.get('closeExplained') === true;
  }

  setCloseExplained(): void {
    this.impl.set('closeExplained', true);
  }
}

/**
 * Factory that wires up a real electron-store instance. Kept separate
 * so unit tests can bypass the electron-store dependency entirely.
 */
export async function createSettingsStore(userDataDir: string): Promise<SettingsStore> {
  const defaults = buildDefaults(path.join(os.homedir(), 'Music'));
  // electron-store v10 is ESM-only — use dynamic import.
  const mod = (await import('electron-store')) as unknown as {
    default: new (opts: { defaults: AppSettings }) => StoreLike;
  };
  const Ctor = mod.default;
  let impl: StoreLike;
  try {
    impl = new Ctor({ defaults });
  } catch (err) {
    // Without settings there would be no window and no menu bar icon.
    const file = path.join(userDataDir, 'config.json');
    const kept = damagedPath(file);
    renameSync(file, kept);
    log.error(`settings unreadable, kept as ${path.basename(kept)}`, err);
    impl = new Ctor({ defaults });
  }
  return new SettingsStore(impl, defaults, path.join(userDataDir, 'history'));
}
