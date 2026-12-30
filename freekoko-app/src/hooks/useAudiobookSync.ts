import { useEffect } from 'react';
import { getAudiobookState, isIpcError, onAudiobookProgress } from '../lib/ipc';
import { useAppStore } from '../store/useAppStore';

/** Feeds the main process's audiobook job into the store. Mount once, in App:
 * after a reload the job matters (previews, announcements) before its view opens. */
export function useAudiobookSync() {
  useEffect(() => {
    // An event is newer than the snapshot asked for before it.
    let stale = false;
    const off = onAudiobookProgress(({ state }) => {
      stale = true;
      useAppStore.setState({ audiobook: state });
    });
    void getAudiobookState().then((state) => {
      if (!stale && !isIpcError(state)) useAppStore.setState({ audiobook: state });
    });
    return () => {
      stale = true;
      off();
    };
  }, []);
}
