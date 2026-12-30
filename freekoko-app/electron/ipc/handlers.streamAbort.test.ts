import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// -----------------------------------------------------------------------------
// Mock the bits of `electron` the handler module imports. We only need
// ipcMain (registry of handle callbacks) + minimal app/dialog/shell/BrowserWindow
// stubs because the streaming handler reaches for them at module load.
//
// The mocks live in `vi.hoisted` because `vi.mock` factories run at
// module-load time (before `import` statements), and we need to share the
// fake registry between the test body and the mock factory.
// -----------------------------------------------------------------------------

const hoisted = vi.hoisted(() => {
  interface FakeIpcMain {
    handlers: Map<string, (evt: unknown, ...args: unknown[]) => unknown>;
    handle: (channel: string, cb: (evt: unknown, ...args: unknown[]) => unknown) => void;
    removeHandler: (channel: string) => void;
    invoke: (channel: string, evt: unknown, ...args: unknown[]) => Promise<unknown>;
  }
  const fakeIpcMain: FakeIpcMain = {
    handlers: new Map(),
    handle(channel, cb) {
      this.handlers.set(channel, cb);
    },
    removeHandler(channel) {
      this.handlers.delete(channel);
    },
    async invoke(channel, evt, ...args) {
      const cb = this.handlers.get(channel);
      if (!cb) throw new Error(`no handler for ${channel}`);
      return cb(evt, ...args);
    },
  };
  return {
    fakeIpcMain,
    fetchTTSStreamMock: vi.fn(),
    fetchTTSMock: vi.fn(),
    fetchTTSPlanMock: vi.fn(),
    fetchHealthMock: vi.fn(),
    showSaveDialogMock: vi.fn(),
    fetchModelsMock: vi.fn(),
    fetchVoicesMock: vi.fn(),
    showMessageBoxMock: vi.fn(),
    openPathMock: vi.fn(),
    openExternalMock: vi.fn(),
    broadcastMock: vi.fn(),
  };
});

vi.mock('electron', () => {
  return {
    ipcMain: hoisted.fakeIpcMain,
    BrowserWindow: {
      getAllWindows: () => [
        { webContents: { isDestroyed: () => false, send: hoisted.broadcastMock } },
      ],
      fromWebContents: (sender: unknown) => ({
        windowOf: sender,
        isVisible: () => true,
        isMinimized: () => false,
      }),
    },
    app: {
      // The handlers module pulls userData synchronously; we don't use it
      // because tests inject their own HistoryStore.
      getPath: () => os.tmpdir(),
      getVersion: () => '0.1.0-test',
    },
    dialog: {
      showSaveDialog: hoisted.showSaveDialogMock,
      showOpenDialog: vi.fn(),
      showMessageBox: hoisted.showMessageBoxMock,
    },
    shell: {
      openExternal: hoisted.openExternalMock,
      openPath: hoisted.openPathMock,
    },
  };
});

// `electron-log` complains about missing app paths in test env; stub.
vi.mock('electron-log', () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

// fetchTTSStream is what the handler calls into. Mock at module boundary.
vi.mock('../sidecar/SidecarClient', async () => {
  const actual: typeof import('../sidecar/SidecarClient') =
    await vi.importActual('../sidecar/SidecarClient');
  return {
    ...actual,
    fetchTTSStream: (
      ...args: Parameters<typeof actual.fetchTTSStream>
    ) => hoisted.fetchTTSStreamMock(...args),
    fetchTTS: hoisted.fetchTTSMock,
    fetchTTSPlan: hoisted.fetchTTSPlanMock,
    fetchHealth: hoisted.fetchHealthMock,
    fetchModels: hoisted.fetchModelsMock,
    fetchVoices: hoisted.fetchVoicesMock,
  };
});

const {
  fakeIpcMain,
  fetchTTSStreamMock,
  fetchTTSMock,
  fetchTTSPlanMock,
  fetchHealthMock,
  showSaveDialogMock,
  fetchModelsMock,
  fetchVoicesMock,
  showMessageBoxMock,
  openPathMock,
  openExternalMock,
  broadcastMock,
} = hoisted;

// ----- Now we can import the module under test. -----------------------------

import { finishStreams, registerIpcHandlers, unregisterIpcHandlers } from './handlers';
import { workEndedBy } from '../runningWork';
import { HistoryStore } from '../history/HistoryStore';
import { SidecarHttpError } from '../sidecar/SidecarClient';
import { IPC } from '../types';
import type {
  AudiobookProgressEvent,
  AudiobookState,
  TtsChunkEvent,
  TtsDoneEvent,
  TtsErrorEvent,
  TtsGenerateResult,
  TtsRequest,
} from '../types';

// -----------------------------------------------------------------------------
// Test scaffolding — make a temp HistoryStore + fake supervisor/settings/sender.
// -----------------------------------------------------------------------------

interface SentEvent {
  channel: string;
  payload: unknown;
}

function makeTempDir(): string {
  return path.join(os.tmpdir(), `freekoko-handlers-${crypto.randomUUID()}`);
}

let serverState = 'running';

function makeFakeSupervisor() {
  return {
    status: () => ({
      state: serverState,
      gaveUp: serverState === 'crashed',
      port: 5099,
      pid: 12345,
    }),
    start: vi.fn(),
    stop: vi.fn(),
    restart: vi.fn(),
  };
}

function makeFakeSettings() {
  const store: Record<string, unknown> = {
    defaultVoice: 'kartoffel-nano:m10',
    defaultSpeed: 1.0,
    outputDir: '/tmp/out',
  };
  return {
    get: (k: string) => store[k],
    setMany: (patch: Record<string, unknown>) => {
      Object.assign(store, patch);
      return store;
    },
    getAll: () => ({ ...store }),
  };
}

function makeFakeLogCapture() {
  return {
    recent: vi.fn(() => []),
    clear: vi.fn(),
  };
}

function makeFakeSender(captured: SentEvent[]) {
  return {
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      captured.push({ channel, payload });
    },
  };
}

// -----------------------------------------------------------------------------
// The actual test.
// -----------------------------------------------------------------------------

describe('TTS IPC handlers', () => {
  let dir: string;
  let history: HistoryStore;
  let captured: SentEvent[];
  let settings: ReturnType<typeof makeFakeSettings>;

  beforeEach(async () => {
    dir = makeTempDir();
    history = new HistoryStore(dir);
    await history.init();
    captured = [];
    serverState = 'running';
    settings = makeFakeSettings();
    fakeIpcMain.handlers.clear();
    fetchTTSStreamMock.mockReset();
    fetchTTSMock.mockReset();
    fetchTTSPlanMock.mockReset().mockRejectedValue(new Error('no plan'));
    fetchVoicesMock.mockReset();
    broadcastMock.mockReset();

    registerIpcHandlers({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supervisor: makeFakeSupervisor() as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      settings: settings as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      logCapture: makeFakeLogCapture() as any,
      showMainWindow: vi.fn(),
      history,
      getMainWindow: vi.fn(),
    });
  });

  afterEach(async () => {
    unregisterIpcHandlers();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('aborts before the preamble parses, emits TtsErrorEvent, persists nothing', async () => {
    // Resolved when our test fixture has captured the requestId from the
    // initial RPC return value, so the abort signal can fire mid-fetch.
    let abortObservedSignal: AbortSignal | null = null;
    const fetchEntered = new Promise<void>((resolve) => {
      // The fake fetchTTSStream resolves only after the abort has fired,
      // and rejects with an AbortError to mirror what real undici-fetch
      // does on an already-aborted signal.
      fetchTTSStreamMock.mockImplementation(async (
        _port: number,
        _req: TtsRequest,
        _onFrame: (frame: unknown) => void,
        signal: AbortSignal
      ) => {
        abortObservedSignal = signal;
        resolve();
        await new Promise<void>((r) => {
          if (signal.aborted) return r();
          signal.addEventListener('abort', () => r(), { once: true });
        });
        // Mirror real undici behaviour: throw an AbortError when the signal
        // fires. The handler catches this and routes through the
        // `controller.signal.aborted` branch, NOT the firstError branch.
        const e = new Error('The operation was aborted.');
        e.name = 'AbortError';
        throw e;
      });
    });

    const fakeSender = makeFakeSender(captured);

    // Kick off the stream RPC. Returns immediately with `{ requestId }`.
    const startPromise = fakeIpcMain.invoke(
      IPC.TTS_GENERATE_STREAM,
      { sender: fakeSender },
      { text: 'hello world', voice: 'af_heart', speed: 1.0 }
    );
    const startRes = (await startPromise) as { requestId: string };
    expect(typeof startRes.requestId).toBe('string');
    expect(startRes.requestId.length).toBeGreaterThan(0);

    // Wait until the underlying fetchTTSStream is in-flight so we know the
    // AbortController is wired up.
    await fetchEntered;
    expect(abortObservedSignal).not.toBeNull();
    expect(abortObservedSignal!.aborted).toBe(false);

    // Abort. This goes through TTS_ABORT (so we exercise the same path the
    // renderer uses, not just .abort() on the controller).
    const abortAck = await fakeIpcMain.invoke(
      IPC.TTS_ABORT,
      { sender: fakeSender },
      { requestId: startRes.requestId }
    );
    expect(abortAck).toMatchObject({ ok: true });
    // The abort should immediately propagate to the in-flight fetch's signal.
    expect(abortObservedSignal!.aborted).toBe(true);

    // Wait for the background finalize promise to flush. The handler needs
    // microtasks + promise-then chains to: catch AbortError → route to
    // 'aborted' → emit TtsErrorEvent. We poll up to ~100ms for the event.
    for (let attempt = 0; attempt < 50 && captured.length === 0; attempt++) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // ASSERT 1 — TtsErrorEvent emitted, code 'aborted'.
    expect(captured.length).toBeGreaterThan(0);
    const errorEvts = captured.filter((c) => c.channel === IPC.ON_TTS_ERROR);
    expect(errorEvts).toHaveLength(1);
    const errPayload = errorEvts[0].payload as TtsErrorEvent;
    expect(errPayload.requestId).toBe(startRes.requestId);
    expect(errPayload.code).toBe('aborted');

    // ASSERT 2 — no chunks emitted (we aborted before any preamble parsing).
    const chunkEvts = captured.filter((c) => c.channel === IPC.ON_TTS_CHUNK);
    expect(chunkEvts).toHaveLength(0);

    // ASSERT 3 — no `tts:done` (no partial WAV was created).
    const doneEvts = captured.filter((c) => c.channel === IPC.ON_TTS_DONE);
    expect(doneEvts).toHaveLength(0);

    // ASSERT 4 — no orphan WAV file written. The history store's directory
    // should contain at most the index.json the init created — never any
    // .wav file.
    const entries = await fsp.readdir(dir);
    const wavs = entries.filter((e) => e.endsWith('.wav'));
    expect(wavs).toEqual([]);

    // Belt-and-braces: every file present is the index, and the index is
    // empty.
    expect(entries.filter((e) => e !== 'index.json' && e !== 'index.json.tmp')).toEqual([]);
    const idxRaw = fs.readFileSync(path.join(dir, 'index.json'), 'utf8');
    expect(JSON.parse(idxRaw)).toEqual([]);

    // ASSERT 5 — the in-memory HistoryStore agrees: zero items.
    expect(await history.list(50, 0)).toEqual([]);
  });
  const params = { emotion: 'happy', strength: 0.8 };

  it('forwards model and params, and records them with the sample rate on a partial', async () => {
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void, signal: AbortSignal) => {
        const frame = { totalChunks: 3, sampleRate: 48000, pcm: new Uint8Array(4) };
        onFrame({ ...frame, chunkIndex: 0 });
        onFrame({ ...frame, chunkIndex: 1 });
        await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }
    );
    const evt = { sender: makeFakeSender(captured) };
    const { requestId } = (await fakeIpcMain.invoke(IPC.TTS_GENERATE_STREAM, evt, {
      text: 'Hallo',
      voice: 'f29',
      speed: 1,
      model: 'kartoffel-nano',
      params,
    })) as { requestId: string };
    await vi.waitFor(() => expect(fetchTTSStreamMock).toHaveBeenCalled());
    expect(fetchTTSStreamMock.mock.calls[0][1]).toEqual({
      text: 'Hallo',
      voice: 'f29',
      speed: 1,
      model: 'kartoffel-nano',
      params,
    });

    await fakeIpcMain.invoke(IPC.TTS_ABORT, evt, { requestId });
    const done = await vi.waitFor(() => {
      const hit = captured.find((c) => c.channel === IPC.ON_TTS_DONE);
      expect(hit).toBeDefined();
      return hit!.payload as TtsDoneEvent;
    });
    expect(done.item).toMatchObject({
      model: 'kartoffel-nano',
      sampleRate: 48000,
      params,
      partial: true,
      sampleCount: 2 + 7200,
    });
  });

  // --- Sentence timings ----------------------------------------------------

  const text = 'One. Two. [pause 1s] Three.';
  const plan = {
    chunks: [
      { index: 0, start: 0, end: 9 },
      { index: 1, start: 10, end: 20, pauseMs: 1000 },
      { index: 2, start: 21, end: 27 },
    ],
  };
  // 9 samples of speech, a 6-sample pause and 6 more; the rate makes a gap 15.
  const rate = 100;
  const frames = [9, 6, 6].map((n, chunkIndex) => ({
    chunkIndex,
    totalChunks: 3,
    sampleRate: rate,
    pcm: new Uint8Array(4 * n),
  }));
  const segments = [
    { start: 0, end: 4, t0: 0, t1: 0.05 },
    { start: 5, end: 9, t0: 0.05, t1: 0.09 },
    { start: 21, end: 27, t0: 0.45, t1: 0.51 },
  ];

  const sendFrames = (list: unknown[]) =>
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void) => list.forEach(onFrame)
    );
  const closeTo = (list: typeof segments) =>
    list.map((s) => ({ ...s, t0: expect.closeTo(s.t0, 9), t1: expect.closeTo(s.t1, 9) }));
  const chunkEvents = () =>
    captured.filter((c) => c.channel === IPC.ON_TTS_CHUNK).map((c) => c.payload as TtsChunkEvent);
  const startStream = async () =>
    (await fakeIpcMain.invoke(
      IPC.TTS_GENERATE_STREAM,
      { sender: makeFakeSender(captured) },
      { text }
    )) as { requestId: string };
  const doneEvent = () =>
    vi.waitFor(() => {
      const hit = captured.find((c) => c.channel === IPC.ON_TTS_DONE);
      expect(hit).toBeDefined();
      return hit!.payload as TtsDoneEvent;
    });

  it('sends each chunk its sentences and saves them all', async () => {
    fetchTTSPlanMock.mockResolvedValue(plan);
    sendFrames(frames);
    await startStream();
    const { item } = await doneEvent();
    expect(fetchTTSPlanMock.mock.calls[0][1]).toEqual(fetchTTSStreamMock.mock.calls[0][1]);
    expect(chunkEvents().map((e) => e.segments)).toEqual([
      closeTo(segments.slice(0, 2)),
      [],
      closeTo(segments.slice(2)),
    ]);
    expect(item.segments).toEqual(closeTo(segments));
    expect(item.sampleCount).toBe(51);
    expect((await history.list())[0].segments).toEqual(item.segments);
  });

  it.each([
    ['is unavailable', () => fetchTTSPlanMock.mockRejectedValue(new Error('404'))],
    [
      'disagrees with the stream',
      () => fetchTTSPlanMock.mockResolvedValue({ chunks: plan.chunks.slice(0, 2) }),
    ],
  ])('saves without segments when the plan %s', async (_case, arrange) => {
    arrange();
    sendFrames(frames);
    await startStream();
    const { item } = await doneEvent();
    expect(item).not.toHaveProperty('segments');
    expect(item.sampleCount).toBe(51);
    expect(chunkEvents()).toHaveLength(3);
    for (const e of chunkEvents()) expect(e).not.toHaveProperty('segments');
  });

  it('keeps only the segments before a missing chunk', async () => {
    fetchTTSPlanMock.mockResolvedValue(plan);
    sendFrames([frames[0], frames[2]]);
    await startStream();
    expect((await doneEvent()).item.segments).toEqual(closeTo(segments.slice(0, 2)));
  });

  it('keeps the received prefix of an aborted stream', async () => {
    fetchTTSPlanMock.mockResolvedValue(plan);
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void, signal: AbortSignal) => {
        onFrame(frames[0]);
        await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }
    );
    const { requestId } = await startStream();
    await vi.waitFor(() => expect(chunkEvents()).toHaveLength(1));
    await fakeIpcMain.invoke(IPC.TTS_ABORT, {}, { requestId });
    const { item } = await doneEvent();
    expect(item).toMatchObject({ partial: true, segments: closeTo(segments.slice(0, 2)) });
  });

  /** One frame arrives, then the stream fails. */
  const breakStream = (whenBroken: () => void = () => undefined) =>
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void) => {
        onFrame(frames[0]);
        whenBroken();
        throw new Error('synthesis broke');
      }
    );

  it.each([
    ['the server runs', 'running', { code: 'tts_failed', message: 'synthesis broke' }],
    ['the server crashed', 'crashed', { code: 'tts_failed', message: 'synthesis broke' }],
    [
      'the user stops the server',
      'stopping',
      { code: 'server_stopped', message: 'The speech server was stopped.' },
    ],
  ])('saves what arrived and reports the failure with it when %s', async (_case, state, error) => {
    fetchTTSPlanMock.mockResolvedValue(plan);
    breakStream(() => {
      serverState = state;
    });
    const { requestId } = await startStream();
    const done = await doneEvent();
    expect(done).toMatchObject({ requestId, partial: true, error });
    expect(done.item).toMatchObject({ partial: true, segments: closeTo(segments.slice(0, 2)) });
    expect(await history.list()).toEqual([done.item]);
    // An error event would make the player unload the clip.
    expect(captured.filter((c) => c.channel === IPC.ON_TTS_ERROR)).toEqual([]);
  });

  it('a Studio block that breaks is not saved', async () => {
    breakStream();
    expect(await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text })).toEqual({
      error: 'tts_failed',
      message: 'synthesis broke',
    });
    expect(await history.list()).toEqual([]);
  });

  it('finishStreams ends open streams and waits for their recordings, stopped ones too', async () => {
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void, signal: AbortSignal) => {
        onFrame(frames[0]);
        await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        throw signal.reason;
      }
    );
    const { requestId } = await startStream();
    await startStream();
    await vi.waitFor(() => expect(chunkEvents()).toHaveLength(2));
    expect(workEndedBy('stop')).toEqual(['generation']);
    void fakeIpcMain.invoke(IPC.TTS_ABORT, {}, { requestId });
    await finishStreams();
    expect(await history.list()).toMatchObject([{ partial: true }, { partial: true }]);
    expect(captured.some((c) => c.channel === IPC.ON_TTS_DONE && 'error' in (c.payload as object))).toBe(false);
    expect(workEndedBy('quit')).toEqual([]);
  });

  it.each([
    ['synthesis_failed', 'is alive', () => Promise.resolve({ status: 'ok' })],
    ['tts_failed', 'is gone', () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))],
  ])('reports a dropped stream as %s when the server %s', async (code, _when, health) => {
    fetchHealthMock.mockImplementation(health);
    fetchTTSStreamMock.mockRejectedValue(
      new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } })
    );
    const message = code === 'tts_failed' ? 'terminated' : 'Speech generation failed for this text.';
    expect(await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text })).toEqual({ error: code, message });
    const { requestId } = await startStream();
    await vi.waitFor(() =>
      expect(captured.at(-1)).toEqual({ channel: IPC.ON_TTS_ERROR, payload: { requestId, code, message } })
    );
  });

  it('tts:generate streams with the defaultVoice ref and stores segments', async () => {
    fetchTTSPlanMock.mockResolvedValue(plan);
    sendFrames(frames);
    const res = (await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text, params })) as TtsGenerateResult;
    expect(fetchTTSStreamMock.mock.calls[0][1]).toStrictEqual({
      text,
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1,
      params,
    });
    expect(res).toMatchObject({
      ok: true,
      item: {
        model: 'kartoffel-nano',
        voice: 'm10',
        sampleRate: rate,
        sampleCount: 51,
        params,
        segments: closeTo(segments),
      },
    });
    expect(res.item).not.toHaveProperty('partial');
    expect((await fsp.stat(res.wavPath)).size).toBe(44 + 2 * 51);
  });

  it('tts:generate refuses more than 8000 characters', async () => {
    expect(
      await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text: 'a'.repeat(8001) })
    ).toMatchObject({ error: 'text_too_long' });
    expect(fetchTTSStreamMock).not.toHaveBeenCalled();
  });

  it.each([
    ['pronunciations', 'pronunciations_too_long'],
    ['text', 'pauses_too_long'],
    ['emotion', 'invalid_param'],
  ])('tells what a refused %s is about', async (param, error) => {
    fetchTTSStreamMock.mockRejectedValue(
      new SidecarHttpError('No.', { code: 'invalid_param', status: 400, details: { param } })
    );
    expect(await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text })).toEqual({
      error,
      message: 'No.',
    });
  });

  it('tts:generate has no deadline, and is running work until its recording is saved', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      let signal!: AbortSignal;
      fetchTTSStreamMock.mockImplementation(
        async (_port: number, _req: TtsRequest, onFrame: (f: unknown) => void, s: AbortSignal) => {
          signal = s;
          await new Promise((r) => setTimeout(r, 40 * 60_000));
          frames.forEach(onFrame);
        }
      );
      let whileSaving: string[] = [];
      const add = history.add.bind(history);
      vi.spyOn(history, 'add').mockImplementation((input) => {
        whileSaving = workEndedBy('quit');
        return add(input);
      });
      const res = fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text });
      await vi.advanceTimersByTimeAsync(40 * 60_000);
      expect(await res).toMatchObject({ ok: true });
      expect(signal.aborted).toBe(false);
      expect(timeout).not.toHaveBeenCalled();
      expect(whileSaving).toEqual(['studio']);
    } finally {
      vi.useRealTimers();
      timeout.mockRestore();
    }
  });

  it('tts:generate says so when the server stays silent', async () => {
    fetchTTSStreamMock.mockRejectedValue(
      new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })
    );
    expect(await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text })).toMatchObject({ error: 'timeout' });
  });

  it('sends only the pronunciations from the settings that can occur in the text', async () => {
    const pronunciations = [
      { from: 'Two', to: 'too' },
      // The server also finds this one across a line break.
      { from: 'Three. Four', to: 'x' },
    ];
    settings.setMany({ pronunciations: [{ from: 'two', to: 'x' }, ...pronunciations] });
    sendFrames(frames);
    await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text });
    expect(fetchTTSPlanMock.mock.calls[0][1].pronunciations).toEqual(pronunciations);
    expect(fetchTTSStreamMock.mock.calls[0][1].pronunciations).toEqual(pronunciations);

    fetchVoicesMock.mockResolvedValue([]);
    fetchTTSMock.mockResolvedValue({ wavBuffer: Buffer.alloc(1) });
    await fakeIpcMain.invoke(IPC.TTS_PREVIEW, {}, { voiceRef: 'kokoro:x', text: 'Two' });
    expect(fetchTTSMock.mock.calls[0][1].pronunciations).toEqual(pronunciations);

    settings.setMany({ pronunciations: [] });
    await fakeIpcMain.invoke(IPC.TTS_GENERATE, {}, { text });
    expect(fetchTTSStreamMock.mock.calls[1][1]).not.toHaveProperty('pronunciations');
  });

  it('tts:preview speaks the given text, or its sample when that is blank', async () => {
    fetchVoicesMock.mockResolvedValue([{ id: 'm10', language: 'de-DE' }]);
    fetchTTSMock.mockResolvedValue({ wavBuffer: Buffer.alloc(1) });
    for (const t of ['  Guten Tag. ', '  ']) {
      await fakeIpcMain.invoke(IPC.TTS_PREVIEW, {}, { voiceRef: 'kartoffel-nano:m10', text: t });
    }
    expect(fetchTTSMock.mock.calls.map((c) => c[1].text)).toEqual([
      'Guten Tag.',
      'Hallo, das ist meine Stimme. Ich lese vor, was du schreibst.',
    ]);
  });

  it('history:save-wav names the file after its text, in a folder it creates', async () => {
    const item = await history.add({
      text: 'Call me: Ishmael.\nSome years ago, never mind how long precisely.',
      voice: 'af_heart*0.6+bf_emma*0.4',
      speed: 1,
      wavBuffer: Buffer.alloc(1),
      sampleCount: 1,
      durationMs: 1,
      createdAt: '2026-01-02T03:04:05.678Z',
    });
    const outputDir = path.join(dir, 'Music', 'freekoko');
    settings.setMany({ outputDir });
    showSaveDialogMock.mockResolvedValue({ canceled: true });
    await fakeIpcMain.invoke(IPC.HISTORY_SAVE_WAV, {}, { id: item.id });
    expect(showSaveDialogMock.mock.lastCall![0].defaultPath).toBe(
      path.join(outputDir, 'Call me Ishmael. Some years ago, never mind how long.wav')
    );
    expect((await fsp.stat(outputDir)).isDirectory()).toBe(true);
  });

  it('audiobook:start falls back to the defaultVoice ref', async () => {
    const src = path.join(dir, 'a.txt');
    await fsp.writeFile(src, 'Kapitel eins.');
    fetchTTSStreamMock.mockResolvedValue({
      sampleRate: 24000,
      totalChunks: 1,
      chunks: [new Uint8Array(4)],
    });
    const res = await fakeIpcMain.invoke(
      IPC.AUDIOBOOK_START,
      {},
      { files: [src], outDir: dir, params }
    );
    expect(res).toMatchObject({ ok: true, written: 1 });
    expect(fetchTTSStreamMock.mock.calls[0][1]).toEqual({
      text: 'Kapitel eins.',
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1,
      params,
    });
  });

  it('tts:voices merges the voices of loaded models only', async () => {
    const models = [
      { id: 'kokoro', loaded: true },
      { id: 'kartoffel-nano', loaded: true },
      { id: 'broken', loaded: false },
    ];
    fetchModelsMock.mockResolvedValue(models);
    fetchVoicesMock.mockImplementation(async (_port: number, model: string) => [
      { id: 'v', model },
    ]);
    expect(await fakeIpcMain.invoke(IPC.TTS_MODELS, {})).toEqual(models);
    expect(await fakeIpcMain.invoke(IPC.TTS_VOICES, {})).toEqual([
      { id: 'v', model: 'kokoro' },
      { id: 'v', model: 'kartoffel-nano' },
    ]);
  });

  it.each([
    ['de-DE', 'Hallo, das ist meine Stimme. Ich lese vor, was du schreibst.'],
    ['de', 'Hallo, das ist meine Stimme. Ich lese vor, was du schreibst.'],
    ['fr-FR', 'Hello, this is my voice. I can read anything you type.'],
  ])('tts:preview (%s) returns WAV bytes and leaves no trace', async (language, text) => {
    fetchVoicesMock.mockResolvedValue([{ id: 'm10', language }]);
    fetchTTSMock.mockResolvedValue({ wavBuffer: Buffer.from([1, 2, 3]) });
    const res = await fakeIpcMain.invoke(
      IPC.TTS_PREVIEW,
      {},
      { voiceRef: 'kartoffel-nano:m10', params }
    );
    expect(res).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    expect(fetchVoicesMock).toHaveBeenCalledWith(5099, 'kartoffel-nano');
    expect(fetchTTSMock).toHaveBeenCalledWith(5099, {
      text,
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1,
      params,
    });
    expect(broadcastMock).not.toHaveBeenCalled();
    expect(await history.list(10, 0)).toEqual([]);
  });

  it('tts:preview reports failures as IpcError', async () => {
    expect(await fakeIpcMain.invoke(IPC.TTS_PREVIEW, {}, {})).toEqual({
      error: 'invalid_voice',
    });
    fetchVoicesMock.mockRejectedValue(new Error('boom'));
    expect(
      await fakeIpcMain.invoke(IPC.TTS_PREVIEW, {}, { voiceRef: 'kokoro:x' })
    ).toEqual({ error: 'preview_failed', message: 'boom' });
  });

  it('dialog:confirm is a sheet on the calling window, Cancel by default', async () => {
    const sender = {};
    const ask = () =>
      fakeIpcMain.invoke(
        IPC.DIALOG_CONFIRM,
        { sender },
        { message: 'Delete?', detail: 'Gone.', confirmLabel: 'Delete', destructive: true }
      );
    showMessageBoxMock.mockResolvedValueOnce({ response: 0 });
    expect(await ask()).toBe(true);
    showMessageBoxMock.mockResolvedValueOnce({ response: 1 });
    expect(await ask()).toBe(false);
    expect(showMessageBoxMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ windowOf: sender }),
      {
        signal: expect.any(AbortSignal),
        type: 'warning',
        message: 'Delete?',
        detail: 'Gone.',
        buttons: ['Delete', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      }
    );
  });

  it('audiobook:get-state tracks a job through a failure and a stop', async () => {
    const getState = async () =>
      structuredClone(
        (await fakeIpcMain.invoke(IPC.AUDIOBOOK_GET_STATE, {})) as AudiobookState | null
      );
    expect(await getState()).toBeNull();
    let ended: string[] = [];

    const files = ['ok', 'empty', 'bad', 'stopped', 'never'].map((n) =>
      path.join(dir, `${n}.txt`)
    );
    for (const f of files) await fsp.writeFile(f, f.includes('empty') ? ' ' : f);
    const chars = files.map((f) => (f.includes('empty') ? 1 : f.length));

    let midJob: AudiobookState | null = null;
    fetchTTSStreamMock.mockImplementation(
      async (_port: number, req: TtsRequest, onFrame: (f: unknown) => void) => {
        if (req.text.includes('bad')) throw new Error('synthesis broke');
        const pcm = new Uint8Array(4 * 12000);
        onFrame({ chunkIndex: 0, totalChunks: 2, sampleRate: 24000, pcm });
        if (req.text.includes('stopped')) {
          midJob = await getState();
          ended = workEndedBy('restart');
          await fakeIpcMain.invoke(IPC.AUDIOBOOK_CANCEL, {});
          throw new Error('aborted');
        }
        return { sampleRate: 24000, totalChunks: 1, chunks: [pcm] };
      }
    );

    // Snapshot at the moment of each event, as serialisation does in the app.
    const events: AudiobookProgressEvent[] = [];
    broadcastMock.mockImplementation((channel: string, e: AudiobookProgressEvent) => {
      if (channel === IPC.ON_AUDIOBOOK_PROGRESS) events.push(structuredClone(e));
    });

    const res = await fakeIpcMain.invoke(
      IPC.AUDIOBOOK_START,
      {},
      { files, outDir: dir, params }
    );
    expect(res).toEqual({ ok: true, cancelled: true, written: 1, skipped: 0 });
    expect(ended).toEqual(['audiobook']);
    expect(workEndedBy('quit')).toEqual([]);

    const settled = [
      { path: files[0], chars: chars[0], status: 'done', durationSeconds: 0.5 },
      { path: files[1], chars: chars[1], status: 'failed', message: 'File is empty.' },
      { path: files[2], chars: chars[2], status: 'failed', message: 'synthesis broke' },
    ];
    const job = {
      outDir: dir,
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1,
      params,
      fileIndex: 3,
      total: 5,
    };
    expect(midJob).toEqual({
      ...job,
      running: true,
      chunkIndex: 0,
      chunkTotal: 2,
      files: [
        ...settled,
        { path: files[3], chars: chars[3], status: 'converting' },
        { path: files[4], chars: chars[4], status: 'waiting' },
      ],
    });
    const final = await getState();
    expect(final).toEqual({
      ...job,
      running: false,
      files: [
        ...settled,
        { path: files[3], chars: chars[3], status: 'waiting' },
        { path: files[4], chars: chars[4], status: 'waiting' },
      ],
    });
    expect(events.map((e) => [e.fileIndex, e.status, e.chunkTotal])).toEqual([
      [0, 'running', undefined],
      [0, 'running', 2],
      [0, 'done', undefined],
      [1, 'running', undefined],
      [1, 'error', undefined],
      [2, 'running', undefined],
      [2, 'error', undefined],
      [3, 'running', undefined],
      [3, 'running', 2],
      [3, 'waiting', undefined],
    ]);
    expect(events.at(-1)?.state).toEqual(final);
  });

  it('audiobook:start returns an IpcError when the server went away', async () => {
    const file = path.join(dir, 'a.txt');
    await fsp.writeFile(file, 'text');
    fetchTTSStreamMock.mockImplementation(async () => {
      serverState = 'crashed';
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });
    expect(
      await fakeIpcMain.invoke(IPC.AUDIOBOOK_START, {}, { files: [file], outDir: dir })
    ).toMatchObject({ error: 'sidecar_unreachable' });
  });

  it('settings:set refuses a bad patch whole and applies a good one', async () => {
    expect(
      await fakeIpcMain.invoke(IPC.SETTINGS_SET, {}, { defaultSpeed: 1.5, defaultVoice: 42 })
    ).toMatchObject({ error: 'invalid_settings' });
    expect(await fakeIpcMain.invoke(IPC.SETTINGS_GET, {}, 'defaultSpeed')).toBe(1);
    expect(
      await fakeIpcMain.invoke(IPC.SETTINGS_SET, {}, { defaultSpeed: 1.5 })
    ).toMatchObject({ defaultSpeed: 1.5 });
  });

  it('app:open-url reports a failure as an IpcError', async () => {
    openExternalMock.mockRejectedValueOnce(new Error('No application'));
    expect(await fakeIpcMain.invoke(IPC.APP_OPEN_URL, {}, { url: 'https://example.com' })).toEqual({
      error: 'open_url_failed',
      message: 'No application',
    });
  });

  it('app:open-notices opens the shipped file and takes no path', async () => {
    openPathMock.mockResolvedValueOnce('');
    expect(await fakeIpcMain.invoke(IPC.APP_OPEN_NOTICES, {}, { target: '/etc/passwd' })).toEqual({
      ok: true,
    });
    const [target] = openPathMock.mock.lastCall!;
    expect(path.basename(target)).toBe('NOTICE.md');
    expect(fs.existsSync(target)).toBe(true);

    openPathMock.mockResolvedValueOnce('No application');
    expect(await fakeIpcMain.invoke(IPC.APP_OPEN_NOTICES, {})).toEqual({
      error: 'open_path_failed',
      message: 'No application',
    });
  });
});
