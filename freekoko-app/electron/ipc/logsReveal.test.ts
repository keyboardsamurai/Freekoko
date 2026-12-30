import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handle: vi.fn(),
  openPath: vi.fn(async () => ''),
  showItemInFolder: vi.fn(),
  dir: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: h.handle, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => h.dir, getVersion: () => '0.0.0-test' },
  dialog: {},
  shell: { openPath: h.openPath, showItemInFolder: h.showItemInFolder },
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { IPC } from '../types';
import type { HandlerDeps } from './common';
import { registerIpcHandlers } from './handlers';

afterEach(() => fs.rmSync(h.dir, { recursive: true, force: true }));

it('shows the log file in Finder, or its folder while there is none', async () => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freekoko-logs-'));
  registerIpcHandlers({
    supervisor: {},
    settings: {},
    logCapture: {},
    history: { init: async () => {} },
  } as unknown as HandlerDeps);
  const reveal = h.handle.mock.calls.find(([channel]) => channel === IPC.LOGS_REVEAL)![1];

  expect(await reveal()).toEqual({ ok: true });
  expect(h.openPath).toHaveBeenCalledWith(h.dir);
  expect(h.showItemInFolder).not.toHaveBeenCalled();

  const file = path.join(h.dir, 'freekoko-sidecar.log');
  fs.writeFileSync(file, '');
  expect(await reveal()).toEqual({ ok: true });
  expect(h.showItemInFolder).toHaveBeenCalledWith(file);
});
