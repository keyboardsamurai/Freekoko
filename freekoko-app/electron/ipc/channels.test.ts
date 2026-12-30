import os from 'node:os';
import { expect, it, vi } from 'vitest';

const handle = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  ipcMain: { handle, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
  dialog: {},
  shell: {},
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { IPC } from '../types';
import type { HandlerDeps } from './common';
import { registerIpcHandlers } from './handlers';

it('registers exactly one handler for every invoke channel', () => {
  registerIpcHandlers({
    supervisor: {},
    settings: {},
    logCapture: {},
    history: { init: async () => {} },
    showMainWindow: vi.fn(),
    getMainWindow: vi.fn(),
  } as unknown as HandlerDeps);

  const registered = handle.mock.calls.map(([channel]) => channel as string);
  const invokable = Object.values(IPC).filter((c) => !c.startsWith('on:'));
  expect(registered.sort()).toEqual(invokable.sort());
});
