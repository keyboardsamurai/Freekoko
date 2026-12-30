import type { LogEntry } from './types';

// Small zero-dependency formatting helpers. Intentionally NOT pulling in
// date-fns or Intl.RelativeTimeFormat — we only need a handful of
// buckets and a consistent output. Duplicating a shared utility here
// keeps the component tree free of circular deps with P3-owned files.

export function formatRelativeTime(ts: string | number | Date, now: Date = new Date()): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const diffMs = now.getTime() - d.getTime();
  const future = diffMs < 0;
  const absMs = Math.abs(diffMs);
  const s = Math.round(absMs / 1000);

  const bucket = (value: number, singular: string, plural: string) => {
    const label = `${value} ${value === 1 ? singular : plural}`;
    return future ? `in ${label}` : `${label} ago`;
  };

  if (s < 5) return 'just now';
  if (s < 60) return bucket(s, 'second', 'seconds');
  const m = Math.round(s / 60);
  if (m < 60) return bucket(m, 'minute', 'minutes');
  const h = Math.round(m / 60);
  if (h < 24) return bucket(h, 'hour', 'hours');
  const days = Math.round(h / 24);
  if (days < 30) return bucket(days, 'day', 'days');
  const months = Math.round(days / 30);
  if (months < 12) return bucket(months, 'month', 'months');
  const years = Math.round(months / 12);
  return bucket(years, 'year', 'years');
}

export function formatAbsoluteTime(ts: string | number | Date): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString();
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  // Rounds down, like the player's total time.
  const totalSec = Math.floor(ms / 1000);
  const mm = Math.floor(totalSec / 60);
  const ss = totalSec % 60;
  return `${mm}:${ss.toString().padStart(2, '0')}`;
}

/** "1.0", "1.25". */
export const formatSpeed = (speed: number): string => speed.toFixed(2).replace(/0$/, '');

/** The pause markup of the sidecar's `SpeechPlan`; without a unit, seconds. */
const PAUSE = /\[pause\s{1,20}(\d{1,20}(?:\.\d{1,20})?)(?:\s{0,20}(ms|s))?\]/gi;

const pauseSeconds = (amount: string, unit?: string) =>
  Number(amount) / (unit?.toLowerCase() === 'ms' ? 1000 : 1);

/** Whether a "[pause …]" would be cut to the allowed length, or read out. */
export function hasBadPause(text: string): boolean {
  let bad = false;
  const rest = text.replace(PAUSE, (_, amount: string, unit?: string) => {
    const seconds = pauseSeconds(amount, unit);
    bad ||= seconds < 0.1 || seconds > 10;
    return '';
  });
  return bad || /\[pause(?![a-z])[^\]\n]{0,60}\]/i.test(rest);
}

/** "About 10 s of audio", at 150 words a minute plus the pauses; empty without
 * words. */
export function formatSpeechEstimate(text: string, speed: number): string {
  let pauses = 0;
  const spoken = text.replace(PAUSE, (_, amount: string, unit?: string) => {
    pauses += Math.min(10, Math.max(0.1, pauseSeconds(amount, unit)));
    return ' ';
  });
  const words = spoken.match(/\S+/g)?.length ?? 0;
  if (words === 0) return '';
  const seconds = words / 2.5 / speed + pauses;
  const rounded = Math.max(5, Math.round(seconds / 5) * 5);
  const minutes = Math.round(seconds / 60);
  let length = `${Math.round(seconds / 1800) / 2} h`;
  if (rounded < 60) length = `${rounded} s`;
  else if (minutes < 60) length = `${minutes} min`;
  return `About ${length} of audio`;
}

export function truncate(text: string, max = 120): string {
  if (!text) return '';
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + '…';
}

// --- Log lines ---------------------------------------------------------

/** Local "HH:mm:ss.SSS"; an unreadable timestamp is returned as it came. */
export function formatLogTime(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function formatUtcTime(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString();
}

export const logMessage = (entry: LogEntry): string => entry.msg ?? entry.message ?? '';

const LOG_COLUMNS = new Set(['ts', 'level', 'msg', 'event', 'message']);

/** Everything in the entry that has no column of its own. */
export function logFields(entry: LogEntry): [name: string, value: string][] {
  return Object.entries(entry)
    .filter(([name]) => !LOG_COLUMNS.has(name))
    .map(([name, v]) => [name, typeof v === 'string' ? v : (JSON.stringify(v) ?? 'null')]);
}

/** The whole entry on one line, for the clipboard. */
export function formatLogLine(entry: LogEntry): string {
  return [
    formatUtcTime(entry.ts),
    entry.level.toUpperCase(),
    entry.event,
    logMessage(entry),
    ...logFields(entry).map(([name, value]) => `${name}=${value}`),
  ]
    .filter(Boolean)
    .join(' ');
}
