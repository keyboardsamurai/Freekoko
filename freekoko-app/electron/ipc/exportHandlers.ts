import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { dialog, ipcMain, shell } from 'electron';
import log from 'electron-log';

import {
  IPC,
  type ExportProgressEvent,
  type ExportResult,
  type HistoryExportFormat,
  type IpcError,
  type OkResult,
  type StudioExportFormat,
  type StudioExportRequest,
} from '../types';
import {
  cancelEncode,
  EncodeError,
  isEncoding,
  runEncode,
  type EncodeManifest,
} from '../export/encodeRunner';
import { toSrt, toVtt } from '../export/subtitles';
import { trackWork } from '../runningWork';
import type { SettingsStore } from '../store/SettingsStore';
import { broadcast, wrapError, type HandlerDeps } from './common';

const FORMAT_NAMES: Record<HistoryExportFormat | StudioExportFormat, string> = {
  wav: 'WAV audio',
  m4a: 'M4A audio',
  flac: 'FLAC audio',
  srt: 'SRT subtitles',
  vtt: 'WebVTT subtitles',
};
const HISTORY_FORMATS: readonly HistoryExportFormat[] = ['m4a', 'flac', 'srt', 'vtt'];
const STUDIO_FORMATS: readonly StudioExportFormat[] = ['wav', 'm4a', 'flac'];

const MAX_TITLE_CHARS = 60;
const MAX_GAP_MS = 5000;

const BUSY: IpcError = { error: 'export_busy', message: 'Another export is still running.' };

/** The first words of `text` on one line, never half an emoji. */
function shortTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  if (chars.length <= MAX_TITLE_CHARS) return line;
  const start = chars.slice(0, MAX_TITLE_CHARS + 1).join('');
  // One word can be longer than the limit.
  return start.includes(' ')
    ? start.slice(0, start.lastIndexOf(' '))
    : chars.slice(0, MAX_TITLE_CHARS).join('');
}

function safeFileName(title: string): string {
  const name = shortTitle(title)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '');
  return name || 'Untitled';
}

/** The folder for saved audio. Created here, on first use, not at launch. */
export async function ensureOutputDir(settings: SettingsStore): Promise<string> {
  const dir = settings.get('outputDir');
  // Without it, the save panel opens in the last folder used.
  await mkdir(dir, { recursive: true }).catch((err) =>
    log.error('output folder unavailable', err)
  );
  return dir;
}

/** Asks where to save; `null` when the user dismissed the dialog. */
export async function chooseDestination(
  settings: SettingsStore,
  title: string,
  format: HistoryExportFormat | StudioExportFormat
): Promise<string | null> {
  const dir = await ensureOutputDir(settings);
  const res = await dialog.showSaveDialog({
    title: 'Export',
    defaultPath: path.join(dir, `${safeFileName(title)}.${format}`),
    filters: [{ name: FORMAT_NAMES[format], extensions: [format] }],
  });
  return res.canceled || !res.filePath ? null : res.filePath;
}

function exportError(err: unknown): IpcError {
  return err instanceof EncodeError
    ? { error: err.code, message: err.message }
    : wrapError(err, 'export_failed');
}

export function registerExportHandlers({ history, settings, supervisor }: HandlerDeps): void {
  async function encode(manifest: EncodeManifest): Promise<ExportResult> {
    try {
      const { output } = await trackWork('export', () =>
        runEncode(manifest, {
          binary: supervisor.resolveBinary(),
          onProgress: ({ done, total }) => {
            if (total <= 0) return;
            const event: ExportProgressEvent = { fraction: Math.min(1, Math.max(0, done / total)) };
            broadcast(IPC.ON_EXPORT_PROGRESS, event);
          },
        })
      );
      return { ok: true, savedPath: output };
    } catch (err) {
      if (err instanceof EncodeError && err.code === 'export_canceled') {
        return { ok: true, canceled: true };
      }
      throw err;
    }
  }

  ipcMain.handle(
    IPC.HISTORY_EXPORT,
    async (
      _evt,
      arg: { id: string; format: HistoryExportFormat }
    ): Promise<ExportResult | IpcError> => {
      try {
        const id = String(arg?.id ?? '');
        if (!id) return { error: 'invalid_id' };
        const format = arg.format;
        if (!HISTORY_FORMATS.includes(format)) return { error: 'invalid_format' };
        const hit = await history.get(id);
        if (!hit) return { error: 'not_found' };
        const { item, wavPath } = hit;

        if (format === 'srt' || format === 'vtt') {
          if (!item.segments?.length) {
            return { error: 'no_segments', message: 'This item has no saved sentence timings.' };
          }
          const write = format === 'srt' ? toSrt : toVtt;
          const subtitles = write(item.text, item.segments);
          const savedPath = await chooseDestination(settings, item.text, format);
          if (!savedPath) return { ok: true, canceled: true };
          await writeFile(savedPath, subtitles, 'utf8');
          return { ok: true, savedPath };
        }

        // `runEncode` checks again; this only spares the user a pointless dialog.
        if (isEncoding()) return BUSY;
        const output = await chooseDestination(settings, item.text, format);
        if (!output) return { ok: true, canceled: true };
        return await encode({
          output,
          format,
          title: shortTitle(item.text),
          inputs: [{ path: wavPath }],
        });
      } catch (err) {
        log.error('history:export failed', err);
        return exportError(err);
      }
    }
  );

  ipcMain.handle(
    IPC.STUDIO_EXPORT,
    async (_evt, req: StudioExportRequest): Promise<ExportResult | IpcError> => {
      try {
        const itemIds = req?.itemIds;
        if (!Array.isArray(itemIds) || itemIds.length === 0) return { error: 'invalid_request' };
        const format = req.format;
        if (!STUDIO_FORMATS.includes(format)) return { error: 'invalid_format' };

        const inputs: EncodeManifest['inputs'] = [];
        for (const [i, id] of itemIds.entries()) {
          const hit = await history.get(String(id));
          if (!hit) {
            return {
              error: 'not_found',
              message: `Block ${i + 1} of ${itemIds.length} is no longer in the history (${id}).`,
            };
          }
          inputs.push({ path: hit.wavPath });
        }

        if (isEncoding()) return BUSY;
        const title = String(req.title ?? '').trim();
        const output = await chooseDestination(settings, title, format);
        if (!output) return { ok: true, canceled: true };
        // The sidecar only takes whole milliseconds in this range.
        const gapMs = Math.round(Math.min(MAX_GAP_MS, Math.max(0, Number(req.gapMs) || 0)));
        return await encode({ output, format, gapMs, title, inputs });
      } catch (err) {
        log.error('studio:export failed', err);
        return exportError(err);
      }
    }
  );

  ipcMain.handle(IPC.EXPORT_CANCEL, async (): Promise<OkResult> => {
    cancelEncode();
    return { ok: true };
  });

  ipcMain.handle(
    IPC.FILE_REVEAL,
    async (_evt, arg?: { path?: string }): Promise<OkResult | IpcError> => {
      const file = typeof arg?.path === 'string' ? arg.path : '';
      if (!path.isAbsolute(file)) return { error: 'invalid_path' };
      // Finder ignores a file that isn't there.
      if (!existsSync(file)) return { error: 'open_path_failed' };
      shell.showItemInFolder(file);
      return { ok: true };
    }
  );
}
