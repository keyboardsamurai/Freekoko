import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import log from '../log';
import { damagedPath } from '../setAside';
import type { HistoryItem, ParamValue, Segment } from '../types';

const INDEX_FILENAME = 'index.json';
const INDEX_TMP_FILENAME = 'index.json.tmp';

/** Hard cap on retained entries; older entries (and their WAVs) are evicted. */
export const HISTORY_MAX_ENTRIES = 500;

/** Preview window used by the list UI. */
const PREVIEW_MAX_CHARS = 120;

export interface HistoryAddInput {
  text: string;
  voice: string;
  speed: number;
  wavBuffer: Buffer;
  sampleCount: number;
  durationMs: number;
  /** Optional override; tests/callers can pass a stable id. */
  id?: string;
  /** Optional override; defaults to `new Date().toISOString()`. */
  createdAt?: string;
  /**
   * Set to `true` when the WAV came from a streaming generation that the
   * user aborted. Persisted as a flag on the index entry. Missing /
   * `false` → not stored on disk (back-compat with legacy index files).
   */
  partial?: boolean;
  model?: string;
  sampleRate?: number;
  params?: Record<string, ParamValue>;
  segments?: Segment[];
}

/**
 * Persists generated WAVs and a reverse-chronological JSON index.
 *
 * Layout (inside `baseDir`):
 *   index.json        — HistoryItem[], newest first.
 *   {uuid}.wav        — one WAV file per entry.
 *
 * The index is written atomically (tmp file + rename) to survive crashes
 * mid-write. On trim, evicted WAVs are deleted as a best effort — failures
 * are swallowed to keep `add()` resilient.
 */
export class HistoryStore {
  private readonly baseDir: string;
  private readonly maxEntries: number;
  private items: HistoryItem[] = [];
  private loaded: Promise<void> | undefined;
  /** The index on disk has entries that `items` lacks. */
  private dropped = false;
  /** Changes to the index run one at a time: each starts from the last result. */
  private lastChange: Promise<unknown> = Promise.resolve();

  constructor(baseDir: string, opts: { maxEntries?: number } = {}) {
    this.baseDir = baseDir;
    this.maxEntries = opts.maxEntries ?? HISTORY_MAX_ENTRIES;
  }

  get dir(): string {
    return this.baseDir;
  }

  /**
   * Ensures the directory exists and loads the index into memory, once. Rejects,
   * to be tried again by the next call, when an index that can't be read can't be
   * kept under another name either.
   */
  init(): Promise<void> {
    return (this.loaded ??= this.load().catch((err) => {
      this.loaded = undefined;
      throw err;
    }));
  }

  private async load(): Promise<void> {
    await fsp.mkdir(this.baseDir, { recursive: true });
    const indexPath = path.join(this.baseDir, INDEX_FILENAME);
    let stored: unknown;
    try {
      stored = JSON.parse(await fsp.readFile(indexPath, 'utf8'));
      if (!Array.isArray(stored)) throw new TypeError('not a list');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        // The recordings are still there, and their list may be repairable.
        const kept = damagedPath(indexPath);
        await fsp.rename(indexPath, kept);
        log.error(`history index unreadable, kept as ${path.basename(kept)}`, err);
      }
      return this.writeIndex([]);
    }
    const list = stored as unknown[];
    this.items = list.filter(isHistoryItem).map(withoutBadSegments);
    this.dropped = this.items.length < list.length;
    if (this.dropped) log.warn(`history: ${list.length - this.items.length} unusable entries`);
  }

  /** Adds a new entry. Writes the WAV, prepends to index, trims, and persists. */
  async add(input: HistoryAddInput): Promise<HistoryItem> {
    await this.init();
    const id = input.id ?? crypto.randomUUID();
    const wavFilename = `${id}.wav`;
    const wavPath = path.join(this.baseDir, wavFilename);
    const previewText = makePreview(input.text);
    const createdAt = input.createdAt ?? new Date().toISOString();

    const item: HistoryItem = {
      id,
      createdAt,
      text: input.text,
      voice: input.voice,
      speed: input.speed,
      sampleCount: input.sampleCount,
      durationMs: input.durationMs,
      wavFilename,
      previewText,
      ...(input.partial ? { partial: true } : {}),
      model: input.model,
      sampleRate: input.sampleRate,
      params: input.params,
      ...(input.segments?.length ? { segments: input.segments } : {}),
    };

    try {
      await fsp.writeFile(wavPath, input.wavBuffer);
      return await this.change(async () => {
        const all = [item, ...this.items];
        const kept = all.slice(0, this.maxEntries);
        await this.writeIndex(kept);
        this.items = kept;
        for (const dead of all.slice(this.maxEntries)) {
          await this.deleteWavQuietly(dead.wavFilename);
        }
        return item;
      });
    } catch (err) {
      await this.deleteWavQuietly(wavFilename);
      throw err;
    }
  }

  /** Returns entries in reverse-chronological order (newest first). */
  async list(limit = 50, offset = 0): Promise<HistoryItem[]> {
    await this.init();
    const safeLimit = Math.max(0, Math.min(limit, this.items.length));
    const safeOffset = Math.max(0, Math.min(offset, this.items.length));
    return this.items.slice(safeOffset, safeOffset + safeLimit);
  }

  async get(
    id: string
  ): Promise<{ item: HistoryItem; wavPath: string } | null> {
    await this.init();
    const item = this.items.find((it) => it.id === id);
    if (!item) return null;
    return {
      item,
      wavPath: path.join(this.baseDir, item.wavFilename),
    };
  }

  /** Returns true if an entry was removed. */
  async delete(id: string): Promise<boolean> {
    await this.init();
    return this.change(async () => {
      const removed = this.items.find((it) => it.id === id);
      if (!removed) return false;
      const rest = this.items.filter((it) => it !== removed);
      await this.writeIndex(rest);
      this.items = rest;
      await this.deleteWavQuietly(removed.wavFilename);
      return true;
    });
  }

  /** Deletes every WAV and resets the index to empty. */
  async clear(): Promise<void> {
    await this.init();
    await this.change(async () => {
      const toDelete = this.items;
      await this.writeIndex([]);
      this.items = [];
      for (const it of toDelete) {
        await this.deleteWavQuietly(it.wavFilename);
      }
    });
  }

  /**
   * Read the raw WAV bytes for a history entry. Returns null when the id
   * is unknown or the file is missing.
   */
  async readWav(id: string): Promise<Buffer | null> {
    const hit = await this.get(id);
    if (!hit) return null;
    try {
      return await fsp.readFile(hit.wavPath);
    } catch {
      return null;
    }
  }

  /** Copies the WAV for `id` to `destPath`. Returns the destPath on success. */
  async saveWavAs(id: string, destPath: string): Promise<string | null> {
    const hit = await this.get(id);
    if (!hit) return null;
    await fsp.copyFile(hit.wavPath, destPath);
    return destPath;
  }

  // -------------------------------------------------------------- internals

  private change<T>(run: () => Promise<T>): Promise<T> {
    const result = this.lastChange.then(run);
    this.lastChange = result.catch(() => undefined);
    return result;
  }

  private async writeIndex(items: HistoryItem[]): Promise<void> {
    const indexPath = path.join(this.baseDir, INDEX_FILENAME);
    if (this.dropped) {
      await fsp.copyFile(indexPath, damagedPath(indexPath));
      this.dropped = false;
    }
    const tmpPath = path.join(this.baseDir, INDEX_TMP_FILENAME);
    const body = JSON.stringify(items, null, 2);
    await fsp.writeFile(tmpPath, body, 'utf8');
    await fsp.rename(tmpPath, indexPath);
  }

  private async deleteWavQuietly(wavFilename: string): Promise<void> {
    const wavPath = path.join(this.baseDir, wavFilename);
    try {
      await fsp.unlink(wavPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code && code !== 'ENOENT') {
        // Swallow — deletion is best-effort. Caller has already updated
        // the index; a stale WAV will be re-evicted on next trim.
      }
    }
  }
}

function makePreview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= PREVIEW_MAX_CHARS
    ? collapsed
    : collapsed.slice(0, PREVIEW_MAX_CHARS - 1) + '\u2026';
}

function isHistoryItem(x: unknown): x is HistoryItem {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  // `partial` is optional and back-compat: legacy entries omit it entirely.
  const partialOk =
    o.partial === undefined || typeof o.partial === 'boolean';
  return (
    typeof o.id === 'string' &&
    typeof o.createdAt === 'string' &&
    typeof o.text === 'string' &&
    typeof o.voice === 'string' &&
    typeof o.speed === 'number' &&
    typeof o.sampleCount === 'number' &&
    typeof o.durationMs === 'number' &&
    typeof o.wavFilename === 'string' &&
    typeof o.previewText === 'string' &&
    partialOk
  );
}

/** Timings are a convenience: bad ones are dropped, the recording is kept. */
function withoutBadSegments(item: HistoryItem): HistoryItem {
  const { segments, ...rest } = item;
  const ok =
    segments === undefined ||
    (Array.isArray(segments) && segments.every((s) => isSegment(s, item.text.length)));
  return ok ? item : rest;
}

function isSegment(x: unknown, textLength: number): x is Segment {
  if (!x || typeof x !== 'object') return false;
  const { start, end, t0, t1 } = x as Segment;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    Number.isFinite(t0) &&
    Number.isFinite(t1) &&
    0 <= start &&
    start <= end &&
    end <= textLength &&
    0 <= t0 &&
    t0 <= t1
  );
}

/** Factory used by main.ts; kept separate so tests can stub the path. */
export function createHistoryStore(userDataDir: string): HistoryStore {
  return new HistoryStore(path.join(userDataDir, 'history'));
}

/** Eager directory check — returns true when `dir` exists. */
export async function historyDirExists(dir: string): Promise<boolean> {
  try {
    const st = await fsp.stat(dir);
    return st.isDirectory();
  } catch {
    return false;
  }
}

// re-exported for callers that want the sync existence check (main.ts).
export { fs };
