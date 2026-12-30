import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Pronunciation } from '@shared/types';
import { debouncedStorage, isRecord } from './storage';

interface PronunciationDraftState {
  /** The pronunciation sheet's rows while they have unsaved changes, mistakes
   * included; null without any. */
  rows: Pronunciation[] | null;
  setRows: (rows: Pronunciation[] | null) => void;
}

const isRow = (v: unknown): v is Pronunciation =>
  isRecord(v) && typeof v.from === 'string' && typeof v.to === 'string';

function readRows(saved: unknown): Pronunciation[] | null {
  if (!isRecord(saved) || !Array.isArray(saved.rows)) return null;
  // The app's own limit; more could only come from a damaged store.
  const rows = saved.rows.filter(isRow).slice(0, 500);
  // An empty list is a draft too: every word was removed.
  return rows.length || !saved.rows.length ? rows.map(({ from, to }) => ({ from, to })) : null;
}

export const usePronunciationDraftStore = create<PronunciationDraftState>()(
  persist(
    (set) => ({
      rows: null,
      setRows: (rows) => set({ rows }),
    }),
    {
      name: 'freekoko.pronunciation-draft',
      storage: debouncedStorage<Pick<PronunciationDraftState, 'rows'>>(300),
      partialize: ({ rows }) => ({ rows }),
      merge: (saved, current) => ({ ...current, rows: readRows(saved) }),
    }
  )
);
