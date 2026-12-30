import type { Pronunciation } from '@shared/types';
import { parseVoiceRef } from '@shared/voiceRef';
import { parseBlend } from './blend';
import { truncate } from './format';
import type { ParamValue, TtsRequest, VoiceRef } from './types';
import {
  effectiveParams,
  resolveDefaultVoice,
  resolveVoice,
  type DefaultVoice,
  type VoiceCatalog,
} from './voiceCatalog';

export const MAX_BLOCKS = 500;
/** `tts:generate` refuses longer texts. */
export const MAX_BLOCK_CHARS = 8000;
export const MAX_NAME_CHARS = 30;
export const DEFAULT_SPEAKER = 'Narrator';

export interface StudioBlock {
  id: string;
  speaker: string;
  text: string;
  params?: Record<string, ParamValue>;
  /** The history item with the block's recording, and what it was made from. */
  audio?: { itemId: string; key: string };
}

export interface CastEntry {
  name: string;
  voice: VoiceRef;
}

// --- Script text ---------------------------------------------------------

/** "Name: line" or "Name (whispering): line", the name in Markdown emphasis or
 * not. A name has a letter, so that a number or a time isn't one; the space
 * after the colon rules out URLs. "He said: no" does read as a speaker; only the
 * user can tell. Never put two parts that match the same characters next to each
 * other: a long run of them would take quadratic time. */
const SPEAKER_LINE = new RegExp(
  String.raw`^(?=[^:(]*\p{L})[*_]*([\p{L}\p{N}][\p{L}\p{M}\p{N} _&.\-'’]{0,${MAX_NAME_CHARS - 1}})[*_ ]*(?:\([^)]*\)[*_\s]*)?:[*_]*(?:\s+(.*))?$`,
  'su'
);

function readSpeaker(line: string): { speaker: string; text: string } | null {
  const match = SPEAKER_LINE.exec(line.trimStart());
  return match && { speaker: match[1]!.replace(/[_ ]+$/, ''), text: match[2] ?? '' };
}

const linesOf = (script: string) => script.split(/\r\n?|\n/);

/** Names that differ only in case are one speaker. */
const speakerKey = (name: string) => name.trim().toLowerCase();
export const sameSpeaker = (a: string, b: string): boolean => speakerKey(a) === speakerKey(b);

export interface FoundSpeaker {
  /** The most common spelling. */
  name: string;
  lines: number;
  /** More likely the start of a sentence, like "He said": it occurs once, and a
   * word after the first is in lower case. */
  phrase: boolean;
}

/** Whoever `parseScript` takes for a speaker, with the number of their lines. */
export function detectSpeakers(script: string): FoundSpeaker[] {
  const found = new Map<string, Map<string, number>>();
  for (const line of linesOf(script)) {
    const name = readSpeaker(line)?.speaker;
    if (!name) continue;
    const spellings = found.get(speakerKey(name)) ?? new Map<string, number>();
    found.set(speakerKey(name), spellings.set(name, (spellings.get(name) ?? 0) + 1));
  }
  return [...found.values()].map((spellings) => {
    const [name] = [...spellings].reduce((best, next) => (next[1] > best[1] ? next : best));
    const lines = [...spellings.values()].reduce((sum, n) => sum + n, 0);
    return { name, lines, phrase: lines === 1 && /\s\p{Ll}/u.test(name) };
  });
}

/** Pieces short enough to generate, cut at the best break there is. */
export function splitLong(text: string): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_BLOCK_CHARS) {
    const head = rest.slice(0, MAX_BLOCK_CHARS);
    let cut = MAX_BLOCK_CHARS;
    for (const end of ['\n\n', '\n', '. ', ' ']) {
      const at = head.lastIndexOf(end);
      if (at > 0) {
        cut = at + end.length;
        break;
      }
    }
    // Not through the middle of an emoji.
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1]!)) cut--;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return rest ? [...pieces, rest] : pieces;
}

/** Reads a pasted script. A line without a name goes on with the block before
 * it, across blank lines too; blocks without text are dropped. A name in
 * `notSpeakers`, in any case, is ordinary text. */
export function parseScript(
  script: string,
  notSpeakers: ReadonlySet<string> = new Set()
): { speaker: string; text: string }[] {
  const ignored = new Set([...notSpeakers].map(speakerKey));
  const names = new Map(detectSpeakers(script).map(({ name }) => [speakerKey(name), name]));
  const blocks: { speaker: string; lines: string[] }[] = [];
  for (const line of linesOf(script)) {
    const said = readSpeaker(line);
    if (said && !ignored.has(speakerKey(said.speaker))) {
      blocks.push({ speaker: names.get(speakerKey(said.speaker))!, lines: [said.text] });
    } else if (blocks.length > 0) {
      blocks.at(-1)!.lines.push(line.trimEnd());
    } else if (line.trim()) {
      blocks.push({ speaker: DEFAULT_SPEAKER, lines: [line.trimEnd()] });
    }
  }
  return blocks.flatMap(({ speaker, lines }) =>
    splitLong(lines.join('\n').replace(/\n{3,}/g, '\n\n')).map((text) => ({ speaker, text }))
  );
}

/** The first words of the script, as a title. */
export const scriptTitle = (blocks: Pick<StudioBlock, 'text'>[]): string => {
  const text = blocks.find((b) => b.text.trim())?.text.trim().replace(/\s+/g, ' ') ?? '';
  return truncate(text.split(' ').slice(0, 6).join(' '), 60);
};

/** Every name once, in its first spelling. */
export function uniqueSpeakers(names: string[]): string[] {
  const first = new Map<string, string>();
  for (const name of names) {
    const key = speakerKey(name);
    if (key && !first.has(key)) first.set(key, name.trim());
  }
  return [...first.values()];
}

/** Every speaker once, in order of appearance. */
export const speakersOf = (blocks: Pick<StudioBlock, 'speaker'>[]): string[] =>
  uniqueSpeakers(blocks.map((b) => b.speaker));

// --- What a block sounds like ----------------------------------------------

/** What else decides how a block sounds. */
export interface StudioContext {
  cast: CastEntry[];
  catalog: VoiceCatalog;
  defaultVoice: VoiceRef;
  speed: number;
  /** The setting; the main process applies it to every request. */
  pronunciations: Pronunciation[];
}

/** A voice of the script on the running server, with a stand-in if it is
 * missing there. A blend that was edited or deleted since is still a voice. */
export const resolveScriptVoice = (
  catalog: VoiceCatalog,
  live: boolean,
  voice: VoiceRef | null
): DefaultVoice =>
  voice && parseBlend(parseVoiceRef(voice).voice)
    ? { ref: voice }
    : resolveDefaultVoice(catalog, live, voice);

export const voiceOf = (speaker: string, { cast, defaultVoice }: StudioContext): VoiceRef =>
  cast.find((c) => sameSpeaker(c.name, speaker))?.voice ?? defaultVoice;

/** The block's settings that its model has and that aren't at their default. A
 * model not known yet keeps them all, so a block doesn't look changed. */
export function blockParams(
  { params = {} }: Pick<StudioBlock, 'params'>,
  voice: VoiceRef,
  catalog: VoiceCatalog
): Record<string, ParamValue> {
  const { model } = resolveVoice(catalog, voice);
  if (!model) return params;
  const values = effectiveParams(model, params);
  return Object.fromEntries(
    model.params.filter((p) => values[p.id] !== p.default).map((p) => [p.id, values[p.id]!])
  );
}

/** cyrb53: 53 bits, plenty to tell two versions of a block apart. */
function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The same for two blocks exactly when they sound the same. */
export function blockKey(
  block: Pick<StudioBlock, 'text'>,
  voice: VoiceRef,
  speed: number,
  params: Record<string, ParamValue>,
  pronunciations: Pronunciation[] = []
): string {
  const text = block.text.trim();
  const sorted = Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1));
  // Only the words in this text, so that the others can change. Case counts, as
  // it does on the server. ponytail: a match inside a longer word, which the
  // server skips, only costs a needless "Changed".
  const words = pronunciations
    .filter(({ from }) => text.includes(from))
    .map(({ from, to }) => [from, to])
    .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
  return hash(JSON.stringify([text, voice, speed, sorted, ...(words.length ? [words] : [])]));
}

/** Whether the block needs generating: never done, changed, or recording gone. */
export const isStale = (
  { audio }: Pick<StudioBlock, 'audio'>,
  key: string,
  historyIds: ReadonlySet<string>
): boolean => !audio || audio.key !== key || !historyIds.has(audio.itemId);

/** The request for a block, and the key its recording gets. */
export function planBlock(
  block: StudioBlock,
  context: StudioContext
): { voice: VoiceRef; key: string; request: TtsRequest & { model: string } } {
  const voice = voiceOf(block.speaker, context);
  const params = blockParams(block, voice, context.catalog);
  const { speed, pronunciations } = context;
  return {
    voice,
    key: blockKey(block, voice, speed, params, pronunciations),
    request: { text: block.text.trim(), ...parseVoiceRef(voice), speed, params },
  };
}
