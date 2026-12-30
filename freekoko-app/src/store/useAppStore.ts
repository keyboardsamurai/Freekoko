import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AudiobookState, ParamValue, ServerStatus } from '../lib/types';
import { isRecord, safeStorage } from './storage';
import type { ClipInfo, PlayerOrigin } from './usePlayerStore';

const TABS = ['generate', 'studio', 'audiobook', 'history', 'logs', 'settings'] as const;
export type Tab = (typeof TABS)[number];

export interface PendingGenerate {
  text: string;
  voice?: string;
  speed?: number;
  /** Of the voice's model. */
  params?: Record<string, ParamValue>;
  /** Bumps every time a new re-use request arrives so consumers can
   * effect-react even if text/voice happen to be identical. */
  nonce: number;
}

/** How a Studio run or an audiobook conversion went, as a sentence. */
export interface EndedJob {
  text: string;
  failed: boolean;
}

/** A generation that speech from outside replaced. */
export interface Interrupted {
  clip: ClipInfo;
  origin: PlayerOrigin;
  /** Some of it had been made, and is in History. */
  saved: boolean;
}

interface AppState {
  currentTab: Tab;
  setTab: (tab: Tab, section?: string) => void;
  /** Section a deep link asked for; the target view clears it once shown,
   * which may be after it has mounted and loaded. */
  pendingSection: string | null;
  clearPendingSection: () => void;
  status: ServerStatus;
  setStatus: (status: ServerStatus) => void;
  /** The current or most recent batch job, as the main process reports it. */
  audiobook: AudiobookState | null;
  /** A generation failed while Generate was hidden, and it hasn't been seen. */
  generateFailed: boolean;
  /** Why a hotkey, tray or URL request could not be spoken, as a sentence.
   * The shell shows it until it is dismissed or set back to null. */
  speakError: string | null;
  /** It was the server's fault, so it no longer holds once that runs again. */
  speakErrorByServer: boolean;
  interrupted: Interrupted | null;
  /** The file saved or exported last, until the next job begins. */
  savedPath: string | null;
  /** Jobs that ended while their view was out of sight, until it is opened. */
  endedJobs: Partial<Record<Tab, EndedJob>>;
  /** What a view has the shell's live region say; see `useAnnouncement`. */
  announcement: string;
  /** Populated by HistoryView's "Re-use Text" action; consumed (and
   * cleared) by GenerateView on mount / when nonce changes. */
  pendingGenerate: PendingGenerate | null;
  reuseInGenerate: (args: Omit<PendingGenerate, 'nonce'>) => void;
  consumePendingGenerate: () => PendingGenerate | null;
}

export const useAppStore = create<AppState>()(persist(
    (set, get) => ({
      currentTab: 'generate',
      setTab: (tab, section) => set({ currentTab: tab, pendingSection: section ?? null }),
      pendingSection: null,
      clearPendingSection: () => set({ pendingSection: null }),
      status: { state: 'idle', port: 5002 },
      setStatus: (status) => set({ status }),
      audiobook: null,
      generateFailed: false,
      speakError: null,
      speakErrorByServer: false,
      interrupted: null,
      savedPath: null,
      endedJobs: {},
      announcement: '',
      pendingGenerate: null,
      reuseInGenerate: (args) => {
        const prev = get().pendingGenerate;
        set({
          pendingGenerate: {
            ...args,
            nonce: (prev?.nonce ?? 0) + 1,
          },
          currentTab: 'generate',
        });
      },
      consumePendingGenerate: () => {
        const pg = get().pendingGenerate;
        if (pg) set({ pendingGenerate: null });
        return pg;
      },
    }),
    {
      name: 'freekoko.app',
      storage: safeStorage<Pick<AppState, 'currentTab'>>(),
      partialize: ({ currentTab }) => ({ currentTab }),
      merge: (saved, current) => ({
        ...current,
        currentTab:
          TABS.find((tab) => isRecord(saved) && tab === saved.currentTab) ?? current.currentTab,
      }),
    }
  )
);
