import { useCallback, useEffect, useRef } from 'react';
import { getAllSettings, onSettingsChanged, setSettings } from '../lib/ipc';
import type { AppSettings, IpcError } from '../lib/types';

const SAVE_DELAY_MS = 400;

/**
 * Keeps a view's speed and the default speed the same. Views stay mounted, so
 * a default changed elsewhere has to be pushed to them; reading it on mount is
 * not enough. Returns the setter for the user's own changes, which become the
 * default once they pause. Both arguments must be stable.
 */
export function useSharedSpeed(
  setSpeed: (speed: number) => void,
  onSaved: (result: AppSettings | IpcError) => void
) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let prev: number | null = null;
    getAllSettings()
      .then((s) => {
        prev ??= s.defaultSpeed;
      })
      .catch(() => undefined);
    const off = onSettingsChanged(({ defaultSpeed }) => {
      // A change still waiting to be saved is newer than this one.
      if (prev !== null && defaultSpeed !== prev && !timer.current) setSpeed(defaultSpeed);
      prev = defaultSpeed;
    });
    return () => {
      off();
      clearTimeout(timer.current);
    };
  }, [setSpeed]);

  return useCallback(
    (speed: number) => {
      setSpeed(speed);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        setSettings({ defaultSpeed: speed })
          .catch((err) => ({
            error: 'ipc_failed',
            message: err instanceof Error ? err.message : String(err),
          }))
          .then(onSaved);
      }, SAVE_DELAY_MS);
    },
    [onSaved, setSpeed]
  );
}
