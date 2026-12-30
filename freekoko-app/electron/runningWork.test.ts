import { beforeEach, expect, it, vi } from 'vitest';

const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn() }));
vi.mock('electron', () => ({ dialog: { showMessageBox } }));

import type { BrowserWindow } from 'electron';
import { closeQuestions } from './question';
import { confirmInterruption, trackWork, workEndedBy } from './runningWork';

let shown: boolean;
const win = { isVisible: () => shown, isMinimized: () => false } as BrowserWindow;
const showWindow = vi.fn(async (): Promise<BrowserWindow | null> => {
  shown = true;
  return win;
});

beforeEach(() => {
  shown = false;
  showWindow.mockClear();
  showMessageBox.mockReset().mockResolvedValue({ response: 1 });
});

/** Runs `check` while work of these kinds is running. */
const during = (kinds: Parameters<typeof trackWork>[0][], check: () => Promise<void>) =>
  kinds.reduceRight((inner, kind) => () => trackWork(kind, inner), check)();

it('does not ask when nothing is running', async () => {
  await expect(trackWork('studio', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
  expect(await confirmInterruption('quit', showWindow)).toBe(true);
  expect(showMessageBox).not.toHaveBeenCalled();
});

it('asks once for each kind of work, Cancel by default, and passes the answer on', () =>
  during(['generation', 'audiobook', 'generation'], async () => {
    expect(await confirmInterruption('restart', showWindow)).toBe(false);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    const [, options] = showMessageBox.mock.lastCall!;
    expect(options).toMatchObject({
      message: 'Restart the speech server?',
      buttons: ['Restart Server', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    expect(options.detail).toMatch(/^An audiobook.*Finished chapters are kept.*\n\nSpeech is.*saved/);
    showMessageBox.mockResolvedValue({ response: 0 });
    expect(await confirmInterruption('restart', showWindow)).toBe(true);
  }));

it('asks about an export only when quitting: it does not need the server', () =>
  during(['export'], async () => {
    expect(workEndedBy('stop')).toEqual([]);
    expect(await confirmInterruption('stop', showWindow)).toBe(true);
    expect(await confirmInterruption('quit', showWindow)).toBe(false);
  }));

it('shows the window before it asks, and hangs the question on it', () =>
  during(['studio'], async () => {
    // Without a visible parent, macOS would block the whole app.
    showMessageBox.mockImplementation(async () => ({ response: shown ? 0 : 1 }));
    expect(await confirmInterruption('stop', showWindow)).toBe(true);
    expect(showMessageBox.mock.lastCall![0]).toBe(win);
  }));

it.each([
  ['there is no window', async () => null],
  ['it stays hidden', async () => win],
])('never asks when %s', (_case, show) =>
  during(['studio'], async () => {
    await expect(confirmInterruption('stop', show)).rejects.toThrow('window');
    expect(showMessageBox).not.toHaveBeenCalled();
  })
);

/** Questions stay open until they are answered or closed. */
const holdQuestions = () => {
  const answers: ((response: number) => void)[] = [];
  showMessageBox.mockImplementation(
    (_win, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve) => {
        answers.push((response) => resolve({ response }));
        signal.addEventListener('abort', () => resolve({ response: 0 }));
      })
  );
  return answers;
};

it('asks one question at a time and shares its answer', () =>
  during(['studio'], async () => {
    const answers = holdQuestions();
    const all = (['stop', 'stop', 'restart'] as const).map((a) => confirmInterruption(a, showWindow));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0](0);
    expect(await Promise.all(all)).toEqual([true, true, false]);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  }));

it('quitting closes the other question, and closeQuestions any', () =>
  during(['studio'], async () => {
    const answers = holdQuestions();
    const stop = confirmInterruption('stop', showWindow);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const quit = confirmInterruption('quit', showWindow);
    expect(await stop).toBe(false);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    closeQuestions();
    expect(await quit).toBe(false);
  }));

it('does not ask any more once a logout has ended the question', () =>
  during(['studio'], async () => {
    const logout = new AbortController();
    const quit = confirmInterruption('quit', showWindow, logout.signal);
    logout.abort();
    expect(await quit).toBe(false);
    expect(showMessageBox).not.toHaveBeenCalled();
  }));
