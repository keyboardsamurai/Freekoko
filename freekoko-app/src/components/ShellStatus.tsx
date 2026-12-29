import { useEffect, useState } from 'react';
import { DEFAULT_SAMPLE_RATE } from '@shared/types';
import { jobAnnouncement } from '../lib/audiobook';
import { isServerFailure, serverMessage } from '../lib/serverStatus';
import { useAppStore } from '../store/useAppStore';
import { usePlayerStore } from '../store/usePlayerStore';

/** The shell's only polite live region. Server, playback, generation
 * and audiobook share it; whichever changed last is what it says. */
export function ShellStatus() {
  const server = useAppStore((s) => serverMessage(s.status));
  const failed = useAppStore((s) => s.generateFailed);
  const audiobook = useAppStore((s) => jobAnnouncement(s.audiobook));
  const { generating, item, playCount } = usePlayerStore();
  const [message, setMessage] = useState('');

  let playback = '';
  if (generating) playback = 'Generating';
  else if (item && playCount === 0) {
    const secs = Math.round(item.sampleCount / (item.sampleRate ?? DEFAULT_SAMPLE_RATE));
    playback = `Audio ready, ${secs} ${secs === 1 ? 'second' : 'seconds'}`;
  }
  const failure = failed ? "Couldn't generate audio. Open Generate for details." : '';

  // On a tie the last one wins.
  useAnnounce(server, setMessage, saidByNotice);
  useAnnounce(playback, setMessage);
  useAnnounce(failure, setMessage);
  useAnnounce(audiobook, setMessage);

  return (
    <p className="sr-only" role="status">
      {message}
    </p>
  );
}

/** The views with a `ServerNotice` have it announce a failure, as an alert. */
function saidByNotice(): boolean {
  const { currentTab, status } = useAppStore.getState();
  return isServerFailure(status) && (currentTab === 'generate' || currentTab === 'audiobook');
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
