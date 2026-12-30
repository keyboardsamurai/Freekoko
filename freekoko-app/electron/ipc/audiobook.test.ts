import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { IPC, type AudiobookJob, type AudiobookProgressEvent } from '../types';
import type { HandlerDeps } from './common';

// Covers the two non-trivial branches of runAudiobookJob: atomic WAV write
// (one numbered file per source) and resume-skip (output made from the same
// text and options not re-synthesized). `fetchTTSStream` is stubbed so no sidecar is needed.

const hoisted = vi.hoisted(() => ({
  fetchTTSStreamMock: vi.fn(),
  fetchHealthMock: vi.fn(),
  runEncodeMock: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));

// audiobook.ts pulls `electron` at module load — stub the surface it touches.
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) =>
      hoisted.handlers.set(channel, fn),
    removeHandler() {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn(), openExternal: vi.fn() },
}));

vi.mock('../export/encodeRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../export/encodeRunner')>()),
  runEncode: hoisted.runEncodeMock,
}));

vi.mock('../sidecar/SidecarClient', () => ({
  fetchTTSStream: hoisted.fetchTTSStreamMock,
  fetchHealth: hoisted.fetchHealthMock,
  fetchTTS: vi.fn(),
  fetchVoices: vi.fn(),
  fetchModels: vi.fn(),
  SidecarHttpError: class extends Error {
    code = 'model_not_loaded';
  },
}));

// Import after mocks are registered.
const { registerAudiobookHandlers, runAudiobookJob } = await import('./audiobook');
const { EncodeError } = await import('../export/encodeRunner');
const { SidecarHttpError } = await import('../sidecar/SidecarClient');

const netError = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

function oneSampleFrame() {
  // 4 bytes = one Float32 LE sample; assembleFloat32WithSilence needs %4==0.
  return new Uint8Array(4);
}

const MANIFEST = '.freekoko-audiobook.json';

let dir: string;
let srcA: string;
let srcB: string;
let outDir: string;

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'audiobook-'));
  srcA = path.join(dir, 'a.txt');
  srcB = path.join(dir, 'b.txt');
  outDir = path.join(dir, 'out');
  await fsp.writeFile(srcA, 'Chapter one.');
  await fsp.writeFile(srcB, 'Chapter two.');
  await fsp.mkdir(outDir);
  hoisted.fetchHealthMock.mockReset();
  hoisted.runEncodeMock.mockReset().mockImplementation(async ({ output }) => {
    await fsp.writeFile(output, 'm4b');
    return { ok: true };
  });
  hoisted.fetchTTSStreamMock.mockReset();
  hoisted.fetchTTSStreamMock.mockImplementation(
    async (_port, _req, onFrame: (f: unknown) => void) => {
      const pcm = oneSampleFrame();
      onFrame({ chunkIndex: 0, totalChunks: 1, sampleRate: 24000, pcm });
      return { sampleRate: 24000, totalChunks: 1, chunks: [pcm] };
    }
  );
});

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

describe('runAudiobookJob', () => {
  it('writes one numbered WAV per source file', async () => {
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1.0 },
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    expect(res).toEqual({ written: 2, skipped: 0, cancelled: false });
    expect(hoisted.fetchTTSStreamMock).toHaveBeenCalledTimes(2);
    const wavA = path.join(outDir, '001_a.wav');
    const wavB = path.join(outDir, '002_b.wav');
    expect(fs.existsSync(wavA)).toBe(true);
    expect(fs.existsSync(wavB)).toBe(true);
    expect(fs.statSync(wavA).size).toBeGreaterThan(44); // header + samples
    // No stray .tmp left behind by the atomic write.
    expect(fs.existsSync(wavA + '.tmp')).toBe(false);
  });

  it('forwards model and params for every chapter', async () => {
    const synthesis = {
      voice: 'm10',
      speed: 1.2,
      model: 'kartoffel-nano',
      params: { emotion: 'sad', strength: 0.5 },
    };
    await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, ...synthesis },
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(hoisted.fetchTTSStreamMock.mock.calls.map((c) => c[1])).toEqual([
      { text: 'Chapter one.', ...synthesis },
      { text: 'Chapter two.', ...synthesis },
    ]);
  });

  describe('resume', () => {
    const job = { voice: 'af_heart', speed: 1, params: { a: 1, b: 2 } };
    const run = async (extra: Partial<Parameters<typeof runAudiobookJob>[0]['job']> = {}) => {
      hoisted.fetchTTSStreamMock.mockClear();
      const { written, skipped } = await runAudiobookJob({
        port: 5002,
        job: { files: [srcA, srcB], outDir, ...job, ...extra },
        signal: new AbortController().signal,
        onProgress: () => {},
      });
      expect(hoisted.fetchTTSStreamMock).toHaveBeenCalledTimes(written);
      return { written, skipped };
    };

    it('skips only what was made from the same text and options', async () => {
      expect(await run()).toEqual({ written: 2, skipped: 0 });
      expect(await run({ params: { b: 2, a: 1 }, model: 'kokoro' })).toEqual({ written: 0, skipped: 2 });

      await fsp.rm(path.join(outDir, '002_b.wav'));
      expect(await run()).toEqual({ written: 1, skipped: 1 });
      await fsp.writeFile(srcA, 'Chapter one, revised.');
      expect(await run()).toEqual({ written: 1, skipped: 1 });

      for (const change of [
        { voice: 'am_adam' },
        { speed: 1.5 },
        { model: 'kartoffel-nano' },
        { params: { a: 2, b: 2 } },
        { pronunciations: [{ from: 'one', to: 'won' }] },
      ]) {
        expect(await run(change)).toEqual({ written: 2, skipped: 0 });
        expect(await run()).toEqual({ written: 2, skipped: 0 });
      }
    });

    it.each([undefined, '{"001_a', 'null', '[]'])(
      'does not trust a WAV when the manifest is %j',
      async (manifest) => {
        const wav = path.join(outDir, '001_a.wav');
        await fsp.writeFile(wav, 'unknown');
        if (manifest !== undefined) await fsp.writeFile(path.join(outDir, MANIFEST), manifest);
        expect(await run()).toEqual({ written: 2, skipped: 0 });
        expect(fs.statSync(wav).size).toBeGreaterThan(44);
        expect(await run()).toEqual({ written: 0, skipped: 2 });
      }
    );

    it('never puts the chapters of one book into another', async () => {
      const book = async (id: string, text: string) => {
        const file = path.join(dir, 'imports', `${id}1234567-89ab-cdef-0123-456789abcdef`, '001_Introduction.txt');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, text);
        return { files: [file], book: { title: `Book ${id}` } };
      };
      const [a, b] = [await book('a', 'Hello from A.'), await book('b', 'Hello from B.')];
      expect(await run(a)).toEqual({ written: 1, skipped: 0 });
      expect(await run(b)).toEqual({ written: 1, skipped: 0 });
      expect(hoisted.fetchTTSStreamMock.mock.calls[0][1].text).toBe('Hello from B.');
      expect(await run(b)).toEqual({ written: 0, skipped: 1 });
      expect(await run(a)).toEqual({ written: 1, skipped: 0 });
    });
  });

  it.each(['ECONNREFUSED', 'UND_ERR_SOCKET'])(
    'stops when the server goes away (%s), leaving the rest waiting',
    async (code) => {
      hoisted.fetchTTSStreamMock.mockRejectedValue(netError(code));
      hoisted.fetchHealthMock.mockRejectedValue(netError('ECONNREFUSED'));
      const events: AudiobookProgressEvent[] = [];
      const res = await runAudiobookJob({
        port: 5002,
        job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1.0 },
        signal: new AbortController().signal,
        onProgress: (e) => events.push(structuredClone(e)),
      });

      const message = expect.stringContaining('server became unavailable');
      expect(hoisted.fetchTTSStreamMock).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({
        written: 0,
        cancelled: false,
        error: { error: 'sidecar_unreachable', message },
      });
      expect(events.at(-1)).toMatchObject({
        status: 'waiting',
        message,
        state: {
          running: false,
          files: [
            { path: srcA, status: 'waiting', message },
            { path: srcB, status: 'waiting' },
          ],
        },
      });
    }
  );

  it('stops when the model is not loaded, leaving every file waiting', async () => {
    hoisted.fetchTTSStreamMock.mockRejectedValue(
      new SidecarHttpError('loading', { code: 'model_not_loaded', status: 503 })
    );
    const events: AudiobookProgressEvent[] = [];
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, model: 'kartoffel-nano', voice: 'm10', speed: 1.0 },
      signal: new AbortController().signal,
      onProgress: (e) => events.push(structuredClone(e)),
    });
    const message = expect.stringContaining("this voice isn't available yet");
    expect(hoisted.fetchTTSStreamMock).toHaveBeenCalledTimes(1);
    expect(res.error).toEqual({ error: 'model_not_loaded', message });
    expect(events.at(-1)!.state).toMatchObject({
      running: false,
      files: [{ status: 'waiting', message }, { status: 'waiting' }],
    });
  });

  it('fails only the chapter when its stream drops but the server is alive', async () => {
    hoisted.fetchTTSStreamMock.mockRejectedValueOnce(netError('UND_ERR_SOCKET'));
    hoisted.fetchHealthMock.mockResolvedValue({ status: 'ok' });
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1.0 },
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(res).toEqual({ written: 1, skipped: 0, cancelled: false });
  });
});

describe('book', () => {
  const run = async (job: Partial<AudiobookJob>, ctrl = new AbortController()) => {
    const events: AudiobookProgressEvent[] = [];
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1, book: { title: 'My Book' }, ...job },
      binary: '/bin/sidecar',
      signal: ctrl.signal,
      onProgress: (e) => events.push(structuredClone(e)),
    });
    return { res, events, last: events.at(-1)!.state };
  };

  it('binds one chapter per file, in order, and reports it before the job ends', async () => {
    const book = { title: '../My: Book', author: 'A. Uthor', cover: '/c.png' };
    const { events, last } = await run({ titles: ['Intro', ' '], book });
    const output = path.join(outDir, '-My- Book.m4b');
    expect(hoisted.runEncodeMock).toHaveBeenCalledWith(
      {
        output,
        format: 'm4b',
        ...book,
        inputs: [
          { path: path.join(outDir, '001_a.wav'), title: 'Intro' },
          { path: path.join(outDir, '002_b.wav'), title: 'b' },
        ],
      },
      { binary: '/bin/sidecar', signal: expect.any(AbortSignal), wait: true }
    );
    expect(hoisted.runEncodeMock).toHaveBeenCalledOnce();
    expect(events.at(-2)!.state).toMatchObject({ running: true, book: { status: 'encoding' } });
    expect(last).toMatchObject({ running: false, book: { status: 'done', path: output } });
  });

  it('keeps the file name within the file system limit', async () => {
    await run({ book: { title: '漢'.repeat(200) } });
    const { output } = hoisted.runEncodeMock.mock.calls[0][0];
    expect(Buffer.byteLength(path.basename(output))).toBe(244);
  });

  it('numbers imported chapters only once', async () => {
    const staged = path.join(dir, 'imports', '01234567-89ab-cdef-0123-456789abcdef', '007_intro.txt');
    await fsp.mkdir(path.dirname(staged), { recursive: true });
    await fsp.writeFile(staged, 'Hello.');
    await run({ files: [staged], book: undefined });
    expect(await fsp.readdir(outDir)).toEqual([MANIFEST, '001_intro.wav']);
  });

  it('is not bound when a file failed, and is when it was already converted', async () => {
    hoisted.fetchTTSStreamMock.mockRejectedValueOnce(new Error('nope'));
    const { last } = await run({});
    expect(hoisted.runEncodeMock).not.toHaveBeenCalled();
    expect(last.book).toBeUndefined();
    const { res } = await run({});
    expect(res).toEqual({ written: 1, skipped: 1, cancelled: false });
    expect(hoisted.runEncodeMock).toHaveBeenCalledOnce();
  });

  it('keeps the WAVs when binding fails', async () => {
    hoisted.runEncodeMock.mockRejectedValue(new Error('no space'));
    const { res, last } = await run({});
    expect(res).toEqual({ written: 2, skipped: 0, cancelled: false });
    expect(last).toMatchObject({ running: false, book: { status: 'error', message: 'no space' } });
    expect(await fsp.readdir(outDir)).toEqual([MANIFEST, '001_a.wav', '002_b.wav']);
  });

  it('says which error the encoder reported', async () => {
    hoisted.runEncodeMock.mockRejectedValue(
      new EncodeError('cover_unreadable', '/c.jpg is not a readable image')
    );
    const { last } = await run({});
    expect(last.book).toMatchObject({ status: 'error', code: 'cover_unreadable' });
  });

  it('takes export:cancel as a cancel of the binding', async () => {
    hoisted.runEncodeMock.mockRejectedValue(new EncodeError('export_canceled'));
    const { res, last } = await run({});
    expect(res).toEqual({ written: 2, skipped: 0, cancelled: true });
    expect(last).toMatchObject({
      running: false,
      wantsBook: true,
      files: [{ status: 'done' }, { status: 'done' }],
    });
    expect(last.book).toBeUndefined();
  });

  it('never replaces an M4B that is not its own', async () => {
    const m4b = (name: string) => path.join(outDir, name);
    await fsp.writeFile(m4b('My Book.m4b'), 'precious');
    expect((await run({})).last.book?.path).toBe(m4b('My Book 2.m4b'));
    expect((await run({})).last.book?.path).toBe(m4b('My Book 2.m4b'));
    expect((await run({ voice: 'am_adam' })).last.book?.path).toBe(m4b('My Book 3.m4b'));
    expect(await fsp.readFile(m4b('My Book.m4b'), 'utf8')).toBe('precious');
  });

  it('stops binding on cancel', async () => {
    const ctrl = new AbortController();
    hoisted.runEncodeMock.mockImplementation(async (_manifest, { signal }) => {
      ctrl.abort();
      expect(signal.aborted).toBe(true);
      throw new Error('canceled');
    });
    const { res, last } = await run({}, ctrl);
    expect(res.cancelled).toBe(true);
    expect(last.running).toBe(false);
    expect(last.book).toBeUndefined();
  });

  it('is checked by audiobook:start and part of audiobook:get-state', async () => {
    registerAudiobookHandlers({
      supervisor: {
        status: () => ({ state: 'running', port: 5002 }),
        resolveBinary: () => '/bin/sidecar',
      },
      settings: { get: () => [{ from: 'a', to: 'b' }] },
    } as unknown as HandlerDeps);
    const start = (extra: object) =>
      hoisted.handlers.get(IPC.AUDIOBOOK_START)!({}, {
        files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1, ...extra,
      });

    for (const bad of [
      { titles: ['only one'] },
      { titles: ['a', 7] },
      { titles: ['a', 'x'.repeat(201)] },
      { book: { title: ' ' } },
      { book: { title: 'x'.repeat(201) } },
      { book: { title: 'T', author: 5 } },
      { book: { title: 'T', cover: srcA } },
      { book: { title: 'T', cover: path.join(dir, 'missing.png') } },
      { book: { title: 'T', cover: path.join(dir, 'nul\0.png') } },
      { book: { title: 'T', cover: path.join(dir, `${'x'.repeat(300)}.png`) } },
    ]) {
      expect(await start(bad)).toMatchObject({ error: 'invalid_request' });
    }
    expect(hoisted.fetchTTSStreamMock).not.toHaveBeenCalled();

    const cover = path.join(dir, 'c.PNG');
    await fsp.writeFile(cover, '');
    expect(await start({ titles: ['1', '2'], book: { title: 'T', cover } })).toMatchObject({
      ok: true,
      written: 2,
    });
    expect(hoisted.fetchTTSStreamMock.mock.calls[0][1].pronunciations).toEqual([{ from: 'a', to: 'b' }]);
    expect(await hoisted.handlers.get(IPC.AUDIOBOOK_GET_STATE)!()).toMatchObject({
      running: false,
      book: { status: 'done', path: path.join(outDir, 'T.m4b') },
    });
  });
});
