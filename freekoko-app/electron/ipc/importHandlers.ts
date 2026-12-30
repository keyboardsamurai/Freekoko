import path from 'node:path';

import { app, dialog, ipcMain } from 'electron';

import { IPC, type ChooseOptions, type ImportResult, type IpcError } from '../types';
import { IMPORT_EXTENSIONS, importDocument, ImportError } from '../import/importDocument';
import log from '../log';
import { ask } from '../question';
import { windowOf, wrapError, type HandlerDeps } from './common';

async function chooseFile(
  title: string,
  name: string,
  extensions: string[]
): Promise<string | undefined> {
  const res = await dialog.showOpenDialog({
    title,
    properties: ['openFile'],
    filters: [{ name, extensions }],
  });
  return res.canceled ? undefined : res.filePaths[0];
}

export function registerImportHandlers({ supervisor, showMainWindow }: HandlerDeps): void {
  ipcMain.handle(
    IPC.DOCUMENT_IMPORT,
    async (_evt, arg?: { path?: string; keep?: string[] }): Promise<ImportResult | IpcError> => {
      let file: string | undefined;
      try {
        file = arg?.path
          ? String(arg.path)
          : await chooseFile('Import a document', 'Documents', IMPORT_EXTENSIONS);
        if (!file) return { ok: true, canceled: true };
        const book = await importDocument(file, {
          importsDir: path.join(app.getPath('userData'), 'imports'),
          binary: supervisor.resolveBinary(),
          keep: Array.isArray(arg?.keep) ? arg.keep.map(String) : undefined,
        });
        return { ok: true, book };
      } catch (err) {
        log.error('document:import failed', err);
        return {
          ...(err instanceof ImportError
            ? { error: err.code, message: err.message }
            : wrapError(err, 'import_failed')),
          ...(file && { fileName: path.basename(file) }),
        };
      }
    }
  );

  ipcMain.handle(
    IPC.DIALOG_CHOOSE,
    async (evt, arg: ChooseOptions): Promise<number | null | IpcError> => {
      try {
        const response = await ask(windowOf(evt.sender, showMainWindow), {
          type: 'warning',
          message: arg.message,
          detail: arg.detail,
          buttons: [...arg.buttons, 'Cancel'],
          defaultId: 0,
          cancelId: arg.buttons.length,
        });
        return response < arg.buttons.length ? response : null;
      } catch (err) {
        log.error('dialog:choose failed', err);
        return wrapError(err, 'confirm_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.DIALOG_CHOOSE_COVER,
    async (): Promise<{ ok: true; path?: string } | IpcError> => {
      try {
        const file = await chooseFile('Choose a cover', 'Images', ['jpg', 'jpeg', 'png']);
        return { ok: true, ...(file && { path: file }) };
      } catch (err) {
        log.error('dialog:choose-cover failed', err);
        return wrapError(err, 'choose_cover_failed');
      }
    }
  );
}
