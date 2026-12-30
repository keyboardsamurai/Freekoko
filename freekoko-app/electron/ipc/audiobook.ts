import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { constants, existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dialog, ipcMain } from 'electron';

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
import { SidecarHttpError, fetchHealth, fetchTTSStream } from '../sidecar/SidecarClient';
import { encodeWav } from '../history/wavEncode';
import { assembleFloat32WithSilence } from '../audio/assembleFloat32WithSilence';
import log from '../log';
import { trackWork } from '../runningWork';
import type { SidecarSupervisor } from '../sidecar/SidecarSupervisor';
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

const SERVER_POLL_MS = 500;
/** Other models load after the server says that it runs. */
const MODEL_LOAD_MS = 60_000;
/** Servers one chapter may lose before it counts as the cause. */
const MAX_SERVER_LOSSES = 3;

/**
 * Waits for the supervisor to bring the server back, with `model` loaded.
 * Resolves with its port, or with null if it won't come back by itself:
 * the user stopped it, or the supervisor has given up.
 */
export async function serverBack(
  supervisor: Pick<SidecarSupervisor, 'status'>,
  model: string,
  signal: AbortSignal
): Promise<number | null> {
  let answeredAt: number | undefined;
  while (!signal.aborted) {
    const { state, port, gaveUp } = supervisor.status();
    if (state === 'running') {
      // The supervisor may not have noticed yet that this server is gone.
      const health = await fetchHealth(port).catch((err) =>
        connectionErrorCode(err) ? null : undefined
      );
      if (health !== null) {
        answeredAt ??= Date.now();
        const loading = health?.models?.some((m) => m.id === model && !m.loaded);
        if (!loading || Date.now() - answeredAt > MODEL_LOAD_MS) return port;
      }
      // `stopping` is also the beginning of a restart.
    } else if (state === 'crashed' ? gaveUp : state !== 'starting' && state !== 'stopping') {
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, SERVER_POLL_MS));
  }
  return null;
}

/** `work`, or null as soon as `signal` is aborted. */
const unlessAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T | null> =>
  Promise.race([
    work,
    new Promise<null>((resolve) => {
      if (signal.aborted) resolve(null);
      signal.addEventListener('abort', () => resolve(null), { once: true });
    }),
  ]);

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

/** Parts before the time left is estimated: the first ones can be slow. */
const MIN_PARTS_TIMED = 3;
/** Longer than any part takes: the Mac was asleep in between. */
const MAX_PART_MS = 60_000;

const MAX_TITLE_CHARS = 200;
/** Leaves room for ` 999.m4b` or `9999_….wav.tmp` within the file system's 255 bytes. */
const MAX_NAME_BYTES = 240;

/** A title as (part of) a file name; may be empty. */
function fileSafe(title: string): string {
  const name = [...title.replace(/[/\\:\p{Cc}]+/gu, '-').replace(/^[.\s]+/, '').trim()];
  while (Buffer.byteLength(name.join('')) > MAX_NAME_BYTES) name.pop();
  return name.join('').trim();
}

const bookName = (title: string): string => fileSafe(title) || 'Audiobook';

const bookFileName = (title: string, copy: number): string =>
  `${bookName(title)}${copy > 1 ? ` ${copy}` : ''}.m4b`;

/**
 * Where each chapter's WAV goes, relative to the output folder. The WAVs of an
 * M4B are only there to resume from, so they get a folder of their own.
 */
export function chapterOutNames({ files, titles, book }: Pick<AudiobookJob, 'files' | 'titles' | 'book'>): string[] {
  const folder = book ? `${bookName(book.title)} chapters/` : '';
  return files.map((src, i) => {
    const name = fileSafe(titles?.[i] ?? '') || fileSafe(audiobookBaseName(src)) || 'chapter';
    return `${folder}${String(i + 1).padStart(3, '0')}_${name}.wav`;
  });
}

const MANIFEST_NAME = '.freekoko-audiobook.json';

const hashOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

interface OutputEntry {
  /** Of the text and everything else that decides how it sounds. */
  hash: string;
  /** Hash of the text file's path: tells a renamed chapter from another book's. */
  source?: string;
}

/** The file system ignores case and Unicode form, so the lookup has to as well. */
const fold = (name: string): string => name.normalize('NFC').toLowerCase();

/** The manifest lies in the user's folder: it must not point out of it. */
const isOutputName = (name: string): boolean =>
  /^(?:[^/\0]+\/)?[^/\0]+$/.test(name) && !name.split('/').some((part) => /^\.\.?$/.test(part));

/**
 * What each audio file in an output folder was made from, by its path in there.
 * A file that is not listed (made by an older version, or the manifest is gone)
 * can hold anything, so it never counts as this job's: speaking a chapter again
 * only costs time, while reusing a stranger's puts wrong audio in the book.
 */
class OutputManifest {
  private readonly entries = new Map<string, OutputEntry & { name: string }>();

  private constructor(private readonly dir: string) {}

  static async load(dir: string): Promise<OutputManifest> {
    const manifest = new OutputManifest(dir);
    let stored: unknown;
    try {
      stored = JSON.parse(await readFile(path.join(dir, MANIFEST_NAME), 'utf8'));
    } catch {
      /* missing or corrupt: nothing is known */
    }
    for (const [name, value] of Object.entries(stored ?? {})) {
      const { hash, source } = typeof value === 'string' ? { hash: value } : (value ?? {});
      if (typeof hash !== 'string' || !isOutputName(name)) continue;
      manifest.set(name, { hash, ...(typeof source === 'string' && { source }) });
    }
    return manifest;
  }

  /** Whether `name` exists and was made from what `hash` stands for. */
  matches(name: string, hash: string): boolean {
    return this.entries.get(fold(name))?.name === name && this.has(name, hash);
  }

  private has(name: string, hash: string): boolean {
    return this.entries.get(fold(name))?.hash === hash && isFile(path.join(this.dir, name));
  }

  /** The existing files with this content. */
  find(hash: string): (OutputEntry & { name: string })[] {
    return [...this.entries.values()].filter((e) => e.hash === hash && this.has(e.name, hash));
  }

  /** Whether this folder of the output also has finished files of other texts. */
  hasOthers(folder: string, sources: Set<string | undefined>): boolean {
    return [...this.entries.values()].some(
      (e) =>
        e.source !== undefined &&
        !sources.has(e.source) &&
        fold(path.dirname(e.name)) === fold(folder) &&
        isFile(path.join(this.dir, e.name))
    );
  }

  set(name: string, entry: OutputEntry): void {
    this.entries.set(fold(name), { ...entry, name });
  }

  delete(name: string): void {
    this.entries.delete(fold(name));
  }

  /** Before `name` is replaced: a crash must not leave its old hash on new audio. */
  async forget(name: string): Promise<void> {
    if (!this.entries.has(fold(name))) return;
    this.delete(name);
    await this.save();
  }

  /** Once `name` is complete. Failing only costs making the file again. */
  async record(name: string, entry: OutputEntry): Promise<void> {
    this.set(name, entry);
    await this.save().catch((err) => log.warn('audiobook manifest not saved', err));
  }

  async save(): Promise<void> {
    const file = path.join(this.dir, MANIFEST_NAME);
    const stored = Object.fromEntries(
      [...this.entries.values()].map(({ name, ...entry }) => [name, entry])
    );
    await writeFile(`${file}.tmp`, JSON.stringify(stored, null, 2));
    await rename(`${file}.tmp`, file);
  }
}

/** Finished audio that belongs under another name now. */
interface Adoption {
  from: string;
  to: string;
  entry: OutputEntry;
  /** `from` may be someone else's, so it stays. */
  copy: boolean;
}

/**
 * Compares the output folder with the job, without changing anything: which
 * finished chapters only need another name, and which files of the user's
 * would be lost.
 */
function planOutputs(
  manifest: OutputManifest,
  outDir: string,
  names: string[],
  entries: (OutputEntry | undefined)[]
): { adoptions: Adoption[]; replaces: string[] } {
  const inPlace = (i: number): boolean => !!entries[i] && manifest.matches(names[i], entries[i].hash);
  const taken = new Set(names.filter((_, i) => inPlace(i)));
  const slots = new Set(names.map(fold));
  const sources = new Set(entries.map((e) => e?.source));
  const adoptions: Adoption[] = [];
  for (const [i, entry] of entries.entries()) {
    // A folder in the way can't be replaced; the chapter will fail.
    if (!entry || inPlace(i) || isDirectory(path.join(outDir, names[i]))) continue;
    const found = manifest.find(entry.hash);
    // Moved only within the separate files, or from one book's folder to the
    // next: files made for the user stay when an M4B is made from them.
    const own = found.find(
      (f) =>
        f.source === entry.source &&
        !taken.has(f.name) &&
        f.name.includes('/') === names[i].includes('/')
    );
    if (own) taken.add(own.name);
    const from = own ?? found[0];
    // Another list that shares the folder and this text keeps its file, except
    // where this job needs the name.
    const shared =
      own && !slots.has(fold(own.name)) && manifest.hasOthers(path.dirname(own.name), sources);
    if (from) adoptions.push({ from: from.name, to: names[i], entry, copy: !own || !!shared });
  }
  const vacated = new Set(adoptions.filter((a) => !a.copy).map((a) => fold(a.from)));
  const replaces = names.filter(
    (name, i) =>
      entries[i] && !inPlace(i) && !vacated.has(fold(name)) && isFile(path.join(outDir, name))
  );
  return { adoptions, replaces };
}

/**
 * Carries out the adoptions, by way of temporary names because chapters can
 * trade places. At every step the manifest lists each file where it is, and
 * never under a hash that isn't its own, so a crash costs nothing.
 */
async function adoptOutputs(
  manifest: OutputManifest,
  outDir: string,
  adoptions: Adoption[]
): Promise<void> {
  if (!adoptions.length) return;
  const at = (name: string): string => path.join(outDir, name);
  const steps = adoptions.map((a) => ({
    ...a,
    temp: path.join(path.dirname(a.to), `.${randomUUID()}.tmp`),
  }));
  const moves = steps.filter((s) => !s.copy);

  for (const s of steps) {
    if (s.copy) await copyFile(at(s.from), at(s.temp), constants.COPYFILE_FICLONE);
  }
  for (const s of steps) manifest.set(s.temp, s.entry);
  await manifest.save();
  for (const s of moves) await rename(at(s.from), at(s.temp));
  for (const s of steps) await rm(at(s.to), { force: true });
  for (const s of moves) manifest.delete(s.from);
  for (const s of steps) manifest.set(s.to, s.entry);
  await manifest.save();
  for (const s of steps) await rename(at(s.temp), at(s.to));
  for (const s of steps) manifest.delete(s.temp);
  await manifest.save();

  // A book that was renamed leaves an empty folder.
  for (const dir of new Set(moves.map((s) => path.dirname(s.from)))) {
    if (dir !== '.') await rmdir(at(dir)).catch(() => undefined);
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false; // missing, unreadable, or not a valid path
  }
}

const isDirectory = (file: string): boolean =>
  statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;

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

class ServerLostError extends Error {
  constructor(readonly code: 'sidecar_unreachable' | 'chapter_stops_server') {
    super(code);
  }
}

/** Events are only ever built from the state, so the two cannot disagree. */
function audiobookProgress(state: AudiobookState, names: string[]): AudiobookProgressEvent {
  const { fileIndex, total, chunkIndex, chunkTotal } = state;
  const file = state.files[fileIndex];
  return {
    fileIndex,
    total,
    status: PROGRESS_STATUS[file.status],
    file: path.basename(names[fileIndex]),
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
 * Resume: a chapter whose audio exists and was made from the same text and
 * options, says the folder's `OutputManifest`, is skipped, so re-running the
 * same job after a crash/cancel picks up where it left off. The audio is found
 * by its hash and gets the name the chapter has now, so renaming or moving a
 * chapter doesn't mean speaking it again. If other files are in the way and
 * `job.replace` doesn't list them all, nothing is done and `replaces` names them.
 * A chapter fails if its text is no longer the one that was planned for, or if a
 * file the user was not asked about has taken its name since.
 * When the server goes away, the job waits for `serverBack` and starts that
 * chapter again; one that loses the server `MAX_SERVER_LOSSES` times fails. A
 * server that doesn't come back, or whose model isn't loaded, ends the job; the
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
  /** Resolves with the port once a lost server is back, or with null if it won't be. */
  serverBack?: (model: string, signal: AbortSignal) => Promise<number | null>;
  onProgress: (e: AudiobookProgressEvent) => void;
}): Promise<{
  written: number;
  skipped: number;
  cancelled: boolean;
  /** Set when the job stopped because no further file could succeed. */
  error?: IpcError;
  /** The job did not start: it needs the user's word to replace these files. */
  replaces?: string[];
}> {
  const { job, binary = '', signal, serverBack, onProgress } = args;
  let { port } = args;
  const { files, outDir, model, voice, speed, params, pronunciations, titles, book } = job;
  const synthesis = { model, voice, speed, params };
  let written = 0;
  let skipped = 0;
  let error: IpcError | undefined;
  let bookCancelled = false;
  const names = chapterOutNames(job);
  const entryFor = (src: string, text: string): OutputEntry => ({
    hash: hashOf([
      text,
      model ?? DEFAULT_MODEL,
      voice,
      speed,
      Object.entries(params ?? {}).sort(),
      pronunciations ?? [],
    ]),
    source: hashOf(src),
  });
  /** What every finished chapter was made from. */
  const hashes: string[] = [];
  /** Length of each text, and of what this run still has to speak of it. */
  const chars: number[] = [];
  let todo: number[] = [];
  let entries: (OutputEntry | undefined)[] = [];

  let manifest: OutputManifest;
  try {
    if (!(await stat(outDir)).isDirectory()) throw new Error('The output folder is not a folder.');
    manifest = await OutputManifest.load(outDir);
    entries = [];
    for (const src of files) {
      // Files that can't be read fail below, one by one.
      const text = signal.aborted ? '' : await readFile(src, 'utf8').catch(() => '');
      chars.push(text.length);
      entries.push(text.trim() ? entryFor(src, text) : undefined);
    }
    if (signal.aborted) return { written, skipped, cancelled: true };
    const { adoptions, replaces } = planOutputs(manifest, outDir, names, entries);
    if (replaces.some((name) => !job.replace?.includes(name))) {
      return { written, skipped, cancelled: false, replaces };
    }
    if (book) await mkdir(path.join(outDir, path.dirname(names[0])), { recursive: true });
    await adoptOutputs(manifest, outDir, adoptions);
    todo = entries.map((e, i) => (e && !manifest.matches(names[i], e.hash) ? chars[i] : 0));
  } catch (err) {
    log.error('audiobook output folder unusable', err);
    return {
      written,
      skipped,
      cancelled: false,
      error: {
        error: 'folder_unavailable',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }

  const state: AudiobookState = {
    ...synthesis,
    model: job.model ?? DEFAULT_MODEL,
    running: true,
    files: files.map((p, i) => ({ path: p, status: 'waiting', chars: chars[i] })),
    outDir,
    fileIndex: 0,
    total: files.length,
    ...(book && { wantsBook: true }),
  };
  const update = (
    status: AudiobookFileStatus,
    detail?: Pick<AudiobookFileState, 'message' | 'code' | 'durationSeconds'>
  ): void => {
    Object.assign(state.files[state.fileIndex], { status }, detail);
    if (status !== 'converting') {
      delete state.chunkIndex;
      delete state.chunkTotal;
    }
    onProgress(audiobookProgress(state, names));
  };

  let spokenChars = 0;
  let spokenMs = 0;
  let partsTimed = 0;
  const timePart = (i: number, part: number, parts: number, ms: number): void => {
    spokenChars += todo[i] / parts;
    spokenMs += Math.min(ms, MAX_PART_MS);
    if (++partsTimed < MIN_PARTS_TIMED || !spokenChars) return;
    const later = todo.slice(i + 1).reduce((sum, n) => sum + n, 0);
    const left = later + todo[i] * (1 - (part + 1) / parts);
    state.secondsLeft = ((left / spokenChars) * spokenMs) / 1000;
  };

  for (let i = 0; i < files.length; i++) {
    if (signal.aborted) break;
    state.fileIndex = i;
    const src = files[i];
    const outName = names[i];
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

    const entry = entryFor(src, text);
    hashes[i] = entry.hash;
    if (manifest.matches(outName, entry.hash)) {
      skipped++;
      update('skipped');
      continue;
    }

    const planned = entries[i];
    if (planned && planned.hash !== entry.hash) {
      update('failed', { code: 'chapter_changed', message: 'The text has changed.' });
      continue;
    }
    // Only what was there at the start could be asked about.
    const inTheWay = (): boolean =>
      existsSync(outPath) && !(job.replace?.includes(outName) && isFile(outPath));
    const failInTheWay = (): void =>
      update('failed', { code: 'chapter_in_the_way', message: 'Another file has this name.' });
    if (inTheWay()) {
      failInTheWay();
      continue;
    }

    const speak = (): ReturnType<typeof fetchTTSStream> => {
      let partStart = performance.now();
      return fetchTTSStream(
        port,
        { text, ...synthesis, ...(pronunciations && { pronunciations }) },
        (frame) => {
          state.chunkIndex = frame.chunkIndex;
          state.chunkTotal = frame.totalChunks;
          const now = performance.now();
          timePart(i, frame.chunkIndex, frame.totalChunks, now - partStart);
          partStart = now;
          update('converting');
        },
        signal
      );
    };
    /** Speaks the chapter, again from its start after each server that is lost. */
    const speakThroughLosses = async (): ReturnType<typeof fetchTTSStream> => {
      for (let losses = 1; ; losses++) {
        try {
          return await speak();
        } catch (err) {
          if (signal.aborted || !(await isServerUnavailable(port, err))) throw err;
          if (losses === MAX_SERVER_LOSSES) throw new ServerLostError('chapter_stops_server');
          log.warn('audiobook: the server is gone, waiting for it', err);
          state.waitingForServer = true;
          delete state.chunkIndex;
          delete state.chunkTotal;
          delete state.secondsLeft;
          update('converting');
          const back = serverBack && (await unlessAborted(serverBack(state.model, signal), signal));
          delete state.waitingForServer;
          if (!back) throw new ServerLostError('sidecar_unreachable');
          port = back;
          update('converting');
        }
      }
    };

    try {
      const result = await speakThroughLosses();
      if (signal.aborted) break;

      const chunks = result.chunks.filter(
        (c): c is Uint8Array => c instanceof Uint8Array
      );
      const sampleRate = result.sampleRate || DEFAULT_SAMPLE_RATE;
      const float32 = assembleFloat32WithSilence(chunks, sampleRate);
      const wav = encodeWav(float32, sampleRate);
      const tmp = `${outPath}.tmp`;
      await writeFile(tmp, wav);
      if (inTheWay()) {
        await rm(tmp, { force: true });
        failInTheWay();
        continue;
      }
      await manifest.forget(outName);
      await rename(tmp, outPath);
      await manifest.record(outName, entry);
      written++;
      update('done', { durationSeconds: float32.length / sampleRate });
    } catch (err) {
      if (signal.aborted) break;
      log.error(`audiobook chapter ${i + 1} failed`, err);
      if (err instanceof ServerLostError) {
        if (err.code === 'chapter_stops_server') {
          update('failed', { code: err.code, message: 'The server quit at this chapter each time.' });
          continue;
        }
        error = {
          error: err.code,
          message:
            'Stopped because the server became unavailable. When it runs again, click Convert to go on.',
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
      update('failed', {
        message: wrapped.message ?? wrapped.error,
        ...(err instanceof SidecarHttpError && { code: wrapped.error }),
      });
    }
  }

  delete state.secondsLeft;
  const isComplete = state.files.every((f) => f.status === 'done' || f.status === 'skipped');
  if (book && isComplete && !signal.aborted) {
    const bookHash = hashOf(hashes);
    let copy = 1;
    let bookFile = bookFileName(book.title, copy);
    while (existsSync(path.join(outDir, bookFile)) && !manifest.matches(bookFile, bookHash)) {
      bookFile = bookFileName(book.title, ++copy);
    }
    const output = path.join(outDir, bookFile);
    state.book = { status: 'encoding' };
    onProgress(audiobookProgress(state, names));
    try {
      await runEncode(
        {
          output,
          format: 'm4b',
          ...book,
          inputs: files.map((src, i) => ({
            path: path.join(outDir, names[i]),
            title: titles?.[i].trim() || audiobookBaseName(src),
          })),
        },
        { binary, signal, wait: true }
      );
      await manifest.record(bookFile, { hash: bookHash });
      state.book = { status: 'done', path: output };
    } catch (err) {
      bookCancelled = err instanceof EncodeError && err.code === 'export_canceled';
      if (signal.aborted || bookCancelled) {
        delete state.book;
      } else {
        log.error('audiobook book encode failed', err);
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
      const replace = Array.isArray(arg?.replace) ? arg.replace.map(String) : undefined;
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
        const { written, skipped, cancelled, error, replaces } = await trackWork('audiobook', () =>
          runAudiobookJob({
            port: status.port,
            job: { files, outDir, replace, ...bookOptions, ...synthesisOptions(arg, settings) },
            binary: bookOptions.book && supervisor.resolveBinary(),
            signal: ctrl.signal,
            serverBack: (model, signal) => serverBack(supervisor, model, signal),
            onProgress: (e) => {
              audiobookState = e.state;
              broadcast(IPC.ON_AUDIOBOOK_PROGRESS, e);
            },
          })
        );
        if (error) return error;
        return { ok: true, cancelled, written, skipped, ...(replaces && { replaces }) };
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
