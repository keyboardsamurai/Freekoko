import { useEffect, useState } from 'react';
import { DEFAULT_SAMPLE_RATE } from '@shared/types';
import { jobAnnouncement } from '../lib/audiobook';
import { isServerFailure, serverMessage } from '../lib/serverStatus';
import { useAppStore } from '../store/useAppStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { studioAnnouncement, useStudioStore } from '../store/useStudioStore';

function playbackMessage({
  generating,
  item,
  playCount,
}: ReturnType<typeof usePlayerStore.getState>): string {
  if (generating) return 'Generating';
  if (!item || playCount > 0) return '';
  const secs = Math.round(item.sampleCount / (item.sampleRate ?? DEFAULT_SAMPLE_RATE));
  return `Audio ready, ${secs} ${secs === 1 ? 'second' : 'seconds'}`;
}

/** The shell's only polite live region. Server, playback, generation, Studio
 * and audiobook share it; whichever changed last is what it says. */
export function ShellStatus() {
  const server = useAppStore((s) => serverMessage(s.status));
  const failed = useAppStore((s) => s.generateFailed);
  const audiobook = useAppStore((s) => jobAnnouncement(s.audiobook));
  // The message, not the state: the store changes with every sentence.
  const playback = usePlayerStore(playbackMessage);
  const studio = useStudioStore(studioAnnouncement);
  const announcement = useAppStore((s) => s.announcement);
  const [message, setMessage] = useState('');

  const failure = failed ? "Couldn't generate audio. Open Generate for details." : '';

  // On a tie the last one wins.
  useAnnounce(server, setMessage, saidByNotice);
  useAnnounce(playback, setMessage);
  useAnnounce(failure, setMessage);
  useAnnounce(studio, setMessage, saidByStudio);
  useAnnounce(audiobook, setMessage);
  useAnnounce(announcement, setMessage);

  return (
    <p className="sr-only" role="status">
      {message}
    </p>
  );
}

/** The views with a `ServerNotice` have it announce a failure, as an alert. */
function saidByNotice(): boolean {
  const { currentTab, status } = useAppStore.getState();
  return isServerFailure(status) && ['generate', 'studio', 'audiobook'].includes(currentTab);
}

/** Studio, while it shows, announces why a run broke off, as an alert. */
function saidByStudio(): boolean {
  const { running, runError } = useStudioStore.getState();
  return !running && runError !== null && useAppStore.getState().currentTab === 'studio';
}

/** Says `text` when it changes, and takes it back when it no longer holds. */
function useAnnounce(
  text: string,
  setMessage: (update: (current: string) => string) => void,
  /** Checked when `text` changes; true leaves it to someone else. Must be stable. */
  skip?: () => boolean
) {
  useEffect(() => {
    if (!text || skip?.()) return;
    setMessage(() => text);
    return () => setMessage((current) => (current === text ? '' : current));
  }, [text, setMessage, skip]);
}
