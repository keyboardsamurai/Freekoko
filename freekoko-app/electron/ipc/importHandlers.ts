import path from 'node:path';

import { app, dialog, ipcMain } from 'electron';
import log from 'electron-log';

import { IPC, type ImportResult, type IpcError } from '../types';
import { IMPORT_EXTENSIONS, importDocument, ImportError } from '../import/importDocument';
import { wrapError, type HandlerDeps } from './common';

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

export function registerImportHandlers({ supervisor }: HandlerDeps): void {
  ipcMain.handle(
    IPC.DOCUMENT_IMPORT,
    async (_evt, arg?: { path?: string }): Promise<ImportResult | IpcError> => {
      try {
        const file = arg?.path
          ? String(arg.path)
          : await chooseFile('Import a document', 'Documents', IMPORT_EXTENSIONS);
        if (!file) return { ok: true, canceled: true };
        const book = await importDocument(file, {
          importsDir: path.join(app.getPath('userData'), 'imports'),
          binary: supervisor.resolveBinary(),
        });
        return { ok: true, book };
      } catch (err) {
        log.error('document:import failed', err);
        return err instanceof ImportError
          ? { error: err.code, message: err.message }
          : wrapError(err, 'import_failed');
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
