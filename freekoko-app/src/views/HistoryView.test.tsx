// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HistoryView } from './HistoryView';
import { useAppStore } from '../store/useAppStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import type { HistoryItem } from '../lib/types';

const list = vi.fn();
const clear = vi.fn();
const confirm = vi.fn();
const windowConfirm = vi.fn(() => true);

const items = (n: number): HistoryItem[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `i${i}`,
    createdAt: '2026-04-15T00:00:00Z',
    text: `text ${i}`,
    previewText: `text ${i}`,
    voice: 'af_heart',
    speed: 1,
    sampleCount: 24000,
    durationMs: 100,
    wavFilename: `i${i}.wav`,
  }));

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
  clear.mockReset().mockResolvedValue({ ok: true });
  confirm.mockReset().mockResolvedValue(true);
  window.confirm = windowConfirm;
  window.electronAPI = {
    history: { list, clear },
    dialog: { confirm },
  } as unknown as Window['electronAPI'];
  useHistoryStore.setState(useHistoryStore.getInitialState());
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useAppStore.setState({ currentTab: 'history' });
});

afterEach(() => {
  cleanup();
  expect(windowConfirm).not.toHaveBeenCalled();
});

async function renderWith(n: number) {
  list.mockResolvedValue(items(n));
  render(<HistoryView />);
  await act(async () => undefined);
}

describe('HistoryView', () => {
  it('shows six skeleton rows while loading, then the empty state', async () => {
    let finish!: (v: HistoryItem[]) => void;
    list.mockReturnValue(new Promise((r) => (finish = r)));
    render(<HistoryView />);
    expect(screen.getByTestId('history-loading').children).toHaveLength(6);
    expect(screen.queryByTestId('history-empty')).toBeNull();
    await act(async () => finish([]));
    expect(screen.queryByTestId('history-loading')).toBeNull();
    expect(screen.getByRole('heading', { name: 'No recordings yet' })).toBeVisible();
    expect(screen.getByText('Audio you generate appears here.')).toBeVisible();
    expect(screen.getByTestId('history-clear-all')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Generate' }));
    expect(useAppStore.getState().currentTab).toBe('generate');
  });

  it('shows a load error and tries again', async () => {
    list.mockResolvedValueOnce({
      error: 'history_list_failed',
      message: "EACCES: permission denied, mkdir '/Users/me/history'",
    });
    render(<HistoryView />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^Couldn’t load history\. freekoko can't read its history folder\. See Logs for details\./
    );
    expect(screen.queryByTestId('history-empty')).toBeNull();
    list.mockResolvedValue(items(1));
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('1 recording')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('counts every recording and pages the rows by 50', async () => {
    await renderWith(120);
    expect(screen.getByText('120 recordings')).toBeVisible();
    expect(screen.getAllByTestId('history-item')).toHaveLength(50);
    fireEvent.click(screen.getByTestId('history-load-more'));
    fireEvent.click(screen.getByTestId('history-load-more'));
    expect(screen.getAllByTestId('history-item')).toHaveLength(120);
    expect(screen.queryByTestId('history-load-more')).toBeNull();
  });

  it('keeps 500 recordings, like the main process', async () => {
    await renderWith(500);
    act(() => useHistoryStore.getState().add({ ...items(1)[0]!, id: 'new' }));
    const kept = useHistoryStore.getState().items;
    expect(kept).toHaveLength(500);
    expect(kept[0]!.id).toBe('new');
    expect(screen.getByText('500 recordings')).toBeVisible();
  });

  it('clears everything after confirmation, naming the true count', async () => {
    await renderWith(120);
    act(() => usePlayerStore.getState().play(items(1)[0]!));
    fireEvent.click(screen.getByRole('button', { name: 'Clear All…' }));
    await waitFor(() => expect(screen.getByTestId('history-empty')).toBeVisible());
    expect(confirm).toHaveBeenCalledWith({
      message: 'Delete all 120 recordings?',
      detail: "The audio files are removed from your history folder. This can't be undone.",
      confirmLabel: 'Delete All',
      destructive: true,
    });
    expect(clear).toHaveBeenCalledWith({ confirmed: true });
    expect(usePlayerStore.getState().clip).toBeNull();
  });

  it('keeps everything when Clear All is cancelled or fails', async () => {
    await renderWith(2);
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('history-clear-all'));
    await act(async () => undefined);
    expect(clear).not.toHaveBeenCalled();

    clear.mockResolvedValue({ error: 'io' });
    fireEvent.click(screen.getByTestId('history-clear-all'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t delete the recordings.');
    expect(screen.getAllByTestId('history-item')).toHaveLength(2);
  });
});
