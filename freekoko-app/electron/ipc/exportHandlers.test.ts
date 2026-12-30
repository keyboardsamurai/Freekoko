import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (evt: unknown, arg?: unknown) => Promise<unknown>>(),
  showSaveDialog: vi.fn(),
  showItemInFolder: vi.fn(),
  send: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, cb: (evt: unknown, arg?: unknown) => Promise<unknown>) =>
      mocks.handlers.set(channel, cb),
  },
  dialog: { showSaveDialog: mocks.showSaveDialog },
  shell: { showItemInFolder: mocks.showItemInFolder },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { isDestroyed: () => false, send: mocks.send } }],
  },
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn() } }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: mocks.spawn,
}));

import { FakeEncoder } from '../export/fakeEncoder.testutil';
import { isEncoding } from '../export/encodeRunner';
import { IPC, type HistoryItem } from '../types';
import type { HandlerDeps } from './common';
import { registerExportHandlers } from './exportHandlers';

const { showSaveDialog, send, spawn } = mocks;
const invoke = (channel: string, arg?: unknown) => mocks.handlers.get(channel)!({}, arg);

const items: Record<string, Partial<HistoryItem>> = {
  a: { text: '  ../Say:\n "hi" 🎧  ', segments: [{ start: 0, end: 20, t0: 0, t1: 1 }] },
  b: { text: '🎧'.repeat(100) },
};

let dir: string;
let child: FakeEncoder;

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'freekoko-export-'));
  child = new FakeEncoder();
  spawn.mockReset().mockImplementation(() => child);
  send.mockReset();
  showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: path.join(dir, 'out') });
  registerExportHandlers({
    supervisor: { resolveBinary: () => '/bin/sidecar' },
    settings: { get: () => '/Music' },
    history: {
      get: async (id: string) =>
        items[id] ? { item: items[id], wavPath: `/history/${id}.wav` } : null,
    },
  } as unknown as HandlerDeps);
});

afterEach(async () => {
  expect(isEncoding()).toBe(false);
  await fsp.rm(dir, { recursive: true, force: true });
});

const started = () => vi.waitFor(() => expect(spawn).toHaveBeenCalled());

async function finish(): Promise<void> {
  child.stdout.write(JSON.stringify({ ok: true, output: path.join(dir, 'out') }));
  await child.exit(0);
}

it('file:reveal shows a file that exists, and only that', async () => {
  const file = path.join(dir, 'a.wav');
  await expect(invoke(IPC.FILE_REVEAL, { path: file })).resolves.toEqual({
    error: 'open_path_failed',
  });
  await expect(invoke(IPC.FILE_REVEAL, { path: 'a.wav' })).resolves.toEqual({
    error: 'invalid_path',
  });
  expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  await fsp.writeFile(file, '');
  await expect(invoke(IPC.FILE_REVEAL, { path: file })).resolves.toEqual({ ok: true });
  expect(mocks.showItemInFolder).toHaveBeenCalledWith(file);
});

describe('history:export', () => {
  it('encodes the WAV and reports progress', async () => {
    const done = invoke(IPC.HISTORY_EXPORT, { id: 'a', format: 'm4a' });
    await started();
    expect(showSaveDialog.mock.calls[0][0]).toMatchObject({
      defaultPath: '/Music/Say hi 🎧.m4a',
      filters: [{ extensions: ['m4a'] }],
    });
    expect(spawn).toHaveBeenCalledWith('/bin/sidecar', ['encode'], expect.anything());
    expect(child.manifest()).toEqual({
      output: path.join(dir, 'out'),
      format: 'm4a',
      title: '../Say: "hi" 🎧',
      inputs: [{ path: '/history/a.wav' }],
    });

    child.stdout.write('{"event":"progress","done":1,"total":4}\n');
    await finish();
    await expect(done).resolves.toEqual({ ok: true, savedPath: path.join(dir, 'out') });
    expect(send.mock.calls).toEqual([[IPC.ON_EXPORT_PROGRESS, { fraction: 0.25 }]]);
  });

  it('shortens the title without cutting an emoji', async () => {
    const done = invoke(IPC.HISTORY_EXPORT, { id: 'b', format: 'flac' });
    await started();
    expect(child.manifest()).toMatchObject({ title: '🎧'.repeat(60) });
    await finish();
    await done;
  });

  it.each([
    ['srt', '1\n00:00:00,000 --> 00:00:01,000\n'],
    ['vtt', 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n'],
  ])('writes %s without the encoder', async (format, head) => {
    const savedPath = path.join(dir, 'out');
    await expect(invoke(IPC.HISTORY_EXPORT, { id: 'a', format })).resolves.toEqual({
      ok: true,
      savedPath,
    });
    expect((await fsp.readFile(savedPath, 'utf8')).startsWith(head)).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: 'b', format: 'srt' }, 'no_segments'],
    [{ id: 'zzz', format: 'm4a' }, 'not_found'],
    [{ id: 'a', format: 'mp3' }, 'invalid_format'],
    [undefined, 'invalid_id'],
  ])('refuses %o with %s, without a dialog', async (arg, error) => {
    await expect(invoke(IPC.HISTORY_EXPORT, arg)).resolves.toMatchObject({ error });
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it.each(['m4a', 'srt'])('does nothing when the %s dialog is dismissed', async (format) => {
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' });
    await expect(invoke(IPC.HISTORY_EXPORT, { id: 'a', format })).resolves.toEqual({
      ok: true,
      canceled: true,
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(await fsp.readdir(dir)).toEqual([]);
  });

  it('passes the encoder error on', async () => {
    const done = invoke(IPC.HISTORY_EXPORT, { id: 'a', format: 'm4a' });
    await started();
    child.stdout.write('{"error":"input_unreadable","message":"bad WAV"}\n');
    await child.exit(1);
    await expect(done).resolves.toEqual({ error: 'input_unreadable', message: 'bad WAV' });
  });

  it('cancel stops the child and leaves an existing file alone', async () => {
    const existing = path.join(dir, 'out');
    await fsp.writeFile(existing, 'old');
    const done = invoke(IPC.HISTORY_EXPORT, { id: 'a', format: 'm4a' });
    await started();
    await expect(invoke(IPC.EXPORT_CANCEL)).resolves.toEqual({ ok: true });
    expect(child.signals).toEqual(['SIGTERM']);
    await child.exit(null, 'SIGTERM');
    await expect(done).resolves.toEqual({ ok: true, canceled: true });
    expect(await fsp.readFile(existing, 'utf8')).toBe('old');
  });
});

describe('studio:export', () => {
  const request = { itemIds: ['b', 'a', 'b'], format: 'wav', title: 'Play', gapMs: 300 };

  it.each([
    [300, 300],
    [9000, 5000],
    [-1, 0],
    [1.6, 2],
    [NaN, 0],
  ])('joins the items in order, gapMs %d → %d', async (gapMs, expected) => {
    const done = invoke(IPC.STUDIO_EXPORT, { ...request, gapMs });
    await started();
    expect(child.manifest()).toEqual({
      output: path.join(dir, 'out'),
      format: 'wav',
      title: 'Play',
      gapMs: expected,
      inputs: [{ path: '/history/b.wav' }, { path: '/history/a.wav' }, { path: '/history/b.wav' }],
    });
    await finish();
    await expect(done).resolves.toMatchObject({ ok: true });
  });

  it('names a missing item', async () => {
    await expect(
      invoke(IPC.STUDIO_EXPORT, { ...request, itemIds: ['a', 'gone'] })
    ).resolves.toEqual({
      error: 'not_found',
      message: 'Block 2 of 2 is no longer in the history (gone).',
    });
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...request, itemIds: [] }, 'invalid_request'],
    [{ ...request, format: 'srt' }, 'invalid_format'],
    [undefined, 'invalid_request'],
  ])('refuses %o', async (arg, error) => {
    await expect(invoke(IPC.STUDIO_EXPORT, arg)).resolves.toMatchObject({ error });
  });

  it('is refused while another export runs, before and after the dialog', async () => {
    let choose = (_: unknown) => {};
    showSaveDialog.mockReturnValueOnce(new Promise((resolve) => (choose = resolve)));
    const waiting = invoke(IPC.STUDIO_EXPORT, request);
    await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledTimes(1));

    const running = invoke(IPC.HISTORY_EXPORT, { id: 'a', format: 'm4a' });
    await started();
    choose({ canceled: false, filePath: path.join(dir, 'other') });
    await expect(waiting).resolves.toMatchObject({ error: 'export_busy' });
    await expect(invoke(IPC.STUDIO_EXPORT, request)).resolves.toMatchObject({
      error: 'export_busy',
    });
    expect(showSaveDialog).toHaveBeenCalledTimes(2);

    await finish();
    await expect(running).resolves.toMatchObject({ ok: true });
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
