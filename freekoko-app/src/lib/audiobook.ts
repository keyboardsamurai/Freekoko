import { friendlyError } from './errors';
import { formatDuration } from './format';
import type { AudiobookFileState, AudiobookState } from './types';

/** Last path segment, tolerant of both separators. */
export const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

export const isTextFile = (name: string): boolean => /\.(txt|md)$/i.test(name);

/** Documents the main process splits into chapters. */
export const isBookFile = (name: string): boolean =>
  /\.(epub|pdf|docx?|rtf|html?|odt)$/i.test(name);

/** The main process refuses longer titles and authors. */
export const MAX_TITLE_CHARS = 200;

/** The name in `…/imports/<uuid>/NNN_<name>.txt`, where the main process puts
 * an imported book's chapters; `undefined` for any other file. */
const importedName = (path: string): string | undefined =>
  /\/imports\/[\da-f]{8}-[\da-f-]{27}\/\d{3,}_([^/]+)\.txt$/.exec(path)?.[1];

/** A chapter's title until the import or the user gives it one. */
export const defaultTitle = (path: string): string =>
  (importedName(path)?.replace(/-/g, ' ') ?? baseName(path).replace(/\.(txt|md)$/i, '')).slice(
    0,
    MAX_TITLE_CHARS
  );

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: string, b: string) => compare(baseName(a), baseName(b));

/** Adds files by natural name order, without duplicates. A book's order, or one
 * the user made by hand, is kept, with the new files after it. */
export function addFiles(files: string[], added: string[]): string[] {
  const fresh = [...new Set(added)].filter((f) => !files.includes(f)).sort(byName);
  const sorted = files.every(
    (f, i) => !importedName(f) && (i === 0 || byName(files[i - 1], f) <= 0)
  );
  return sorted ? [...files, ...fresh].sort(byName) : [...files, ...fresh];
}

/** Swaps a file with its neighbour; the same list if there is none. */
export function moveFile(files: string[], index: number, by: -1 | 1): string[] {
  const to = index + by;
  if (to < 0 || to >= files.length) return files;
  const next = [...files];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** A failed file's message as a sentence. The main process passes on whatever
 * the file system, the connection or the server said. */
function failureText(message = '', code?: string, model?: string): string {
  if (code) return friendlyError(code, model);
  if (message.startsWith('read failed')) return "The text file couldn't be read. It may have been moved or deleted.";
  if (/^E[A-Z]+:/.test(message)) return "The audio file couldn't be saved. Check the folder and the free disk space.";
  if (/^(terminated|fetch failed|other side closed|stream_)/.test(message)) {
    // The main process stops the job when the server is gone, so it was the text.
    return friendlyError('synthesis_failed');
  }
  // The main process's own sentences.
  return /^[A-Z][^:]*\.$/.test(message) ? message : friendlyError('');
}

const partText = ({ chunkIndex, chunkTotal }: AudiobookState): string =>
  chunkIndex !== undefined && chunkTotal ? ` · part ${chunkIndex + 1} of ${chunkTotal}` : '';

/** How much of the file being converted has arrived, 0 to 1. */
const partProgress = ({ chunkIndex, chunkTotal }: AudiobookState): number =>
  chunkIndex !== undefined && chunkTotal ? (chunkIndex + 1) / chunkTotal : 0;

export function fileStatusText(file: AudiobookFileState, job: AudiobookState | null): string {
  switch (file.status) {
    case 'waiting':
      return 'Waiting';
    case 'converting':
      if (job?.waitingForServer) return 'Waiting for the server…';
      return `Converting${job ? partText(job) : ''}`;
    case 'done':
      return `Done · ${formatDuration((file.durationSeconds ?? 0) * 1000)}`;
    case 'skipped':
      return 'Skipped · already converted';
    case 'failed':
      return `Failed: ${failureText(file.message, file.code, job?.model)}`;
  }
}

/** Files are converted in order, so the settled ones are the first ones. */
const settledCount = (job: AudiobookState): number =>
  job.files.filter((f) => f.status !== 'waiting' && f.status !== 'converting').length;

/** “about 25 min left”, rounded the more, the longer it takes. */
function timeLeft(seconds: number): string {
  if (seconds < 60) return 'less than a minute left';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const rounded = Math.round(minutes / 5) * 5;
  const rest = rounded % 60;
  return `about ${Math.floor(rounded / 60)} h${rest ? ` ${rest} min` : ''} left`;
}

export function jobProgressText(job: AudiobookState): string {
  if (job.book?.status === 'encoding') return 'Creating M4B…';
  const chapter = `Chapter ${job.fileIndex + 1} of ${job.total}`;
  if (job.waitingForServer) return `${chapter} · Waiting for the server…`;
  const left = job.secondsLeft === undefined ? '' : ` · ${timeLeft(job.secondsLeft)}`;
  return `${chapter}${partText(job)}${left}`;
}

/** 0 to 1, by the length of the texts: a title page is not a chapter's worth. */
export function jobProgress(job: AudiobookState): number {
  const sizes = job.files.map((f) => f.chars ?? 1);
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const settled = settledCount(job);
  const done = sum(sizes.slice(0, settled)) + (sizes[settled] ?? 0) * partProgress(job);
  return done / (sum(sizes) || 1);
}

export interface JobOutcome {
  text: string;
  /** What to offer next to it. A stopped job goes on with Convert, and says so. */
  action?: 'show' | 'retry';
}

/** Every file was converted, and the M4B made if one was asked for. */
export const isComplete = (job: AudiobookState): boolean =>
  !job.running &&
  job.files.every((f) => f.status === 'done' || f.status === 'skipped') &&
  (!job.wantsBook || job.book?.status === 'done');

/** “001_One.wav”, or “001_One.wav” and 2 more. */
const nameList = ([first, ...rest]: string[]): string =>
  `“${baseName(first)}”${rest.length ? ` and ${rest.length} more` : ''}`;

/** The question before a job replaces files that hold something else. */
export const replaceQuestion = (names: string[], outDir: string) => ({
  message: `Replace ${names.length} ${names.length === 1 ? 'file' : 'files'} in “${baseName(outDir)}”?`,
  detail: `${nameList(names)} ${names.length === 1 ? 'holds' : 'hold'} different audio, for example another book or another voice. Replaced audio can't be brought back.`,
  buttons: ['Choose Another Folder…', 'Replace'],
});

/** How a finished job went. Skipped files count as converted: they are. */
export function jobOutcome(job: AudiobookState): JobOutcome {
  const count = (status: AudiobookFileState['status']) =>
    job.files.filter((f) => f.status === status).length;
  const converted = count('done') + count('skipped');
  const failed = count('failed');
  const tally = `${converted} of ${job.total} converted.${failed ? ` ${failed} failed.` : ''}`;

  if (count('waiting')) {
    const last = job.files[job.fileIndex];
    const reason = (last.status === 'waiting' && last.message) || 'Stopped.';
    // The main process names the button itself where the server was the reason.
    const next = /Convert/.test(reason) ? '' : ' Click Convert to continue.';
    return { text: `${reason} ${tally}${next}` };
  }
  if (failed) {
    const reason = ` The M4B was not created because ${failed} ${failed === 1 ? 'chapter' : 'chapters'} failed.`;
    return { text: job.wantsBook ? `${converted} of ${job.total} converted.${reason}` : tally, action: 'retry' };
  }
  const text = `${converted} ${converted === 1 ? 'chapter' : 'chapters'} converted`;
  const { book } = job;
  if (book?.status === 'error') {
    // The audio files are skipped the next time, so only the M4B is made again.
    return {
      text: `${text}. The M4B couldn't be created. ${book.code ? friendlyError(book.code) : failureText(book.message)}`,
      action: 'retry',
    };
  }
  if (book?.path) return { text: `${text}. Saved “${baseName(book.path)}”.`, action: 'show' };
  return {
    text: `${text}. ${job.wantsBook ? 'The M4B was not created.' : `Saved in “${baseName(job.outDir)}”.`}`,
    action: 'show',
  };
}

/** What the live region says about the job: each settled chapter, then the end. */
export function jobAnnouncement(job: AudiobookState | null): string {
  if (!job) return '';
  if (!job.running) return jobOutcome(job).text;
  if (job.book || job.waitingForServer) return jobProgressText(job);
  const settled = settledCount(job);
  if (!settled) return '';
  const { status } = job.files[settled - 1];
  return `Chapter ${settled} of ${job.total} ${status === 'done' ? 'converted' : status}`;
}
