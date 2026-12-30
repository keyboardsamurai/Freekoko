import { useEffect, useRef } from 'react';

interface Options {
  /** The view is showing; hidden views stay mounted. */
  active: boolean;
  running: boolean;
  onStart: () => void;
  onStop: () => void;
  /** False: only ⌘. stops, not Esc. For long work. */
  escStops?: boolean;
}

/** ⌘↩ starts, ⌘. and (unless told otherwise) Esc stop, anywhere in the window. */
export function useRunKeys(options: Options) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const { active } = options;
  useEffect(() => {
    if (!active) return;
    // A modal sheet owns the keyboard: its Esc closes it, nothing else.
    const sheetOpen = () => document.querySelector('dialog[open]') !== null;
    // Captured, or a focused voice control would take the Return key.
    const onStartKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.metaKey || sheetOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) latest.current.onStart();
    };
    const onStopKey = (e: KeyboardEvent) => {
      if (!latest.current.running || e.defaultPrevented || sheetOpen()) return;
      const isCmdPeriod = e.key === '.' && (e.metaKey || e.ctrlKey);
      const isEsc = e.key === 'Escape' && latest.current.escStops !== false;
      if (isEsc || isCmdPeriod) {
        e.preventDefault();
        latest.current.onStop();
      }
    };
    window.addEventListener('keydown', onStartKey, true);
    window.addEventListener('keydown', onStopKey);
    return () => {
      window.removeEventListener('keydown', onStartKey, true);
      window.removeEventListener('keydown', onStopKey);
    };
  }, [active]);
}
