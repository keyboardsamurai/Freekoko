import type { Segment, TextRange } from '../types';
import type { ChunkTiming } from './assembleFloat32WithSilence';

/** One stream frame as `POST /tts/plan` describes it. */
export interface PlanChunk extends TextRange {
  index: number;
  /** Set on pauses, which speak no text. */
  pauseMs?: number;
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

const words = (list: string) => new Set(list.split(' '));
/** Case-sensitive, or "He sat." would be a Saturday. */
const ABBREVIATIONS = words(
  'Dr Mr Mrs Ms Prof St Hr Fr vs bzw ca Nr Abs Bd z.B d.h u.a e.g i.e ' +
    'Jan Feb Apr Aug Sep Sept Oct Okt Nov Dec Dez Mon Tue Tues Wed Thu Thur Thurs Fri'
);
/** Also ordinary words, or common at the end of a sentence. */
const BEFORE_DIGIT = words('No Art Vol Fig Mar Jun Jul Sat Sun Mo Di Mi Do Sa So a.m p.m A.M P.M');
const BEFORE_LOWERCASE = words('etc usw a.m p.m A.M P.M');

/** "am 3.", "des 19.", "ihren 40."; not "I am 42." */
const GERMAN_ORDINAL =
  /(?<!\bI )\b(?:am|im|zum|zur|vom|beim|ab|bis|seit|de[mnrs]|die|das|(?:[ms]?ein|dein|ihr|unser)e?[mnrs]?)\s+\d{1,2}\.$/i;
const AFTER_ORDINAL =
  /^(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jahrhundert|Jahrestag|Geburtstag|Weltkrieg)/;

const MAX_MERGED_CHARS = 300;

const isShort = (text: string) => (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3;

/**
 * Whether the sentence goes on after `text`, where `Intl.Segmenter` split it.
 * A number with a full stop is an ordinal only if a German article, preposition
 * or possessive precedes it, or a month or the like follows: "Am 3. Mai", but
 * "He was 42. Then he left." In doubt this merges: a fragment is worse.
 */
function continues(text: string, next: string): boolean {
  if (isShort(text)) return true;
  if (!text.endsWith('.')) return false;
  const tail = text.slice(-30);
  const following = next.replace(/^[^\p{L}\p{N}]+/u, '');
  if (/(?<!\d)\d{1,2}\.$/.test(tail)) {
    return /^\p{L}/u.test(following) && (GERMAN_ORDINAL.test(tail) || AFTER_ORDINAL.test(following));
  }
  const word = /(?:\p{L}+\.)+$/u.exec(tail)?.[0].slice(0, -1);
  if (!word) return false;
  if (BEFORE_DIGIT.has(word) && /^\p{N}/u.test(following)) return true;
  if (BEFORE_LOWERCASE.has(word) && /^\p{Ll}/u.test(following)) return true;
  if (/^[ap]\.m$/i.test(word)) return false;
  if (ABBREVIATIONS.has(word) || ABBREVIATIONS.has(word.toLowerCase())) return true;
  // Initials and "z. B.", but not "So do I."
  return /(?:^|\.)\p{L}$/u.test(word) && !/\p{Ll} I\.$/u.test(tail);
}

/** Sentence ranges in `source`, the whitespace after each included. */
function sentenceRanges(source: string): TextRange[] {
  const ranges: TextRange[] = [];
  const textOf = ({ start, end }: TextRange) => source.slice(start, end).trim();
  const blankLineAfter = (a: TextRange, b: TextRange) => {
    const before = source.slice(a.start, b.start);
    return before.slice(before.trimEnd().length).split('\n').length > 2;
  };
  const merges = (a: TextRange, b: TextRange) =>
    !blankLineAfter(a, b) &&
    // A bare "Prof." joins even a very long sentence.
    (textOf({ start: a.start, end: b.end }).length <= MAX_MERGED_CHARS || textOf(a).length < 20);

  for (const { segment, index } of sentences.segment(source)) {
    if (!segment.trim()) continue;
    const range = { start: index, end: index + segment.length };
    const last = ranges.at(-1);
    if (last && continues(textOf(last), segment) && merges(last, range)) last.end = range.end;
    else ranges.push(range);
  }
  // Nothing follows the last one, so it joins the one before.
  const [previous, last] = ranges.slice(-2);
  if (last && isShort(textOf(last)) && merges(previous, last)) {
    previous.end = last.end;
    ranges.pop();
  }
  return ranges;
}

/**
 * The sentences of one chunk. They share the chunk's time in proportion to
 * their UTF-16 length; ranges leave out the whitespace around each sentence.
 */
export function chunkSegments(text: string, chunk: PlanChunk, { t0, t1 }: ChunkTiming): Segment[] {
  if (chunk.pauseMs !== undefined) return [];
  const source = text.slice(chunk.start, chunk.end);
  const timeAt = (offset: number) => t0 + ((t1 - t0) * offset) / source.length;

  return sentenceRanges(source).map((range) => {
    const sentence = source.slice(range.start, range.end);
    const spoken = sentence.trim();
    const start = chunk.start + range.start + sentence.indexOf(spoken);
    return { start, end: start + spoken.length, t0: timeAt(range.start), t1: timeAt(range.end) };
  });
}
