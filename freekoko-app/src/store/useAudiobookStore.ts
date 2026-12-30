import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { MAX_TITLE_CHARS } from '../lib/audiobook';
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
  /** Titles, author or cover were changed since a job last used them. */
  edited: boolean;
  /** How far the last conversion of this list came. Any change to the files
   * makes a finished list unfinished again. */
  lastRun: 'none' | 'unfinished' | 'finished';
}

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
} satisfies Partial<AudiobookListState>;

const isPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
const isTitle = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_TITLE_CHARS;

function readSaved(saved: unknown): AudiobookListState {
  const v = isRecord(saved) ? saved : {};
  const list = isRecord(v.list) ? v.list : null;
  const files = Array.isArray(list?.files)
    ? [...new Set(list.files.filter(isPath))].slice(0, MAX_FILES)
    : [];
  const known = isRecord(v.chapters) ? v.chapters : {};
  const book = isRecord(v.book) ? v.book : {};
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
    output: v.output === 'm4b' ? 'm4b' : 'files',
    book: {
      title: isTitle(book.title) ? book.title : '',
      author: isTitle(book.author) ? book.author : '',
      cover: isPath(book.cover) ? book.cover : '',
    },
    edited: v.edited === true,
    lastRun: v.lastRun === 'unfinished' || v.lastRun === 'finished' ? v.lastRun : 'none',
  };
}

/** The audiobook being put together. Saved, because a book can take hours and
 * more than one session. What is already converted is up to the output folder's
 * manifest, which finds the finished chapters again. */
export const useAudiobookStore = create<AudiobookListState>()(
  persist((): AudiobookListState => ({ ...readSaved(null) }), {
    name: 'freekoko.audiobook',
    storage: debouncedStorage<AudiobookListState>(300),
    merge: (saved) => readSaved(saved),
  })
);
