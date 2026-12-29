import { create } from 'zustand';
import { DEFAULT_SAMPLE_RATE, type TtsChunkEvent } from '@shared/types';
import type { HistoryItem } from '../lib/types';

/** What the player bar says about a clip; a `HistoryItem` satisfies it. */
export type ClipInfo = Pick<HistoryItem, 'text' | 'voice' | 'model' | 'speed'>;

interface PlayerState {
  /** The loaded clip; `null` hides the bar. */
  clip: ClipInfo | null;
  /** Live stream. Outlives `generating`: the tail is still playing. */
  requestId: string | null;
  generating: boolean;
  receivedChunks: number;
  totalChunks: number | null;
  /** The player needs a rate before the first chunk; this is the last seen. */
  sampleRate: number;
  /** The clip's saved recording; for a stream, set once generation is done. */
  item: HistoryItem | null;
  /** Bumped by each History Play; 0 for a generated clip, which must not
   * replay by itself after the user has just heard it live. */
  playCount: number;

  start: (requestId: string, clip: ClipInfo) => void;
  chunk: (evt: Pick<TtsChunkEvent, 'requestId' | 'chunkIndex' | 'totalChunks' | 'sampleRate'>) => void;
  /** Generation finished (or was stopped with audio); playback may go on. */
  finish: (requestId: string, item: HistoryItem) => void;
  /** Generation ended without a recording. */
  fail: (requestId: string) => void;
  /** Live playback ended: switch to the saved recording. */
  handoff: (item: HistoryItem) => void;
  play: (item: HistoryItem) => void;
  close: () => void;
}

const EMPTY = {
  clip: null,
  requestId: null,
  generating: false,
  receivedChunks: 0,
  totalChunks: null,
  item: null,
  playCount: 0,
};

export const usePlayerStore = create<PlayerState>((set, get) => ({
  ...EMPTY,
  sampleRate: DEFAULT_SAMPLE_RATE,

  start: (requestId, clip) => set({ ...EMPTY, requestId, clip, generating: true }),
  chunk: (evt) => {
    if (evt.requestId !== get().requestId) return;
    set((s) => ({
      receivedChunks: evt.chunkIndex + 1,
      totalChunks: evt.totalChunks > 0 ? evt.totalChunks : s.totalChunks,
      sampleRate: evt.sampleRate,
    }));
  },
  finish: (requestId, item) => {
    if (requestId === get().requestId) set({ generating: false, item });
  },
  fail: (requestId) => {
    if (requestId === get().requestId) set(EMPTY);
  },
  handoff: (item) => set({ requestId: null, generating: false, item }),
  play: (item) => {
    const { generating, playCount } = get();
    if (!generating) set({ ...EMPTY, clip: item, item, playCount: playCount + 1 });
  },
  close: () => {
    if (!get().generating) set(EMPTY);
  },
}));
