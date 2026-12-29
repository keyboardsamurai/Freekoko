import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { debouncedStorage, isRecord } from './storage';

interface DraftState {
  text: string;
  setText: (text: string) => void;
}

/** The Generate text. Apart from `useAppStore`, which would otherwise write a
 * long draft to disk again on every tab or server change. */
export const useDraftStore = create<DraftState>()(
  persist(
    (set) => ({
      text: '',
      setText: (text) => set({ text }),
    }),
    {
      name: 'freekoko.draft',
      storage: debouncedStorage<Pick<DraftState, 'text'>>(300),
      partialize: ({ text }) => ({ text }),
      merge: (saved, current) => ({
        ...current,
        text: isRecord(saved) && typeof saved.text === 'string' ? saved.text : current.text,
      }),
    }
  )
);
