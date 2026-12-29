import { friendlyError } from './errors';
import { formatDuration } from './format';
import type { AudiobookFileState, AudiobookState } from './types';

/** Last path segment, tolerant of both separators. */
export const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

export const isTextFile = (name: string): boolean => /\.(txt|md)$/i.test(name);

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: string, b: string) => compare(baseName(a), baseName(b));

/** Adds files by natural name order, without duplicates. An order the user
 * made by hand is kept, with the new files after it. */
export function addFiles(files: string[], added: string[]): string[] {
  const fresh = [...new Set(added)].filter((f) => !files.includes(f)).sort(byName);
  const sorted = files.every((f, i) => i === 0 || byName(files[i - 1], f) <= 0);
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
function failureText(message = ''): string {
  if (message.startsWith('read failed')) return "The file couldn't be read.";
  if (/^E[A-Z]+:/.test(message)) return "The audio file couldn't be saved.";
  if (/^(terminated|fetch failed|other side closed|stream_)/.test(message)) {
    return friendlyError('tts_failed');
  }
  if (message === 'Text produced no usable chunks.') return friendlyError('text_unpronounceable');
  // The server's own sentences, but not "Engine error: …".
  return /^[A-Z][^:]*\.$/.test(message) ? message : friendlyError('');
}

const partText = ({ chunkIndex, chunkTotal }: AudiobookState): string =>
  chunkIndex !== undefined && chunkTotal ? ` · part ${chunkIndex + 1} of ${chunkTotal}` : '';

/** How much of the file being converted has arrived, 0 to 1. */
export const partProgress = ({ chunkIndex, chunkTotal }: AudiobookState): number =>
  chunkIndex !== undefined && chunkTotal ? (chunkIndex + 1) / chunkTotal : 0;

/** `job` is only needed for the parts of a converting file. */
export function fileStatusText(file: AudiobookFileState, job: AudiobookState | null): string {
  switch (file.status) {
    case 'waiting':
      return 'Waiting';
    case 'converting':
      return `Converting${job ? partText(job) : ''}`;
    case 'done':
      return `Done · ${formatDuration((file.durationSeconds ?? 0) * 1000)}`;
    case 'skipped':
      return 'Skipped · already converted';
    case 'failed':
      return `Failed: ${failureText(file.message)}`;
  }
}

/** Files are converted in order, so the settled ones are the first ones. */
const settledCount = (job: AudiobookState): number =>
  job.files.filter((f) => f.status !== 'waiting' && f.status !== 'converting').length;

export const jobProgressText = (job: AudiobookState): string =>
  `Chapter ${job.fileIndex + 1} of ${job.total}${partText(job)}`;

export const jobProgress = (job: AudiobookState): number =>
  (settledCount(job) + partProgress(job)) / job.total;

export interface JobOutcome {
  text: string;
  /** What to offer next to it. A stopped job is resumed with Convert. */
  action?: 'show' | 'retry';
}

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
    return { text: `${reason} ${tally}` };
  }
  if (failed) return { text: tally, action: 'retry' };
  return { text: `${converted} ${converted === 1 ? 'file' : 'files'} converted`, action: 'show' };
}

/** What the live region says about the job: each settled chapter, then the end. */
export function jobAnnouncement(job: AudiobookState | null): string {
  if (!job) return '';
  if (!job.running) return jobOutcome(job).text;
  const settled = settledCount(job);
  if (!settled) return '';
  const { status } = job.files[settled - 1];
  return `Chapter ${settled} of ${job.total} ${status === 'done' ? 'converted' : status}`;
}
