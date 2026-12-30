import { useEffect, useMemo } from 'react';
import type { AudiobookState, MenuJob } from '@shared/types';
import { isComplete, jobOutcome, jobProgress } from '../lib/audiobook';
import { useAppStore, type EndedJob, type Tab } from '../store/useAppStore';
import { useStudioStore } from '../store/useStudioStore';

type Studio = ReturnType<typeof useStudioStore.getState>;

function studioText({ running, waiting, progress: { done, total } }: Studio): string | undefined {
  if (!running) return undefined;
  if (waiting) return 'Script: waiting for the server…';
  return `Generating script, block ${Math.min(done + 1, total)} of ${total}`;
}

function bookText(job: AudiobookState | null): string | undefined {
  if (!job?.running) return undefined;
  if (job.waitingForServer) return 'Audiobook: waiting for the server…';
  return job.book ? 'Creating M4B…' : `Converting audiobook, ${job.fileIndex + 1} of ${job.total}`;
}

export interface Job {
  text: string;
  /** 0 to 1; missing once it is over. */
  progress?: number;
  failed?: boolean;
}

/** What the sidebar says about a view's work: that it runs, or how it ended
 * while nobody was looking. */
export function useJob(tab: Tab): Job | undefined {
  const text = useStudioStore((s) => (tab === 'studio' ? studioText(s) : undefined));
  const progress = useStudioStore(({ progress: { done, total } }) => done / (total || 1));
  const book = useAppStore((s) => (tab === 'audiobook' && s.audiobook?.running ? s.audiobook : null));
  const ended = useAppStore((s) => (s.currentTab === tab ? undefined : s.endedJobs[tab]));
  const generateFailed = useAppStore((s) => tab === 'generate' && s.generateFailed);
  if (text) return { text, progress };
  if (book) return { text: bookText(book)!, progress: jobProgress(book) };
  if (generateFailed) return { text: 'Generation failed', failed: true };
  return ended;
}

/** The same for the menu bar icon's menu. Changes with each block or chapter only. */
export function useMenuJobs(): MenuJob[] {
  const studio = useStudioStore(studioText);
  const book = useAppStore((s) => bookText(s.audiobook));
  const ended = useAppStore((s) => s.endedJobs);
  return useMemo(() => {
    const line = (tab: 'studio' | 'audiobook', running?: string) => {
      const text = running ?? ended[tab]?.text;
      return text ? [{ tab, text }] : [];
    };
    return [...line('studio', studio), ...line('audiobook', book)];
  }, [studio, book, ended]);
}

/** Keeps how a job ended until its view has been seen. Mount once, in App. */
export function useJobOutcomes() {
  useEffect(() => {
    const keep = (tab: Tab, job?: EndedJob) => {
      const { endedJobs } = useAppStore.getState();
      if (endedJobs[tab] !== job) {
        useAppStore.setState({ endedJobs: { ...endedJobs, [tab]: job } });
      }
    };
    // The window may be closed or behind others.
    const seen = (tab: Tab) => useAppStore.getState().currentTab === tab && document.hasFocus();
    const see = () => keep(useAppStore.getState().currentTab);
    const offs = [
      useStudioStore.subscribe((s, prev) => {
        if (s.running === prev.running) return;
        const over = !s.running && !seen('studio');
        keep('studio', over ? { text: s.outcome, failed: s.runFailed } : undefined);
      }),
      useAppStore.subscribe((s, prev) => {
        if (s.currentTab !== prev.currentTab) {
          keep(prev.currentTab);
          keep(s.currentTab);
        }
        const job = s.audiobook;
        if (!job || job === prev.audiobook) return;
        if (job.running) keep('audiobook');
        // Not a job that was over before this page loaded.
        else if (prev.audiobook?.running && !seen('audiobook')) {
          keep('audiobook', { text: jobOutcome(job).text, failed: !isComplete(job) });
        }
      }),
    ];
    window.addEventListener('focus', see);
    return () => {
      offs.forEach((off) => off());
      window.removeEventListener('focus', see);
    };
  }, []);
}
