import os from 'node:os';
import { expect, it, vi } from 'vitest';

const { handlers, showOpenDialog, showMessageBox, win } = vi.hoisted(() => ({
  win: { shown: true, isVisible: () => win.shown, isMinimized: () => false },
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  showOpenDialog: vi.fn(),
  showMessageBox: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (c: string, fn: never) => handlers.set(c, fn) },
  app: { getPath: () => os.tmpdir() },
  dialog: { showOpenDialog, showMessageBox },
  BrowserWindow: { fromWebContents: () => win },
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn() } }));

import { IPC } from '../types';
import type { HandlerDeps } from './common';
import { registerImportHandlers } from './importHandlers';

const showMainWindow = vi.fn(async () => {
  win.shown = true;
  return win;
});
registerImportHandlers({ supervisor: { resolveBinary: () => '/none' }, showMainWindow } as unknown as HandlerDeps);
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

it('names the file a failed import is about, also when it was picked', async () => {
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/none/Emma.epub'] });
  expect(await call(IPC.DOCUMENT_IMPORT, {})).toMatchObject({
    error: 'import_not_found',
    fileName: 'Emma.epub',
  });
});

it('returns the button pressed, and null for Cancel', async () => {
  const ask = { message: 'Add?', buttons: ['Add', 'New'] };
  showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 2 });
  expect(await call(IPC.DIALOG_CHOOSE, ask)).toBe(1);
  expect(await call(IPC.DIALOG_CHOOSE, ask)).toBeNull();
  expect(showMessageBox.mock.calls[0][1]).toMatchObject({
    buttons: ['Add', 'New', 'Cancel'],
    cancelId: 2,
  });
  expect(showMainWindow).not.toHaveBeenCalled();
});

it('shows a window that was closed meanwhile before it asks', async () => {
  win.shown = false;
  showMessageBox.mockImplementationOnce(async (parent) => ({ response: parent.isVisible() ? 0 : 2 }));
  expect(await call(IPC.DIALOG_CHOOSE, { message: 'Add?', buttons: ['Add', 'New'] })).toBe(0);
  expect(showMainWindow).toHaveBeenCalledTimes(1);
});
