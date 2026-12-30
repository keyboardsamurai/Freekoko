import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isRecord, safeStorage } from './storage';

/** In px; the last is twice the normal size. */
const SIZES = [11, 13, 15, 17, 20, 24, 30];
const NORMAL = 15;

interface TextSizeState {
  /** Of the text that is written and read: editor, reader and Studio blocks. */
  size: number;
  step: (by: -1 | 1) => void;
  reset: () => void;
}

export const useTextSizeStore = create<TextSizeState>()(
  persist(
    (set) => ({
      size: NORMAL,
      step: (by) => set(({ size }) => ({ size: SIZES[SIZES.indexOf(size) + by] ?? size })),
      reset: () => set({ size: NORMAL }),
    }),
    {
      name: 'freekoko.text-size',
      storage: safeStorage<Pick<TextSizeState, 'size'>>(),
      partialize: ({ size }) => ({ size }),
      merge: (saved, current) => ({
        ...current,
        size: SIZES.find((size) => isRecord(saved) && size === saved.size) ?? current.size,
      }),
    }
  )
);

// Before React hears of a change, so that layout effects measure the new size.
const apply = ({ size }: TextSizeState) =>
  document.documentElement.style.setProperty('--text-editor', `${size}px`);
apply(useTextSizeStore.getState());
useTextSizeStore.subscribe(apply);
