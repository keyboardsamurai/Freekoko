import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The real electron-log, with the app's hook: what a destination gets to see.
const { handlers, showSaveDialog, fetchTTSStream, fetchTTSPlan } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  showSaveDialog: vi.fn(),
  fetchTTSStream: vi.fn(),
  fetchTTSPlan: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (c: string, fn: never) => handlers.set(c, fn), on: vi.fn() },
  app: { getPath: () => os.tmpdir(), getVersion: () => '0', on: vi.fn(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showSaveDialog },
  shell: {},
}));
vi.mock('./sidecar/SidecarClient', async (original) => ({
  ...(await original<typeof import('./sidecar/SidecarClient')>()),
  fetchTTSStream,
  fetchTTSPlan,
  fetchHealth: async () => ({}),
}));

import { HistoryStore } from './history/HistoryStore';
import type { HandlerDeps } from './ipc/common';
import { registerIpcHandlers } from './ipc/handlers';
import log, { describeError } from './log';
import { SidecarHttpError } from './sidecar/SidecarClient';
import { IPC } from './types';

const SECRET = 'My bank PIN is 4711';
const lines: string[] = [];
let dir: string;
let history: HistoryStore;
const call = (channel: string, arg: unknown) =>
  handlers.get(channel)!({ sender: { isDestroyed: () => true } }, arg);

beforeAll(async () => {
  for (const name of Object.keys(log.transports)) delete log.transports[name];
  log.transports.test = Object.assign(
    ({ data }: { data: unknown[] }) => void lines.push(data.map(String).join(' ')),
    { level: 'silly' as const, transforms: [] }
  );
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'freekoko-log-'));
  history = new HistoryStore(path.join(dir, 'history'));
  registerIpcHandlers({
    history,
    supervisor: { status: () => ({ state: 'running', port: 1 }), resolveBinary: () => '/none' },
    settings: { get: (key: string) => (key === 'outputDir' ? path.join(dir, 'out') : undefined) },
  } as unknown as HandlerDeps);
});
beforeEach(() => void (lines.length = 0));
afterAll(() => fsp.rm(dir, { recursive: true, force: true }));

it('says nothing of the text when a file named after it cannot be saved', async () => {
  const { id } = await history.add({
    text: SECRET, voice: 'v', speed: 1, wavBuffer: Buffer.alloc(1), sampleCount: 1, durationMs: 1,
    segments: [{ start: 0, end: 2, t0: 0, t1: 1 }],
  });
  showSaveDialog.mockImplementation(async ({ defaultPath }: { defaultPath: string }) => {
    expect(defaultPath).toContain(SECRET);
    return { filePath: path.join(path.dirname(defaultPath), 'gone', path.basename(defaultPath)) };
  });
  await call(IPC.HISTORY_EXPORT, { id, format: 'srt' });
  await call(IPC.HISTORY_SAVE_WAV, { id });
  await call(IPC.STUDIO_EXPORT, { itemIds: [id], format: 'wav', title: SECRET });
  expect(lines[0]).toBe('history:export failed open ENOENT');
  expect(lines).toHaveLength(3);
  expect(lines.join()).not.toMatch(/PIN|4711/);
});

it('says nothing of the text or voice of a link when speech fails', async () => {
  const refused = new SidecarHttpError(`Unknown voice '${SECRET}'`, { code: 'voice_not_found', status: 404 });
  fetchTTSPlan.mockRejectedValue(refused);
  fetchTTSStream.mockRejectedValue(refused);
  await call(IPC.TTS_GENERATE_STREAM, { text: SECRET, voice: SECRET, speed: 1 });
  await vi.waitFor(() => expect(lines).toHaveLength(2));
  await call(IPC.TTS_GENERATE, { text: SECRET, voice: SECRET, speed: 1 });
  expect(lines[0]).toBe('tts plan unavailable, no sentence timings: voice_not_found');
  expect(lines.join()).not.toMatch(/PIN|4711/);
});

it('names no file of an audiobook: they are called after chapters', async () => {
  const src = path.join(dir, `${SECRET}.txt`);
  await fsp.writeFile(src, 'Text.');
  fetchTTSStream.mockRejectedValue(new Error(SECRET));
  await call(IPC.AUDIOBOOK_START, { files: [src], outDir: dir, voice: 'v', speed: 1 });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^audiobook chapter 1 failed Error at /);
});

it('describes an error by code, else by class and place, whatever its message holds', () => {
  let err!: Error;
  try {
    JSON.parse(`${SECRET}\n    at secret (x)`);
  } catch (e) {
    err = e as Error;
  }
  expect(describeError(err)).toMatch(/^SyntaxError( at (?!secret).+)?$/);
  expect(describeError(new TypeError('x', { cause: { code: 'ECONNREFUSED' } }))).toBe('ECONNREFUSED');
  expect(describeError(Object.assign(new Error('x'), { code: SECRET }))).toMatch(/^Error at /);
});
