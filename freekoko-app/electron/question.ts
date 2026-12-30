import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';

/** Brings the main window up; `null` when there can't be one. */
export type ShowWindow = () => Promise<BrowserWindow | null>;

const open = new Set<AbortController>();

/** Closes every question as if it had been canceled. */
export function closeQuestions(): void {
  for (const question of open) question.abort();
}

export const isShown = (win: BrowserWindow): boolean => win.isVisible() && !win.isMinimized();

/**
 * Asks on the window, and resolves with the index of the button. The only place
 * that may show a message box: without a visible window to hang on, macOS shows
 * it synchronously, and the app, its timers and its signals stand still.
 * Rejects when the window can't be shown. Aborting `signal` cancels.
 */
export async function ask(
  showWindow: ShowWindow,
  { signal, ...options }: MessageBoxOptions & { cancelId: number }
): Promise<number> {
  const question = new AbortController();
  const closed = signal ? AbortSignal.any([signal, question.signal]) : question.signal;
  open.add(question);
  try {
    const win = await showWindow();
    if (closed.aborted) return options.cancelId;
    if (!win || !isShown(win)) throw new Error('no window to ask on');
    const { response } = await dialog.showMessageBox(win, { ...options, signal: closed });
    return closed.aborted ? options.cancelId : response;
  } finally {
    open.delete(question);
  }
}
