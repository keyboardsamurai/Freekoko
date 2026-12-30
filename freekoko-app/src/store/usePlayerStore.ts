import { create } from 'zustand';
import { DEFAULT_SAMPLE_RATE, type Segment, type TtsChunkEvent } from '@shared/types';
import type { HistoryItem } from '../lib/types';
import type { Tab } from './useAppStore';

/** What the player bar says about a clip; a `HistoryItem` satisfies it. */
export type ClipInfo = Pick<HistoryItem, 'text' | 'voice' | 'model' | 'speed' | 'params'>;

/** Where a clip was started; `external` is a shortcut, the menu bar, a link or
 * another app. */
export type PlayerOrigin = 'generate' | 'studio' | 'history' | 'external';

/** Commands to the mounted player. */
export interface PlayerControls {
  toggle: () => void;
  /** Plays from `seconds`. Does nothing while the clip is being generated. */
  seek: (seconds: number) => void;
}

interface PlayerState {
  /** The loaded clip; `null` hides the bar. */
  clip: ClipInfo | null;
  origin: PlayerOrigin;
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

  /** The clip's sentences so far, by time; they index `clip.text`. Empty when
   * there are no timings. */
  segments: Segment[];
  /** The sentence being spoken, or the last one spoken; -1 before the first. */
  segmentIndex: number;
  /** Sound is coming out. Drops to false for a moment between queued items. */
  playing: boolean;
  /** The clip was heard to its end, and nothing was played or sought since. */
  finished: boolean;
  /** Show the clip's text. Cleared when the clip is unloaded, or replaced by one
   * with another text; a queue keeps it. */
  reader: boolean;
  /** Items playing one after another; empty when none are. */
  queue: HistoryItem[];
  /** Position in `queue`; -1 without one. */
  queueIndex: number;
  /** Null while no clip is loaded. Read it when needed, don't hold on to it. */
  controls: PlayerControls | null;

  start: (requestId: string, clip: ClipInfo, origin?: PlayerOrigin) => void;
  chunk: (
    evt: Pick<
      TtsChunkEvent,
      'requestId' | 'chunkIndex' | 'totalChunks' | 'sampleRate' | 'segments'
    >
  ) => void;
  /** Generation finished (or was stopped with audio); playback may go on. */
  finish: (requestId: string, item: HistoryItem) => void;
  /** Generation ended without a recording. */
  fail: (requestId: string) => void;
  /** Live playback ended or was sought in: switch to the saved recording. */
  handoff: (item: HistoryItem) => void;
  play: (item: HistoryItem, origin?: PlayerOrigin) => void;
  /** Plays recordings in order. Like `play`, ignored while generating. Any
   * other clip, Close and Stop end the queue. */
  playQueue: (items: HistoryItem[], origin?: PlayerOrigin) => void;
  /** Plays the previous or the next item of the queue, if there is one. */
  skip: (by: -1 | 1) => void;
  /** The clip played to its end: go on with the queue. */
  ended: () => void;
  close: () => void;
  /** Unloads the clip, even one being generated. */
  reset: () => void;
  /** The playback position, in seconds. Notifies only when the sentence changes. */
  tick: (seconds: number) => void;
  setReader: (reader: boolean) => void;
}

/** Shared, so that clips without timings don't look changed. */
const NO_SEGMENTS: Segment[] = [];

const EMPTY = {
  clip: null,
  origin: 'generate' as PlayerOrigin,
  finished: false,
  requestId: null,
  generating: false,
  receivedChunks: 0,
  totalChunks: null,
  item: null,
  playCount: 0,
  segments: NO_SEGMENTS,
  segmentIndex: -1,
  queue: [] as HistoryItem[],
  queueIndex: -1,
};

/** The last segment that has begun by `t`, or -1. */
function segmentAt(segments: Segment[], t: number): number {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].t0 <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Swaps a live clip for its recording, keeping the current sentence. */
function recorded({ segmentIndex }: PlayerState, item: HistoryItem) {
  const segments = item.segments ?? NO_SEGMENTS;
  return {
    item,
    generating: false,
    segments,
    segmentIndex: segmentIndex < segments.length ? segmentIndex : -1,
  };
}

/** The view that a clip belongs to; text from outside can be read in Generate. */
export const ORIGIN_VIEW: Record<PlayerOrigin, Tab> = {
  generate: 'generate',
  studio: 'studio',
  history: 'history',
  external: 'generate',
};

/** Whether the bar shows. A clip that was heard to its end keeps it only where
 * it belongs. */
export const selectBarShown =
  (tab: Tab) =>
  ({ clip, finished, reader, origin }: PlayerState): boolean =>
    clip !== null &&
    (!finished || (tab === 'generate' && reader) || tab === ORIGIN_VIEW[origin]);

/** Whether `controls.seek` works: not before a recording exists. */
export const selectCanSeek = (s: PlayerState): boolean => s.item !== null;

export const usePlayerStore = create<PlayerState>((set, get) => ({
  ...EMPTY,
  sampleRate: DEFAULT_SAMPLE_RATE,
  // Not in EMPTY: the player reports changes only, and one clip can replace
  // another without a pause.
  playing: false,
  reader: false,
  controls: null,

  start: (requestId, clip, origin = 'generate') =>
    set((s) => ({
      ...EMPTY,
      requestId,
      clip,
      origin,
      generating: true,
      reader: s.reader && s.clip?.text === clip.text,
    })),
  chunk: (evt) => {
    if (evt.requestId !== get().requestId) return;
    set((s) => ({
      receivedChunks: evt.chunkIndex + 1,
      totalChunks: evt.totalChunks > 0 ? evt.totalChunks : s.totalChunks,
      sampleRate: evt.sampleRate,
      segments: evt.segments?.length ? [...s.segments, ...evt.segments] : s.segments,
    }));
  },
  finish: (requestId, item) => {
    if (requestId === get().requestId) set((s) => recorded(s, item));
  },
  fail: (requestId) => {
    if (requestId === get().requestId) get().reset();
  },
  handoff: (item) =>
    // Each IPC listener gets its own copy; keep the one `finish` brought.
    set((s) => ({ requestId: null, ...(s.item?.id === item.id ? {} : recorded(s, item)) })),
  play: (item, origin = 'history') => {
    const { generating, playCount, reader, clip } = get();
    if (generating) return;
    set({
      ...EMPTY,
      clip: item,
      origin,
      item,
      segments: item.segments ?? NO_SEGMENTS,
      playCount: playCount + 1,
      reader: reader && clip?.text === item.text,
    });
  },
  playQueue: (queue, origin = 'studio') => {
    if (get().generating || queue.length === 0) return;
    get().play(queue[0], origin);
    set({ queue, queueIndex: 0 });
  },
  skip: (by) => {
    const { queue, queueIndex, play, reader, origin } = get();
    const item = queue[queueIndex + by];
    if (!item) return;
    play(item, origin);
    set({ queue, queueIndex: queueIndex + by, reader });
  },
  ended: () => {
    const { queue, queueIndex, skip } = get();
    if (queueIndex + 1 < queue.length) skip(1);
    else {
      set({ queue: EMPTY.queue, queueIndex: -1, finished: true });
    }
  },
  close: () => {
    if (!get().generating) get().reset();
  },
  reset: () => set({ ...EMPTY, playing: false, reader: false }),
  tick: (t) => {
    const { segments, segmentIndex: i, finished, item } = get();
    // Sought back while paused. The last frame may still report the very end.
    if (finished && item && t < item.sampleCount / (item.sampleRate ?? DEFAULT_SAMPLE_RATE) - 0.1) {
      set({ finished: false });
    }
    const current = segments[i];
    const next = segments[i + 1];
    if (current && current.t0 <= t && (!next || t < next.t0)) return;
    const index = segmentAt(segments, t);
    if (index !== i) set({ segmentIndex: index });
  },
  setReader: (reader) => set({ reader }),
}));
