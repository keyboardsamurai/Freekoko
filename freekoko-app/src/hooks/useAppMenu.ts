import { useEffect } from 'react';
import { flushSync } from 'react-dom';
import type { MenuCommand, MenuState } from '@shared/types';
import { onMenuCommand, setMenuState } from '../lib/ipc';
import { useMenuJobs } from './useJobs';
import { useAppStore, type Tab } from '../store/useAppStore';
import { selectBarShown, usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { useTextSizeStore } from '../store/useTextSizeStore';

/** The shortcut that each command is in the page. */
const KEYS: Partial<Record<MenuCommand, KeyboardEventInit>> = {
  'add-files': { key: 'o' },
  'import-book': { key: 'o', shiftKey: true },
  start: { key: 'Enter' },
  stop: { key: '.' },
  save: { key: 's' },
  'clear-logs': { key: 'k' },
};

/**
 * Presses the command's shortcut. The view on screen then decides, by the same
 * rules as for the real key, whether and how to act.
 */
function press(command: MenuCommand) {
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', {
      metaKey: true,
      bubbles: true,
      cancelable: true,
      ...KEYS[command],
    })
  );
}

function run(command: MenuCommand) {
  // A sheet in the page owns the window.
  if (document.querySelector('dialog[open]')) return;
  const { step, reset } = useTextSizeStore.getState();
  if (command === 'text-bigger') return step(1);
  if (command === 'text-smaller') return step(-1);
  if (command === 'text-reset') return reset();
  const { setTab, currentTab } = useAppStore.getState();
  if (command === 'show-text') {
    const { clip, reader, setReader } = usePlayerStore.getState();
    if (!clip) return;
    const shown = currentTab === 'generate' && reader;
    setReader(!shown);
    if (!shown) setTab('generate');
    return;
  }
  if (command === 'add-files' || command === 'import-book') {
    // Now, effects included: the view listens for its keys only once it shows.
    flushSync(() => setTab('audiobook'));
  }
  press(command);
}

/** Commands from the menu bar, and what it needs to know. Mount once, in App. */
export function useAppMenu() {
  useEffect(() => onMenuCommand(run), []);

  const tab = useAppStore((s) => s.currentTab);
  const converting = useAppStore((s) => s.audiobook?.running ?? false);
  const scriptRunning = useStudioStore((s) => s.running);
  const canExport = useStudioStore((s) => s.canExport);
  const generating = usePlayerStore((s) => s.generating);
  // As the ⌘S of the bar: not for a clip whose bar is hidden.
  const recorded = usePlayerStore((s) => s.item !== null && selectBarShown(tab)(s));
  const clip = usePlayerStore((s) => s.clip !== null);
  const playing = usePlayerStore((s) => s.playing);
  const reader = usePlayerStore((s) => s.reader);

  const runs: Partial<Record<Tab, boolean>> = {
    generate: generating,
    studio: scriptRunning,
    audiobook: converting,
  };
  const running = runs[tab] ?? false;
  const canSave = tab === 'studio' ? canExport : recorded;
  const textShown = tab === 'generate' && reader;

  // ⌘. ends the view's own work (`useRunKeys`); without any, it silences the player.
  useEffect(() => {
    if (running || !playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '.' || !e.metaKey || e.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (!e.repeat) usePlayerStore.getState().controls?.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, playing]);

  const jobs = useMenuJobs();
  useEffect(() => {
    const state: MenuState = { tab, running, canSave, clip, playing, textShown, jobs };
    setMenuState(state);
  }, [tab, running, canSave, clip, playing, textShown, jobs]);
}
