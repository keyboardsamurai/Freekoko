import { createJSONStorage, type PersistStorage } from 'zustand/middleware';

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `localStorage` for every persisted store. zustand saves after it has updated
 * the state, so a full disk quota must not throw into the action. */
export const safeStorage = <T>() =>
  createJSONStorage<T>(() => ({
    getItem: (name) => localStorage.getItem(name),
    setItem: (name, value) => {
      try {
        localStorage.setItem(name, value);
      } catch (err) {
        console.warn(`Couldn't save ${name}`, err);
      }
    },
    removeItem: (name) => localStorage.removeItem(name),
  }))!;

/** Saves once changes pause, or at once when the window goes away. For one
 * store only: a new value replaces the one still waiting. */
export function debouncedStorage<T>(delayMs: number): PersistStorage<T> {
  const storage = safeStorage<T>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let save: (() => unknown) | undefined;
  const flush = () => {
    clearTimeout(timer);
    save?.();
    save = undefined;
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  return {
    ...storage,
    setItem: (name, value) => {
      save = () => storage.setItem(name, value);
      clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
  };
}
