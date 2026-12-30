import type { Segment } from '../types';

/** Longer cues are broken into two lines. */
const MAX_LINE_CHARS = 84;
const MIN_CUE_MS = 100;

interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

/** One cue per segment with text, in order, never overlapping. */
function buildCues(text: string, segments: Segment[]): Cue[] {
  const cues: Cue[] = [];
  let previousEnd = 0;
  for (const { start, end, t0, t1 } of segments) {
    const spoken = text.slice(start, end).replace(/\s+/g, ' ').trim();
    if (!spoken) continue;
    const startMs = Math.max(Math.round(t0 * 1000), previousEnd);
    const endMs = Math.max(Math.round(t1 * 1000), startMs + MIN_CUE_MS);
    cues.push({ startMs, endMs, text: breakLine(spoken) });
    previousEnd = endMs;
  }
  return cues;
}

/** Breaks a long line at the space nearest its middle. */
function breakLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line;
  const middle = Math.floor(line.length / 2);
  const before = line.lastIndexOf(' ', middle);
  const after = line.indexOf(' ', middle);
  if (before < 0 && after < 0) return line;
  const at = after < 0 || (before >= 0 && middle - before <= after - middle) ? before : after;
  return `${line.slice(0, at)}\n${line.slice(at + 1)}`;
}

function timestamp(ms: number, decimalMark: ',' | '.'): string {
  const pad = (n: number, width = 2) => String(Math.floor(n)).padStart(width, '0');
  return (
    `${pad(ms / 3_600_000)}:${pad((ms / 60_000) % 60)}:${pad((ms / 1000) % 60)}` +
    `${decimalMark}${pad(ms % 1000, 3)}`
  );
}

function formatCues(cues: Cue[], decimalMark: ',' | '.'): string {
  return cues
    .map(
      ({ startMs, endMs, text }, i) =>
        `${i + 1}\n${timestamp(startMs, decimalMark)} --> ${timestamp(endMs, decimalMark)}\n${text}\n`
    )
    .join('\n');
}

export function toSrt(text: string, segments: Segment[]): string {
  return formatCues(buildCues(text, segments), ',');
}

export function toVtt(text: string, segments: Segment[]): string {
  // WebVTT reads `<`, `&` and `-->` in cue text as markup.
  const cues = buildCues(text, segments).map((cue) => ({
    ...cue,
    text: cue.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  }));
  return `WEBVTT\n\n${formatCues(cues, '.')}`;
}
