import { beforeEach, expect, it, vi } from 'vitest';

const { showMessageBox, windows, focus } = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  windows: [] as unknown[],
  focus: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { focus },
  BrowserWindow: { getAllWindows: () => windows },
  dialog: { showMessageBox },
}));

import { confirmInterruption, trackWork, workEndedBy } from './runningWork';

beforeEach(() => {
  showMessageBox.mockReset().mockResolvedValue({ response: 1 });
  windows.length = 0;
});

/** Runs `check` while work of these kinds is running. */
const during = (kinds: Parameters<typeof trackWork>[0][], check: () => Promise<void>) =>
  kinds.reduceRight((inner, kind) => () => trackWork(kind, inner), check)();

it('does not ask when nothing is running', async () => {
  await expect(trackWork('studio', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
  expect(await confirmInterruption('quit')).toBe(true);
  expect(showMessageBox).not.toHaveBeenCalled();
});

it('asks once for each kind of work, Cancel by default, and passes the answer on', () =>
  during(['generation', 'audiobook', 'generation'], async () => {
    expect(await confirmInterruption('restart')).toBe(false);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    const [options] = showMessageBox.mock.lastCall!;
    expect(options).toMatchObject({
      message: 'Restart the speech server?',
      buttons: ['Restart Server', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    expect(options.detail).toMatch(/^An audiobook.*Finished chapters are kept.*\n\nSpeech is.*saved/);
    showMessageBox.mockResolvedValue({ response: 0 });
    expect(await confirmInterruption('restart')).toBe(true);
  }));

it('asks about an export only when quitting: it does not need the server', () =>
  during(['export'], async () => {
    expect(workEndedBy('stop')).toEqual([]);
    expect(await confirmInterruption('stop')).toBe(true);
    expect(await confirmInterruption('quit')).toBe(false);
  }));

it('is a sheet on the visible window', () =>
  during(['studio'], async () => {
    const win = { isVisible: () => true, isMinimized: () => false };
    windows.push({ ...win, isVisible: () => false }, win);
    await confirmInterruption('stop');
    expect(showMessageBox.mock.lastCall![0]).toBe(win);
  }));
