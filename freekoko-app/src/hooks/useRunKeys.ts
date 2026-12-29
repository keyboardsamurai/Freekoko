import { useEffect, useRef } from 'react';

interface Options {
  /** The view is showing; hidden views stay mounted. */
  active: boolean;
  running: boolean;
  onStart: () => void;
  onStop: () => void;
}

/** ⌘↩ starts, Esc and ⌘. stop, anywhere in the window. */
export function useRunKeys(options: Options) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const { active } = options;
  useEffect(() => {
    if (!active) return;
    // Captured, or a focused voice control would take the Return key.
    const onStartKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) latest.current.onStart();
    };
    const onStopKey = (e: KeyboardEvent) => {
      if (!latest.current.running || e.defaultPrevented) return;
      const isCmdPeriod = e.key === '.' && (e.metaKey || e.ctrlKey);
      if (e.key === 'Escape' || isCmdPeriod) {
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
