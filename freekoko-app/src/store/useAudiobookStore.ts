import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { MAX_TITLE_CHARS } from '../lib/audiobook';
import type { ParamValue, VoiceRef } from '../lib/types';
import { debouncedStorage, isRecord } from './storage';

export interface FileList {
  files: string[];
  outDir: string;
}

export type BookOutput = 'files' | 'm4b';

interface AudiobookListState {
  /** The list as edited here; null until then, when it is the job's. */
  list: FileList | null;
  /** What the rows show beyond the path, by path. */
  chapters: Record<string, { title: string; chars?: number }>;
  output: BookOutput;
  book: { title: string; author: string; cover: string };
  /** Titles, their order, author or cover were changed since a job last used them. */
  edited: boolean;
  /** How far the last conversion of this list came. Any change to the files
   * makes a finished list unfinished again. */
  lastRun: 'none' | 'unfinished' | 'finished';
  /** What the last conversion was made with; `sound` is a `soundKey`. */
  ranWith: { sound: string; output: BookOutput } | null;
  /** The book's own voice, speed and settings by model, taken from the app's
   * defaults when a list starts: those change with every use of Generate, and a
   * half-converted book must not. Null follows the defaults, for an empty list. */
  voice: VoiceRef | null;
  speed: number | null;
  params: Record<string, Record<string, ParamValue>> | null;
  /** The last removal, which can be taken back. Not saved. */
  undoable: Removal | null;
}

export interface Removal {
  /** What happened, as a sentence. */
  what: string;
  /** Where each file was, from the top. Titles stay in `chapters`. */
  files: { path: string; index: number }[];
  /** Before the removal. */
  ranWith: AudiobookListState['ranWith'];
}

/** Everything that decides how a book sounds, to compare. */
export const soundKey = (
  voice: VoiceRef,
  speed: number,
  params: Record<string, ParamValue> = {}
): string => JSON.stringify([voice, speed, Object.entries(params).sort()]);

export const EMPTY_LIST: FileList = { files: [], outDir: '' };
const EMPTY_BOOK = { title: '', author: '', cover: '' };

/** Far beyond any book; keeps a broken save from freezing the view. */
const MAX_FILES = 10_000;

/** For another book. The folder and the kind of output stay. */
export const NEW_BOOK = {
  chapters: {},
  book: EMPTY_BOOK,
  edited: false,
  lastRun: 'none',
  ranWith: null,
  voice: null,
  speed: null,
  params: null,
  undoable: null,
} satisfies Partial<AudiobookListState>;

const isPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
const isTitle = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_TITLE_CHARS;

const isOutput = (v: unknown): v is BookOutput => v === 'files' || v === 'm4b';

function readParams(saved: unknown): AudiobookListState['params'] {
  if (!isRecord(saved)) return null;
  return Object.fromEntries(
    Object.entries(saved).flatMap(([model, values]) =>
      isRecord(values)
        ? [
            [
              model,
              Object.fromEntries(
                Object.entries(values).filter(
                  (e): e is [string, ParamValue] => typeof e[1] === 'string' || Number.isFinite(e[1])
                )
              ),
            ],
          ]
        : []
    )
  );
}

function readSaved(saved: unknown): AudiobookListState {
  const v = isRecord(saved) ? saved : {};
  const list = isRecord(v.list) ? v.list : null;
  const files = Array.isArray(list?.files)
    ? [...new Set(list.files.filter(isPath))].slice(0, MAX_FILES)
    : [];
  const known = isRecord(v.chapters) ? v.chapters : {};
  const book = isRecord(v.book) ? v.book : {};
  const ranWith = isRecord(v.ranWith) ? v.ranWith : {};
  return {
    list: list && { files, outDir: isPath(list.outDir) ? list.outDir : '' },
    chapters: Object.fromEntries(
      files.flatMap((path) => {
        const chapter = Object.hasOwn(known, path) ? known[path] : null;
        if (!isRecord(chapter) || !isTitle(chapter.title)) return [];
        const { title, chars } = chapter;
        return [[path, { title, ...(Number.isSafeInteger(chars) && { chars: chars as number }) }]];
      })
    ),
    output: isOutput(v.output) ? v.output : 'files',
    book: {
      title: isTitle(book.title) ? book.title : '',
      author: isTitle(book.author) ? book.author : '',
      cover: isPath(book.cover) ? book.cover : '',
    },
    edited: v.edited === true,
    lastRun: v.lastRun === 'unfinished' || v.lastRun === 'finished' ? v.lastRun : 'none',
    ranWith:
      typeof ranWith.sound === 'string' && isOutput(ranWith.output)
        ? { sound: ranWith.sound, output: ranWith.output }
        : null,
    voice: typeof v.voice === 'string' && v.voice ? v.voice : null,
    speed: typeof v.speed === 'number' && v.speed >= 0.5 && v.speed <= 2 ? v.speed : null,
    params: readParams(v.params),
    undoable: null,
  };
}

/** The list with the removed files back in their places. */
export function putBack(files: string[], removed: Removal['files']): string[] {
  const next = [...files];
  for (const { path, index } of removed) {
    if (!next.includes(path)) next.splice(index, 0, path);
  }
  return next;
}

/** The audiobook being put together. Saved, because a book can take hours and
 * more than one session. What is already converted is up to the output folder's
 * manifest, which finds the finished chapters again. */
export const useAudiobookStore = create<AudiobookListState>()(
  persist((): AudiobookListState => ({ ...readSaved(null) }), {
    name: 'freekoko.audiobook',
    storage: debouncedStorage<Omit<AudiobookListState, 'undoable'>>(300),
    partialize: ({ undoable: _undoable, ...saved }) => saved,
    merge: (saved) => readSaved(saved),
  })
);
