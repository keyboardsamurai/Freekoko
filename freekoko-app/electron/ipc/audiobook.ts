import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { dialog, ipcMain } from 'electron';
import log from 'electron-log';

import type {
  AudiobookJob,
  AudiobookProgressEvent,
  AudiobookFileState,
  AudiobookFileStatus,
  AudiobookResult,
  AudiobookState,
  BookMeta,
  IpcError,
  OkResult,
  Pronunciation,
} from '../types';
import { DEFAULT_SAMPLE_RATE, IPC } from '../types';
import { DEFAULT_MODEL } from '../../shared/voiceRef';
import { EncodeError, runEncode } from '../export/encodeRunner';
import { stagedSlug } from '../import/staging';
import { fetchHealth, fetchTTSStream } from '../sidecar/SidecarClient';
import { encodeWav } from '../history/wavEncode';
import { assembleFloat32WithSilence } from '../audio/assembleFloat32WithSilence';
import { broadcast, synthesisOptions, wrapError, type HandlerDeps } from './common';

/** Node fetch reports a refused or dropped connection as `cause.code`. */
export function connectionErrorCode(err: unknown): string | undefined {
  return (err as { cause?: { code?: string } } | undefined)?.cause?.code;
}

/**
 * Whether a failed synthesis means the server is gone. The sidecar also drops
 * the connection when one text fails mid-stream, so a drop alone proves
 * nothing: only a server that can't be connected to any more is unavailable.
 */
export async function isServerUnavailable(port: number, err: unknown): Promise<boolean> {
  const code = connectionErrorCode(err);
  if (!code) return false;
  if (code === 'ECONNREFUSED') return true;
  return fetchHealth(port).then(
    () => false,
    (probeErr) => connectionErrorCode(probeErr) !== undefined
  );
}

const PROGRESS_STATUS: Record<
  AudiobookFileStatus,
  AudiobookProgressEvent['status']
> = {
  waiting: 'waiting',
  converting: 'running',
  done: 'done',
  skipped: 'skipped',
  failed: 'error',
};

/** Imported chapters are numbered already; the job's own number replaces that. */
const audiobookBaseName = (src: string): string =>
  stagedSlug(src) ?? path.basename(src).replace(/\.(txt|md)$/i, '');

function audiobookOutName(index: number, src: string): string {
  return `${String(index + 1).padStart(3, '0')}_${audiobookBaseName(src)}.wav`;
}

const MAX_TITLE_CHARS = 200;
/** Leaves room for ` 999.m4b` within the file system's 255 bytes. */
const MAX_BOOK_NAME_BYTES = 240;

function bookFileName(title: string, copy: number): string {
  const name = [...title.replace(/[/\\:\p{Cc}]+/gu, '-').replace(/^[.\s]+/, '').trim()];
  while (Buffer.byteLength(name.join('')) > MAX_BOOK_NAME_BYTES) name.pop();
  return `${name.join('').trim() || 'Audiobook'}${copy > 1 ? ` ${copy}` : ''}.m4b`;
}

const MANIFEST_NAME = '.freekoko-audiobook.json';

const hashOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * What each audio file in an output folder was made from, by file name. A file
 * that is not listed (made by an older version, or the manifest is gone) can
 * hold anything, so it never counts as this job's: speaking a chapter again
 * only costs time, while reusing a stranger's puts wrong audio in the book.
 */
class OutputManifest {
  private constructor(
    private readonly dir: string,
    private readonly hashes: Record<string, unknown>
  ) {}

  static async load(dir: string): Promise<OutputManifest> {
    let stored: object | null = null;
    try {
      stored = JSON.parse(await readFile(path.join(dir, MANIFEST_NAME), 'utf8'));
    } catch {
      /* missing or corrupt: nothing is known */
    }
    return new OutputManifest(dir, { ...stored });
  }

  matches(name: string, hash: string): boolean {
    return this.hashes[name] === hash;
  }

  /** Before `name` is replaced: a crash must not leave its old hash on new audio. */
  async forget(name: string): Promise<void> {
    if (!(name in this.hashes)) return;
    delete this.hashes[name];
    await this.save();
  }

  /** Once `name` is complete. Failing only costs making the file again. */
  async record(name: string, hash: string): Promise<void> {
    this.hashes[name] = hash;
    await this.save().catch((err) => log.warn('audiobook manifest not saved', err));
  }

  private async save(): Promise<void> {
    const file = path.join(this.dir, MANIFEST_NAME);
    await writeFile(`${file}.tmp`, JSON.stringify(this.hashes, null, 2));
    await rename(`${file}.tmp`, file);
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false; // missing, unreadable, or not a valid path
  }
}

const isBounded = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_TITLE_CHARS;

/** The job's `titles` and `book`, checked, or what is wrong with them. */
function parseBook(
  arg: Partial<AudiobookJob> | undefined,
  fileCount: number
): Pick<AudiobookJob, 'titles' | 'book'> | IpcError {
  const invalid = (message: string): IpcError => ({ error: 'invalid_request', message });
  const { titles, book } = arg ?? {};
  if (
    titles != null &&
    !(Array.isArray(titles) && titles.length === fileCount && titles.every(isBounded))
  ) {
    return invalid('Every file needs one title of at most 200 characters.');
  }
  if (book == null) return { titles: titles ?? undefined };

  const { title, author, cover } = book;
  if (!isBounded(title) || !title.trim()) {
    return invalid('The book needs a title of at most 200 characters.');
  }
  if (author != null && !isBounded(author)) {
    return invalid('The author can have at most 200 characters.');
  }
  if (
    cover != null &&
    !(
      typeof cover === 'string' &&
      path.isAbsolute(cover) &&
      /\.(jpe?g|png)$/i.test(cover) &&
      isFile(cover)
    )
  ) {
    return invalid('The cover has to be an existing JPEG or PNG file.');
  }
  const meta: BookMeta = { title: title.trim() };
  if (author?.trim()) meta.author = author.trim();
  if (cover) meta.cover = cover;
  return { titles: titles ?? undefined, book: meta };
}

/** Events are only ever built from the state, so the two cannot disagree. */
function audiobookProgress(state: AudiobookState): AudiobookProgressEvent {
  const { fileIndex, total, chunkIndex, chunkTotal } = state;
  const file = state.files[fileIndex];
  return {
    fileIndex,
    total,
    status: PROGRESS_STATUS[file.status],
    file: audiobookOutName(fileIndex, file.path),
    chunkIndex,
    chunkTotal,
    message: file.message,
    state,
  };
}

/**
 * Drain a batch of text files sequentially into numbered WAVs in `outDir`.
 * Extracted from the IPC handler so it's unit-testable without ipcMain.
 *
 * Resume: a chapter whose output WAV exists and was made from the same text and
 * options, says the folder's `OutputManifest`, is skipped, so re-running the
 * same job after a crash/cancel picks up where it left off. Any other WAV of
 * that name is replaced.
 * A server that goes away, or whose model isn't loaded, ends the job; the
 * unfinished files stay `waiting`.
 * Atomic write: each WAV is written to `<name>.wav.tmp` then renamed, so a
 * crash mid-write never leaves a truncated file the resume check trusts.
 * With `job.book`, and once every file is done or skipped, the WAVs are bound
 * into one M4B, after any other export has ended. It replaces only an M4B of the
 * same chapters, else it gets a number. Canceling the export cancels this step:
 * no `state.book`, and the result says `cancelled`. That failing only shows in `state.book`; the WAVs stay, so
 * starting the job again retries just this step.
 *
 * ponytail: one job at a time, sequential — the sidecar is actor-serial (one
 * GPU), so concurrency would just contend on the same Metal pool.
 */
export async function runAudiobookJob(args: {
  port: number;
  job: AudiobookJob & { pronunciations?: Pronunciation[] };
  /** The sidecar binary, needed for `job.book`. */
  binary?: string;
  signal: AbortSignal;
  onProgress: (e: AudiobookProgressEvent) => void;
}): Promise<{
  written: number;
  skipped: number;
  cancelled: boolean;
  /** Set when the job stopped because no further file could succeed. */
  error?: IpcError;
}> {
  const { port, job, binary = '', signal, onProgress } = args;
  const { files, outDir, model, voice, speed, params, pronunciations, titles, book } = job;
  const synthesis = { model, voice, speed, params };
  let written = 0;
  let skipped = 0;
  let error: IpcError | undefined;
  let bookCancelled = false;
  const manifest = await OutputManifest.load(outDir);
  /** What every finished chapter was made from. */
  const hashes: string[] = [];

  const state: AudiobookState = {
    ...synthesis,
    model: job.model ?? DEFAULT_MODEL,
    running: true,
    files: files.map((p) => ({ path: p, status: 'waiting' })),
    outDir,
    fileIndex: 0,
    total: files.length,
    ...(book && { wantsBook: true }),
  };
  const update = (
    status: AudiobookFileStatus,
    detail?: Pick<AudiobookFileState, 'message' | 'durationSeconds'>
  ): void => {
    Object.assign(state.files[state.fileIndex], { status }, detail);
    if (status !== 'converting') {
      delete state.chunkIndex;
      delete state.chunkTotal;
    }
    onProgress(audiobookProgress(state));
  };

  for (let i = 0; i < files.length; i++) {
    if (signal.aborted) break;
    state.fileIndex = i;
    const src = files[i];
    const outName = audiobookOutName(i, src);
    const outPath = path.join(outDir, outName);
    update('converting');

    let text: string;
    try {
      text = await readFile(src, 'utf8');
    } catch (err) {
      update('failed', {
        message: `read failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    if (!text.trim()) {
      update('failed', { message: 'File is empty.' });
      continue;
    }

    const hash = hashOf([
      text,
      state.model,
      voice,
      speed,
      Object.entries(params ?? {}).sort(),
      pronunciations ?? [],
    ]);
    hashes[i] = hash;
    if (manifest.matches(outName, hash) && existsSync(outPath)) {
      skipped++;
      update('skipped');
      continue;
    }

    try {
      const result = await fetchTTSStream(
        port,
        { text, ...synthesis, ...(pronunciations && { pronunciations }) },
        (frame) => {
          state.chunkIndex = frame.chunkIndex;
          state.chunkTotal = frame.totalChunks;
          update('converting');
        },
        signal
      );
      if (signal.aborted) break;

      const chunks = result.chunks.filter(
        (c): c is Uint8Array => c instanceof Uint8Array
      );
      const sampleRate = result.sampleRate || DEFAULT_SAMPLE_RATE;
      const float32 = assembleFloat32WithSilence(chunks, sampleRate);
      const wav = encodeWav(float32, sampleRate);
      const tmp = `${outPath}.tmp`;
      await writeFile(tmp, wav);
      await manifest.forget(outName);
      await rename(tmp, outPath);
      await manifest.record(outName, hash);
      written++;
      update('done', { durationSeconds: float32.length / sampleRate });
    } catch (err) {
      if (signal.aborted) break;
      log.error('audiobook chapter failed', src, err);
      if (await isServerUnavailable(port, err)) {
        if (signal.aborted) break;
        error = {
          error: 'sidecar_unreachable',
          message:
            'Stopped because the server became unavailable. Start the job again to resume.',
        };
        break;
      }
      const wrapped = wrapError(err, 'chapter_failed');
      if (wrapped.error === 'model_not_loaded') {
        error = {
          error: 'model_not_loaded',
          message:
            "Stopped because this voice isn't available yet. If this doesn't change, check the Logs.",
        };
        break;
      }
      update('failed', { message: wrapped.message ?? wrapped.error });
    }
  }

  const isComplete = state.files.every((f) => f.status === 'done' || f.status === 'skipped');
  if (book && isComplete && !signal.aborted) {
    const bookHash = hashOf(hashes);
    let copy = 1;
    let bookName = bookFileName(book.title, copy);
    while (existsSync(path.join(outDir, bookName)) && !manifest.matches(bookName, bookHash)) {
      bookName = bookFileName(book.title, ++copy);
    }
    const output = path.join(outDir, bookName);
    state.book = { status: 'encoding' };
    onProgress(audiobookProgress(state));
    try {
      await runEncode(
        {
          output,
          format: 'm4b',
          ...book,
          inputs: files.map((src, i) => ({
            path: path.join(outDir, audiobookOutName(i, src)),
            title: titles?.[i].trim() || audiobookBaseName(src),
          })),
        },
        { binary, signal, wait: true }
      );
      await manifest.record(bookName, bookHash);
      state.book = { status: 'done', path: output };
    } catch (err) {
      bookCancelled = err instanceof EncodeError && err.code === 'export_canceled';
      if (signal.aborted || bookCancelled) {
        delete state.book;
      } else {
        log.error('audiobook book encode failed', output, err);
        state.book = {
          status: 'error',
          ...(err instanceof EncodeError && { code: err.code }),
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  state.running = false;
  const last = state.files[state.fileIndex];
  update(
    last.status === 'converting' ? 'waiting' : last.status,
    error && { message: error.message }
  );

  return { written, skipped, cancelled: signal.aborted || bookCancelled, error };
}

export function registerAudiobookHandlers({ supervisor, settings }: HandlerDeps): void {
  // --- Audiobook (batch text-files → numbered WAVs) ------------------
  // Single job at a time; the sidecar is actor-serial so there's nothing
  // to gain from running jobs concurrently.
  let audiobookAbort: AbortController | null = null;
  let audiobookState: AudiobookState | null = null;

  ipcMain.handle(
    IPC.AUDIOBOOK_CHOOSE_FILES,
    async (): Promise<string[] | IpcError> => {
      try {
        const res = await dialog.showOpenDialog({
          title: 'Choose text files',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Text', extensions: ['txt', 'md'] }],
        });
        if (res.canceled || !res.filePaths?.length) return [];
        // Sort by basename so 01_*.txt … 12_*.txt play in order regardless
        // of the OS's selection order.
        return [...res.filePaths].sort((a, b) =>
          path.basename(a).localeCompare(path.basename(b))
        );
      } catch (err) {
        log.error('audiobook:choose-files failed', err);
        return wrapError(err, 'choose_files_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.AUDIOBOOK_START,
    async (_evt, arg: AudiobookJob): Promise<AudiobookResult | IpcError> => {
      const status = supervisor.status();
      if (status.state !== 'running') {
        return {
          error: 'server_not_running',
          message: `Server is ${status.state}; start it before generating.`,
        } satisfies IpcError;
      }
      const files = Array.isArray(arg?.files) ? arg.files.map(String) : [];
      const outDir = String(arg?.outDir ?? '');
      if (files.length === 0) {
        return { error: 'no_files', message: 'No text files selected.' } satisfies IpcError;
      }
      if (!outDir) {
        return { error: 'no_output_dir', message: 'No output folder selected.' } satisfies IpcError;
      }
      const bookOptions = parseBook(arg, files.length);
      if ('error' in bookOptions) return bookOptions;
      if (audiobookAbort) {
        return {
          error: 'job_in_progress',
          message: 'An audiobook job is already running.',
        } satisfies IpcError;
      }

      const ctrl = new AbortController();
      audiobookAbort = ctrl;
      try {
        const { written, skipped, cancelled, error } = await runAudiobookJob({
          port: status.port,
          job: { files, outDir, ...bookOptions, ...synthesisOptions(arg, settings) },
          binary: bookOptions.book && supervisor.resolveBinary(),
          signal: ctrl.signal,
          onProgress: (e) => {
            audiobookState = e.state;
            broadcast(IPC.ON_AUDIOBOOK_PROGRESS, e);
          },
        });
        if (error) return error;
        return { ok: true, cancelled, written, skipped };
      } finally {
        audiobookAbort = null;
      }
    }
  );

  ipcMain.handle(IPC.AUDIOBOOK_CANCEL, async (): Promise<OkResult> => {
    audiobookAbort?.abort();
    return { ok: true };
  });

  ipcMain.handle(
    IPC.AUDIOBOOK_GET_STATE,
    async (): Promise<AudiobookState | null> => audiobookState
  );
}
