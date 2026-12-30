import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn() } }));

import { HistoryStore } from './HistoryStore';

function makeTempDir(): string {
  return path.join(os.tmpdir(), `freekoko-history-test-${crypto.randomUUID()}`);
}

function wav(n: number): Buffer {
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(n, 40);
  return b;
}

describe('HistoryStore', () => {
  let dir: string;
  let store: HistoryStore;

  beforeEach(async () => {
    dir = makeTempDir();
    store = new HistoryStore(dir, { maxEntries: 4 });
    await store.init();
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('init() creates the base dir and empty index', async () => {
    expect(fs.existsSync(dir)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'index.json'))).toBe(true);
    const raw = await fsp.readFile(path.join(dir, 'index.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual([]);
  });

  it('add() writes WAV, updates the index, and builds preview', async () => {
    const long = 'a'.repeat(300);
    const item = await store.add({
      text: long,
      voice: 'af_heart',
      speed: 1.0,
      wavBuffer: wav(100),
      sampleCount: 24000,
      durationMs: 250,
    });
    expect(item.id).toMatch(/[a-f0-9-]+/i);
    expect(item.wavFilename).toBe(`${item.id}.wav`);
    expect(item.previewText.length).toBeLessThanOrEqual(120);
    expect(item.previewText.endsWith('\u2026')).toBe(true);
    expect(fs.existsSync(path.join(dir, item.wavFilename))).toBe(true);
    const indexRaw = await fsp.readFile(path.join(dir, 'index.json'), 'utf8');
    const index = JSON.parse(indexRaw);
    expect(index).toHaveLength(1);
    expect(index[0].id).toBe(item.id);
  });

  it('loads a legacy index in full and round-trips the model fields', async () => {
    const legacy = ['a', 'b'].map((id) => ({
      id,
      createdAt: '2026-01-01T00:00:00Z',
      text: 'hi',
      voice: 'af_heart',
      speed: 1,
      sampleCount: 24000,
      durationMs: 10,
      wavFilename: `${id}.wav`,
      previewText: 'hi',
    }));
    await fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify(legacy));
    const upgraded = new HistoryStore(dir);
    expect(await upgraded.list()).toEqual(legacy);

    const extra = {
      model: 'kartoffel-nano',
      sampleRate: 22050,
      params: { emotion: 'happy', strength: 0.8 },
    };
    await upgraded.add({
      text: 'Hallo',
      voice: 'm10',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
      ...extra,
    });

    const reloaded = await new HistoryStore(dir).list();
    expect(reloaded).toHaveLength(3);
    expect(reloaded[0]).toMatchObject(extra);
    expect(reloaded.slice(1)).toEqual(legacy);
  });

  it('stores segments, and on load strips malformed ones but keeps the item', async () => {
    const good = [{ start: 0, end: 3, t0: 0, t1: 0.5 }];
    const base = { text: 'Hi.', voice: 'v', speed: 1, wavBuffer: wav(10), sampleCount: 1, durationMs: 1 };
    await store.add({ ...base, id: 'good', segments: good });
    expect(await store.add({ ...base, id: 'none', segments: [] })).not.toHaveProperty('segments');

    const indexPath = path.join(dir, 'index.json');
    const [none, item] = JSON.parse(await fsp.readFile(indexPath, 'utf8'));
    expect(item.segments).toEqual(good);
    const bad = [
      'nope',
      null,
      [null],
      [{ start: 0, end: 3 }],
      [...good, { start: 2, end: 1, t0: 0, t1: 1 }],
      [{ start: 0, end: 4, t0: 0, t1: 1 }],
      [{ start: 0, end: 3, t0: 1, t1: 0 }],
    ];
    await fsp.writeFile(
      indexPath,
      JSON.stringify([item, ...bad.map((segments, i) => ({ ...item, id: `bad${i}`, segments }))])
    );
    const loaded = await new HistoryStore(dir).list();
    expect(loaded).toEqual([
      item,
      ...bad.map((_, i) => ({ ...none, id: `bad${i}`, createdAt: item.createdAt, wavFilename: item.wavFilename })),
    ]);
  });

  it('list() returns entries newest-first', async () => {
    const a = await store.add({
      text: 'one',
      voice: 'v1',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    const b = await store.add({
      text: 'two',
      voice: 'v2',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    const list = await store.list(10, 0);
    expect(list.map((x) => x.id)).toEqual([b.id, a.id]);
  });

  it('trims to maxEntries and deletes evicted WAVs', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const it = await store.add({
        text: `item-${i}`,
        voice: 'v',
        speed: 1,
        wavBuffer: wav(10),
        sampleCount: 1,
        durationMs: 1,
      });
      ids.push(it.id);
    }
    const list = await store.list(10, 0);
    expect(list).toHaveLength(4);
    // Newest four survive (reverse-chron order).
    expect(list.map((x) => x.id)).toEqual([ids[5], ids[4], ids[3], ids[2]]);
    // Oldest two WAVs evicted from disk.
    expect(fs.existsSync(path.join(dir, `${ids[0]}.wav`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `${ids[1]}.wav`))).toBe(false);
    // Kept WAVs still on disk.
    expect(fs.existsSync(path.join(dir, `${ids[5]}.wav`))).toBe(true);
  });

  it('delete() removes WAV and index entry', async () => {
    const a = await store.add({
      text: 'a',
      voice: 'v',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    const ok = await store.delete(a.id);
    expect(ok).toBe(true);
    expect(fs.existsSync(path.join(dir, a.wavFilename))).toBe(false);
    const list = await store.list();
    expect(list).toHaveLength(0);
    // Idempotent: second delete returns false.
    expect(await store.delete(a.id)).toBe(false);
  });

  it('clear() wipes every WAV and resets the index', async () => {
    await store.add({
      text: 'a',
      voice: 'v',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    await store.add({
      text: 'b',
      voice: 'v',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    await store.clear();
    const list = await store.list();
    expect(list).toHaveLength(0);
    // No WAV files remain (only the index).
    const contents = await fsp.readdir(dir);
    expect(contents.filter((f) => f.endsWith('.wav'))).toEqual([]);
  });

  it('get() returns the item and absolute WAV path', async () => {
    const a = await store.add({
      text: 'a',
      voice: 'v',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });
    const hit = await store.get(a.id);
    expect(hit?.item.id).toBe(a.id);
    expect(hit?.wavPath).toBe(path.join(dir, a.wavFilename));
  });

  it('survives a restart and reloads the index', async () => {
    const a = await store.add({
      text: 'persist me',
      voice: 'v',
      speed: 1,
      wavBuffer: wav(10),
      sampleCount: 1,
      durationMs: 1,
    });

    const reopened = new HistoryStore(dir, { maxEntries: 4 });
    await reopened.init();
    const list = await reopened.list();
    expect(list.map((x) => x.id)).toEqual([a.id]);
  });

  it('delete() and clear() can be retried after the index could not be written', async () => {
    const input = { text: 't', voice: 'v', speed: 1, wavBuffer: wav(1), sampleCount: 1, durationMs: 1 };
    const a = await store.add(input);
    const b = await store.add(input);
    // A directory in the place of the temporary file makes the write fail.
    const blocker = path.join(dir, 'index.json.tmp');

    await fsp.mkdir(blocker);
    await expect(store.delete(a.id)).rejects.toThrow();
    await expect(store.clear()).rejects.toThrow();
    expect((await store.list()).map((x) => x.id)).toEqual([b.id, a.id]);
    expect(await store.readWav(a.id)).not.toBeNull();

    await fsp.rmdir(blocker);
    expect(await store.delete(a.id)).toBe(true);
    await store.clear();
    expect(await store.list()).toEqual([]);
  });

  const input = { text: 't', voice: 'v', speed: 1, wavBuffer: wav(1), sampleCount: 1, durationMs: 1 };
  const indexFile = () => path.join(dir, 'index.json');
  const damaged = async () =>
    (await fsp.readdir(dir)).filter((n) => /^index\.damaged-[\dTZ-]+\.json$/.test(n));

  it.each([
    ['is cut off', async () => fsp.truncate(indexFile(), 50)],
    ['is no list', async () => fsp.writeFile(indexFile(), '{"a":1}')],
    ['cannot be read', async () => fsp.chmod(indexFile(), 0)],
  ])('keeps an index that %s under another name', async (_case, spoil) => {
    const item = await store.add(input);
    await spoil();
    const before = (await fsp.stat(indexFile())).size;
    const reopened = new HistoryStore(dir);
    expect(await reopened.list()).toEqual([]);
    const [kept, ...more] = await damaged();
    expect(more).toEqual([]);
    expect((await fsp.stat(path.join(dir, kept))).size).toBe(before);
    expect(fs.existsSync(path.join(dir, item.wavFilename))).toBe(true);
    expect(await new HistoryStore(dir).list()).toEqual([]);
    expect(await damaged()).toHaveLength(1);
  });

  it('writes nothing when a damaged index cannot be kept', async () => {
    await fsp.writeFile(indexFile(), '[{');
    await fsp.chmod(dir, 0o555);
    const reopened = new HistoryStore(dir);
    await expect(reopened.list()).rejects.toThrow();
    await fsp.chmod(dir, 0o755);
    expect(await fsp.readFile(indexFile(), 'utf8')).toBe('[{');
    // The next try works.
    expect(await reopened.list()).toEqual([]);
    expect(await damaged()).toHaveLength(1);
  });

  it('copies an index with unusable entries before it writes the first time', async () => {
    const good = await store.add(input);
    const raw = JSON.stringify([{ ...good, id: 'odd', speed: '1' }, good]);
    await fsp.writeFile(indexFile(), raw);
    const reopened = new HistoryStore(dir);
    expect(await reopened.list()).toEqual([good]);
    expect(await damaged()).toEqual([]);
    await reopened.add(input);
    await reopened.add(input);
    const [copy, ...more] = await damaged();
    expect(more).toEqual([]);
    expect(await fsp.readFile(path.join(dir, copy), 'utf8')).toBe(raw);
  });

  it('loads once for calls that overlap', async () => {
    for (let i = 0; i < 20; i++) {
      const fresh = new HistoryStore(path.join(dir, `fresh${i}`));
      await Promise.all([fresh.init(), fresh.list(), fresh.add(input)]);
      expect(await fresh.list()).toHaveLength(1);
    }
  });

  it('add() changes nothing when the index cannot be written', async () => {
    for (let i = 0; i < 4; i++) await store.add(input);
    const before = [await store.list(), (await fsp.readdir(dir)).sort()];
    await fsp.mkdir(path.join(dir, 'index.json.tmp'));
    await expect(store.add(input)).rejects.toThrow();
    await fsp.rmdir(path.join(dir, 'index.json.tmp'));
    expect([await store.list(), (await fsp.readdir(dir)).sort()]).toEqual(before);
  });

  it('overlapping changes all reach the index', async () => {
    const input = { text: 't', voice: 'v', speed: 1, wavBuffer: wav(1), sampleCount: 1, durationMs: 1 };
    const [a, b, c] = [await store.add(input), await store.add(input), await store.add(input)];
    await Promise.all([store.delete(a.id), store.delete(b.id)]);
    const reopened = new HistoryStore(dir);
    expect((await reopened.list()).map((x) => x.id)).toEqual([c.id]);
  });
});
