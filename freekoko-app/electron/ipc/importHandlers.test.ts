import os from 'node:os';
import { expect, it, vi } from 'vitest';

const { handlers, showOpenDialog } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  showOpenDialog: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (c: string, fn: never) => handlers.set(c, fn) },
  app: { getPath: () => os.tmpdir() },
  dialog: { showOpenDialog },
  BrowserWindow: {},
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn() } }));

import { IPC } from '../types';
import type { HandlerDeps } from './common';
import { registerImportHandlers } from './importHandlers';

registerImportHandlers({ supervisor: { resolveBinary: () => '/none' } } as unknown as HandlerDeps);
const call = (channel: string, arg?: unknown) => handlers.get(channel)!({}, arg);

it('returns codes, cancellations and the chosen cover', async () => {
  expect(await call(IPC.DOCUMENT_IMPORT, { path: '/x.mp3' })).toMatchObject({ error: 'import_unsupported' });
  expect(showOpenDialog).not.toHaveBeenCalled();

  showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  expect(await call(IPC.DOCUMENT_IMPORT, {})).toEqual({ ok: true, canceled: true });
  expect(await call(IPC.DIALOG_CHOOSE_COVER)).toEqual({ ok: true });

  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/c.png'] });
  expect(await call(IPC.DIALOG_CHOOSE_COVER)).toEqual({ ok: true, path: '/c.png' });
});
