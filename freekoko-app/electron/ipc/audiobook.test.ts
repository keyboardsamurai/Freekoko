import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { IPC, type AudiobookJob, type AudiobookProgressEvent, type ServerStatus } from '../types';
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
const { registerAudiobookHandlers, runAudiobookJob, serverBack } = await import('./audiobook');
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
      const start = (replace?: string[]) =>
        runAudiobookJob({
          port: 5002,
          job: { files: [srcA, srcB], outDir, ...job, ...extra, replace },
          signal: new AbortController().signal,
          onProgress: () => {},
        });
      let res = await start();
      if (res.replaces) res = await start(res.replaces);
      const { written, skipped } = res;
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
      // Book A's chapters are still in a folder of their own.
      expect(await run(a)).toEqual({ written: 0, skipped: 1 });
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

  it('estimates the time left from the third part on, without finished chapters', async () => {
    const run = async (files: string[], onProgress: (e: AudiobookProgressEvent) => void) =>
      runAudiobookJob({
        port: 5002,
        job: { files, outDir, voice: 'af_heart', speed: 1 },
        signal: new AbortController().signal,
        onProgress,
      });
    await run([srcA], () => {});
    const srcC = path.join(dir, 'c.txt');
    await fsp.writeFile(srcB, 'b'.repeat(400));
    await fsp.writeFile(srcC, 'c'.repeat(200));

    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    hoisted.fetchTTSStreamMock.mockImplementation(
      async (_port, _req, onFrame: (f: unknown) => void) => {
        for (let chunkIndex = 0; chunkIndex < 4; chunkIndex++) {
          now += 10_000;
          onFrame({ chunkIndex, totalChunks: 4, sampleRate: 24000, pcm: oneSampleFrame() });
        }
        return { sampleRate: 24000, totalChunks: 4, chunks: [oneSampleFrame()] };
      }
    );
    const left: (number | undefined)[] = [];
    const files: unknown[] = [];
    await run([srcA, srcB, srcC], ({ state }) => {
      left.push(state.secondsLeft === undefined ? undefined : Math.round(state.secondsLeft));
      files.push(state.files.map((f) => f.chars));
    });
    clock.mockRestore();
    expect(files[0]).toEqual([12, 400, 200]);
    // 100 characters in 10 s, so 300 are left after the third part.
    const first = left.findIndex((s) => s !== undefined);
    expect(left[first]).toBe(30);
    expect(left[first + 1]).toBe(20);
    expect(left.at(-1)).toBeUndefined();
  });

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

describe('a server that goes away', () => {
  const gone = () => {
    hoisted.fetchHealthMock.mockRejectedValue(netError('ECONNREFUSED'));
    return netError('UND_ERR_SOCKET');
  };
  const start = async (
    back: Parameters<typeof runAudiobookJob>[0]['serverBack'],
    signal = new AbortController().signal
  ) => {
    const events: AudiobookProgressEvent[] = [];
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1 },
      signal,
      serverBack: back,
      onProgress: (e) => events.push(structuredClone(e)),
    });
    return { res, events };
  };

  it('is waited for, and the job goes on with the same chapter', async () => {
    hoisted.fetchTTSStreamMock.mockImplementationOnce(async (_port, _req, onFrame) => {
      onFrame({ chunkIndex: 0, totalChunks: 2, sampleRate: 24000, pcm: oneSampleFrame() });
      throw gone();
    });
    const { res, events } = await start(async (model) => {
      expect(model).toBe('kokoro');
      return 5003;
    });
    expect(res).toEqual({ written: 2, skipped: 0, cancelled: false });
    expect(hoisted.fetchTTSStreamMock.mock.calls.map(([port, { text }]) => [port, text])).toEqual([
      [5002, 'Chapter one.'],
      [5003, 'Chapter one.'],
      [5003, 'Chapter two.'],
    ]);
    const waiting = events.filter((e) => e.state.waitingForServer);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ fileIndex: 0, status: 'running', state: { running: true } });
    expect(waiting[0].state).not.toHaveProperty('chunkIndex');
    expect(events.at(-1)!.state).not.toHaveProperty('waitingForServer');
  });

  it('fails a chapter that brings it down three times, and makes the others', async () => {
    hoisted.fetchTTSStreamMock.mockImplementation(async (_port, { text }: { text: string }) => {
      if (text === 'Chapter one.') throw gone();
      return { sampleRate: 24000, totalChunks: 1, chunks: [oneSampleFrame()] };
    });
    const back = vi.fn(async () => 5002);
    const { res, events } = await start(back);
    expect(res).toEqual({ written: 1, skipped: 0, cancelled: false });
    expect(back).toHaveBeenCalledTimes(2);
    expect(events.at(-1)!.state.files).toMatchObject([
      { status: 'failed', code: 'chapter_stops_server' },
      { status: 'done' },
    ]);
  });

  it('ends the job when it does not come back', async () => {
    hoisted.fetchTTSStreamMock.mockImplementation(async () => {
      throw gone();
    });
    const { res, events } = await start(async () => null);
    expect(res.error?.error).toBe('sidecar_unreachable');
    expect(events.at(-1)!.state).toMatchObject({
      running: false,
      files: [{ status: 'waiting', message: res.error!.message }, { status: 'waiting' }],
    });
    expect(events.at(-1)!.state).not.toHaveProperty('waitingForServer');
  });

  it('does not hold up Stop', async () => {
    hoisted.fetchTTSStreamMock.mockImplementation(async () => {
      throw gone();
    });
    const ctrl = new AbortController();
    const { res, events } = await start(() => {
      setTimeout(() => ctrl.abort(), 5);
      return new Promise(() => undefined);
    }, ctrl.signal);
    expect(res).toEqual({ written: 0, skipped: 0, cancelled: true });
    expect(events.at(-1)!.state).toMatchObject({ running: false, files: [{ status: 'waiting' }, {}] });
  });
});

describe('serverBack', () => {
  let status: Partial<ServerStatus>;
  const { signal } = new AbortController();
  const wait = (model = 'kokoro') => serverBack({ status: () => status as ServerStatus }, model, signal);
  const health = (loaded: boolean) => ({ models: [{ id: 'kokoro', loaded: true }, { id: 'german', loaded }] });

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([
    [{ state: 'crashed', gaveUp: true }],
    [{ state: 'idle' }],
    [{ state: 'error' }],
    [{ state: 'port_in_use' }],
  ] as const)('is over when the server is %j', async (now) => {
    status = now;
    expect(await wait()).toBeNull();
  });

  it('waits through crash and start for a server that answers, on its port', async () => {
    // Not noticed yet by the supervisor.
    status = { state: 'running', port: 1 };
    hoisted.fetchHealthMock.mockRejectedValue(netError('ECONNREFUSED'));
    const done = vi.fn();
    void wait().then(done);
    for (const state of ['crashed', 'starting', 'stopping', 'starting'] as const) {
      await vi.advanceTimersByTimeAsync(1000);
      status = { state, port: 1 };
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).not.toHaveBeenCalled();
    status = { state: 'running', port: 2 };
    hoisted.fetchHealthMock.mockResolvedValue(health(false));
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toHaveBeenCalledWith(2);
  });

  it('waits for the model too, but not for ever', async () => {
    status = { state: 'running', port: 2 };
    hoisted.fetchHealthMock.mockResolvedValue(health(false));
    const [soon, never] = [vi.fn(), vi.fn()];
    void wait('german').then(soon);
    await vi.advanceTimersByTimeAsync(3000);
    expect(soon).not.toHaveBeenCalled();
    hoisted.fetchHealthMock.mockResolvedValue(health(true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(soon).toHaveBeenCalledWith(2);
    hoisted.fetchHealthMock.mockResolvedValue(health(false));
    void wait('german').then(never);
    await vi.advanceTimersByTimeAsync(62_000);
    expect(never).toHaveBeenCalledWith(2);
  });
});

describe('output names', () => {
  const run = async (job: Partial<AudiobookJob> = {}) => {
    hoisted.fetchTTSStreamMock.mockClear();
    return runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1, ...job },
      signal: new AbortController().signal,
      onProgress: () => {},
    });
  };
  /** Each WAV gets as many samples as its text has characters. */
  const speakLength = () =>
    hoisted.fetchTTSStreamMock.mockImplementation(async (_port, { text }: { text: string }) => ({
      sampleRate: 24000,
      totalChunks: 1,
      chunks: [new Uint8Array(4 * text.length)],
    }));
  const list = async (sub = '') =>
    (await fsp.readdir(path.join(outDir, sub))).filter((n) => n !== MANIFEST).sort();
  const size = (name: string) => fs.statSync(path.join(outDir, name)).size;
  const manifest = async () =>
    Object.keys(JSON.parse(await fsp.readFile(path.join(outDir, MANIFEST), 'utf8'))).sort();

  beforeEach(async () => {
    await fsp.writeFile(srcB, 'Chapter two is longer.');
    speakLength();
  });

  it('come from the titles, and follow a renamed chapter', async () => {
    await run({ titles: ['The Harbour', 'b'] });
    expect(await list()).toEqual(['001_The Harbour.wav', '002_b.wav']);
    const renamed = { titles: ['the harbour', 'What: Next/Then'] };
    expect(await run(renamed)).toEqual({ written: 0, skipped: 2, cancelled: false });
    expect(await list()).toEqual(['001_the harbour.wav', '002_What- Next-Then.wav']);
    expect(await manifest()).toEqual(await list());
  });

  it('follow chapters that trade places, without speaking or asking', async () => {
    await run({ titles: ['Same', 'Same'] });
    const [one, two] = [size('001_Same.wav'), size('002_Same.wav')];
    expect(one).not.toBe(two);
    const swapped = { files: [srcB, srcA], titles: ['Same', 'Same'] };
    expect(await run(swapped)).toEqual({ written: 0, skipped: 2, cancelled: false });
    expect([size('001_Same.wav'), size('002_Same.wav')]).toEqual([two, one]);
    expect(await list()).toEqual(['001_Same.wav', '002_Same.wav']);
    // Without the first chapter, the second moves up.
    expect(await run({ files: [srcA], titles: ['Same'] })).toMatchObject({
      replaces: ['001_Same.wav'],
    });
  });

  it('are never taken by another book without being asked', async () => {
    await run({ titles: ['Chapter 1', 'Chapter 2'] });
    await fsp.writeFile(path.join(outDir, '003_Mine.wav'), 'precious');
    const before = await fsp.readFile(path.join(outDir, '001_Chapter 1.wav'));
    const other = path.join(dir, 'c.txt');
    const same = path.join(dir, 'd.txt');
    const third = path.join(dir, 'e.txt');
    await fsp.writeFile(other, 'Another book.');
    await fsp.writeFile(same, 'Chapter two is longer.');
    await fsp.writeFile(third, 'Its end.');
    const book = { files: [other, same, third], titles: ['Chapter 1', 'Preface', 'Mine'] };
    const replaces = ['001_Chapter 1.wav', '003_Mine.wav'];
    expect(await run(book)).toEqual({ written: 0, skipped: 0, cancelled: false, replaces });
    expect(hoisted.fetchTTSStreamMock).not.toHaveBeenCalled();
    // The user's word counts for the files that were named, and no others.
    expect(await run({ ...book, replace: ['001_Chapter 1.wav'] })).toMatchObject({ replaces });
    expect(await fsp.readFile(path.join(outDir, '001_Chapter 1.wav'))).toEqual(before);
    expect(await list()).toEqual(['001_Chapter 1.wav', '002_Chapter 2.wav', '003_Mine.wav']);

    expect(await run({ ...book, replace: replaces })).toEqual({ written: 2, skipped: 1, cancelled: false });
    // The same text in another book's file is copied, not taken away.
    expect(await list()).toEqual([
      '001_Chapter 1.wav',
      '002_Chapter 2.wav',
      '002_Preface.wav',
      '003_Mine.wav',
    ]);
  });

  it('move with the title of an M4B, and leave separate files alone', async () => {
    await run();
    const book = { title: 'Old' };
    expect(await run({ book })).toMatchObject({ written: 0, skipped: 2 });
    expect(await list()).toEqual(['001_a.wav', '002_b.wav', 'Old chapters', 'Old.m4b']);
    expect(await run({ book: { title: 'New' } })).toMatchObject({ written: 0, skipped: 2 });
    expect(await list('New chapters')).toEqual(['001_a.wav', '002_b.wav']);
    expect(await list()).toEqual(['001_a.wav', '002_b.wav', 'New chapters', 'New.m4b', 'Old.m4b']);
  });

  it('are found again after a crash in the middle of renaming', async () => {
    await run();
    const file = path.join(outDir, MANIFEST);
    const stored = JSON.parse(await fsp.readFile(file, 'utf8'));
    await fsp.rename(path.join(outDir, '001_a.wav'), path.join(outDir, '.x.tmp'));
    await fsp.writeFile(file, JSON.stringify({ ...stored, '.x.tmp': stored['001_a.wav'] }));
    expect(await run()).toMatchObject({ written: 0, skipped: 2 });
    expect(await list()).toEqual(['001_a.wav', '002_b.wav']);
  });

  /** Does something while the text is being spoken. */
  const during = (text: string, action: () => Promise<unknown>) => {
    const speak = hoisted.fetchTTSStreamMock.getMockImplementation()!;
    hoisted.fetchTTSStreamMock.mockImplementation(async (port, req: { text: string }, ...rest) => {
      if (req.text === text) await action();
      return speak(port, req, ...rest);
    });
  };
  const runTracked = async (job: Partial<AudiobookJob> = {}) => {
    let last!: AudiobookProgressEvent;
    const res = await runAudiobookJob({
      port: 5002,
      job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1, ...job },
      signal: new AbortController().signal,
      onProgress: (e) => (last = structuredClone(e)),
    });
    return { res, files: last.state.files };
  };

  it('are not replaced without a question when a text changes during the job', async () => {
    await run();
    const finished = await fsp.readFile(path.join(outDir, '002_b.wav'));
    await fsp.writeFile(srcA, 'Chapter one, revised.');
    during('Chapter one, revised.', () => fsp.writeFile(srcB, 'Changed while running.'));
    const { res, files } = await runTracked({ replace: ['001_a.wav'] });
    expect(res).toMatchObject({ written: 1 });
    expect(files).toMatchObject([{ status: 'done' }, { status: 'failed', code: 'chapter_changed' }]);
    expect(await fsp.readFile(path.join(outDir, '002_b.wav'))).toEqual(finished);
  });

  it.each(['Chapter one.', 'Chapter two is longer.'])(
    'are not taken from a file that appears while %j is spoken',
    async (text) => {
      const mine = path.join(outDir, '002_b.wav');
      during(text, () => fsp.writeFile(mine, 'mine'));
      const { files } = await runTracked();
      expect(files).toMatchObject([{ status: 'done' }, { status: 'failed', code: 'chapter_in_the_way' }]);
      expect(await fsp.readFile(mine, 'utf8')).toBe('mine');
      expect(await list()).toEqual(['001_a.wav', '002_b.wav']);
    }
  );

  it('leave another list its files when both share a text and the folder', async () => {
    await run({ titles: ['One', 'Two'] });
    const srcC = path.join(dir, 'c.txt');
    await fsp.writeFile(srcC, 'Something else.');
    expect(await run({ files: [srcC, srcA], titles: ['New', 'One'] })).toMatchObject({ written: 1, skipped: 1 });
    expect(await list()).toEqual(['001_New.wav', '001_One.wav', '002_One.wav', '002_Two.wav']);
    expect(await run({ titles: ['One', 'Two'] })).toMatchObject({ written: 0, skipped: 2 });
  });

  it('fail over a folder of the same name, and leave nothing behind', async () => {
    await run({ files: [srcA], titles: ['Old'] });
    await fsp.mkdir(path.join(outDir, '001_New.wav'));
    const { res, files } = await runTracked({ files: [srcA], titles: ['New'], replace: ['001_New.wav'] });
    expect(res).toEqual({ written: 0, skipped: 0, cancelled: false });
    expect(files).toMatchObject([{ status: 'failed', code: 'chapter_in_the_way' }]);
    expect(await list()).toEqual(['001_New.wav', '001_Old.wav']);
    expect(await manifest()).toEqual(['001_Old.wav']);
  });

  it('ignores a manifest that points out of the folder', async () => {
    await run();
    const file = path.join(outDir, MANIFEST);
    const stored = JSON.parse(await fsp.readFile(file, 'utf8'));
    const outside = path.join(dir, 'secret.wav');
    await fsp.rename(path.join(outDir, '001_a.wav'), outside);
    await fsp.writeFile(file, JSON.stringify({ '../secret.wav': stored['001_a.wav'], 7: null }));
    expect(await run({ files: [srcA] })).toMatchObject({ written: 1 });
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('need a folder that is there', async () => {
    expect(await run({ outDir: path.join(dir, 'gone') })).toMatchObject({
      written: 0,
      error: { error: 'folder_unavailable' },
    });
    expect(fs.existsSync(path.join(dir, 'gone'))).toBe(false);
  });
});

describe('book', () => {
  const run = async (job: Partial<AudiobookJob>, ctrl = new AbortController()) => {
    const events: AudiobookProgressEvent[] = [];
    const start = (replace?: string[]) =>
      runAudiobookJob({
        port: 5002,
        job: { files: [srcA, srcB], outDir, voice: 'af_heart', speed: 1, book: { title: 'My Book' }, ...job, replace },
        binary: '/bin/sidecar',
        signal: ctrl.signal,
        onProgress: (e) => events.push(structuredClone(e)),
      });
    let res = await start();
    if (res.replaces) res = await start(res.replaces);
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
          { path: path.join(outDir, '-My- Book chapters', '001_Intro.wav'), title: 'Intro' },
          { path: path.join(outDir, '-My- Book chapters', '002_b.wav'), title: 'b' },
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
    expect(await fsp.readdir(outDir)).toEqual([MANIFEST, 'My Book chapters']);
    expect(await fsp.readdir(path.join(outDir, 'My Book chapters'))).toEqual(['001_a.wav', '002_b.wav']);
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
