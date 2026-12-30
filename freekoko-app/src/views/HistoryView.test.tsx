// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShellNotices } from '../components/ShellNotices';
import { HistoryView } from './HistoryView';
import { useAppStore } from '../store/useAppStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import type { HistoryItem } from '../lib/types';

const list = vi.fn();
const clear = vi.fn();
const confirm = vi.fn();
const saveWav = vi.fn();
const reveal = vi.fn();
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
  saveWav.mockReset().mockResolvedValue({ ok: true, savedPath: '/Music/freekoko/text 0.wav' });
  reveal.mockReset().mockResolvedValue({ ok: true });
  window.confirm = windowConfirm;
  window.electronAPI = {
    history: { list, clear, saveWav },
    file: { reveal },
    dialog: { confirm },
  } as unknown as Window['electronAPI'];
  useHistoryStore.setState(useHistoryStore.getInitialState());
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useStudioStore.setState(useStudioStore.getInitialState());
  useAppStore.setState({ currentTab: 'history', savedPath: null, announcement: '' });
});

afterEach(() => {
  cleanup();
  expect(windowConfirm).not.toHaveBeenCalled();
});

async function renderWith(n: number) {
  list.mockResolvedValue(items(n));
  render(
    <>
      <ShellNotices />
      <HistoryView />
    </>
  );
  await act(async () => undefined);
}

describe('the list as one Tab stop', () => {
  const rows = () => screen.getAllByTestId('history-item');
  const press = (key: string) =>
    act(async () => void fireEvent.keyDown(document.activeElement!, { key }));
  /** What Tab reaches inside the list. */
  const stops = () =>
    [...document.querySelectorAll('[data-rows] [data-row], [data-rows] :is(button, select)')].filter(
      (el) => (el as HTMLElement).tabIndex === 0
    );
  const remove = vi.fn();
  beforeEach(() => {
    remove.mockReset().mockResolvedValue({ ok: true, removed: true });
    window.electronAPI.history.delete = remove;
  });

  it('has Tab reach one row and its controls, and ↑ and ↓ move between rows', async () => {
    await renderWith(30);
    expect(stops()).toHaveLength(5);
    expect(stops()[0]).toBe(rows()[0]);
    act(() => rows()[0].focus());
    await press('ArrowUp');
    expect(rows()[0]).toHaveFocus();
    await press('ArrowDown');
    await press('ArrowDown');
    expect(rows()[2]).toHaveFocus();
    expect(stops()).toHaveLength(5);
    expect(stops().every((el) => rows()[2].contains(el))).toBe(true);
    // From a button of the row too, but a menu keeps its arrows.
    act(() => rows()[2].querySelector('select')!.focus());
    await press('ArrowDown');
    expect(rows()[2].querySelector('select')).toHaveFocus();
    act(() => rows()[2].querySelector('button')!.focus());
    await press('ArrowDown');
    expect(rows()[3]).toHaveFocus();
  });

  it('asks before Delete removes a row, and goes on to the neighbour', async () => {
    await renderWith(3);
    act(() => rows()[1].focus());
    confirm.mockResolvedValueOnce(false);
    await press('Backspace');
    expect(remove).not.toHaveBeenCalled();
    expect(rows()[1]).toHaveFocus();
    await press('Backspace');
    expect(remove).toHaveBeenCalledWith({ id: 'i1' });
    expect(document.activeElement).toHaveAttribute('data-id', 'i2');
    await press('Delete');
    expect(document.activeElement).toHaveAttribute('data-id', 'i0');
    act(() => screen.getByTestId('history-item-delete').focus());
    await act(async () => screen.getByTestId('history-item-delete').click());
    expect(screen.getByRole('button', { name: 'Go to Generate' })).toHaveFocus();
  });

  it('keeps the focus when the pressed button goes or is busy', async () => {
    await renderWith(60);
    const more = screen.getByTestId('history-load-more');
    more.focus();
    await act(async () => more.click());
    expect(document.activeElement).toHaveAttribute('data-id', 'i50');

    list.mockReturnValue(new Promise(() => undefined));
    const refresh = screen.getByTestId('history-refresh');
    refresh.focus();
    await act(async () => refresh.click());
    expect(refresh).toHaveAttribute('aria-disabled', 'true');
    expect(refresh).toHaveFocus();
    list.mockClear();
    await act(async () => refresh.click());
    expect(list).not.toHaveBeenCalled();

    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'nothing' } });
    const clearSearch = screen.getByRole('button', { name: 'Clear Search' });
    clearSearch.focus();
    await act(async () => clearSearch.click());
    expect(search).toHaveFocus();
  });

  it('marks the text with the language of its voice', async () => {
    list.mockResolvedValue([
      { ...items(1)[0], id: 'de', model: 'kartoffel-nano', voice: 'm10' },
      items(1)[0],
    ]);
    render(<HistoryView />);
    await act(async () => undefined);
    const langs = rows().map((r) => r.querySelector('p')!.lang);
    expect(langs[0]).toMatch(/^de/);
    expect(langs[1]).toMatch(/^en/);
  });
});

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
    expect(screen.getByTestId('history-clear-all')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByTestId('history-clear-all'));
    expect(confirm).not.toHaveBeenCalled();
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
      /^Couldn’t load history\. freekoko can't read your recordings\. See Logs for details\./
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
    fireEvent.click(screen.getByRole('button', { name: 'Clear All' }));
    await waitFor(() => expect(screen.getByTestId('history-empty')).toBeVisible());
    expect(confirm).toHaveBeenCalledWith({
      message: 'Delete all 120 recordings?',
      detail: "The recordings are deleted from freekoko. Audio files you saved elsewhere stay. This can't be undone.",
      confirmLabel: 'Delete All',
      destructive: true,
    });
    expect(clear).toHaveBeenCalledWith({ confirmed: true });
    expect(usePlayerStore.getState().clip).toBeNull();
  });

  it('says that Clear All takes Studio audio and what the search hides', async () => {
    await renderWith(3);
    const block = (id: string, itemId?: string) => ({
      id,
      speaker: 'Anna',
      text: 'x',
      ...(itemId && { audio: { itemId, key: 'k' } }),
    });
    useStudioStore.setState({ blocks: [block('a', 'i0'), block('b', 'i2'), block('c', 'gone'), block('d')] });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'text 1' } });
    confirm.mockResolvedValue(false);
    fireEvent.click(screen.getByTestId('history-clear-all'));
    await act(async () => undefined);
    expect(confirm.mock.calls[0]![0]).toMatchObject({
      message: 'Delete all 3 recordings?',
      detail:
        'The recordings are deleted from freekoko. Audio files you saved elsewhere stay. ' +
        'This includes the recordings your search does not show. ' +
        "This includes the audio of your Studio script (2 blocks). This can't be undone.",
    });
  });

  it('warns from 450 recordings on, and says when it is full', async () => {
    await renderWith(449);
    expect(screen.queryByTestId('history-limit')).toBeNull();
    act(() => useHistoryStore.setState({ items: items(450) }));
    expect(screen.getByTestId('history-limit')).toHaveTextContent(
      'History keeps the newest 500 recordings. Save the ones you want to keep.'
    );
    act(() => useHistoryStore.setState({ items: items(500) }));
    expect(screen.getByTestId('history-limit')).toHaveTextContent('each new one deletes the oldest');
  });

  it('finds recordings by words of their text, on every page', async () => {
    await renderWith(120);
    const field = screen.getByRole('searchbox', { name: 'Search recordings' });
    fireEvent.change(field, { target: { value: ' 11 TEXT' } });
    // 11 and 110 to 119.
    expect(screen.getAllByTestId('history-item')).toHaveLength(11);
    expect(screen.getByText('11 of 120')).toBeVisible();
    fireEvent.change(field, { target: { value: 'nothing' } });
    expect(screen.getByRole('heading', { name: 'No recordings found' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Search' }));
    expect(field).toHaveValue('');
    expect(screen.getAllByTestId('history-item')).toHaveLength(50);
  });

  it('puts the recordings under their days', async () => {
    const [a, b, c, d] = items(4);
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    list.mockResolvedValue([
      { ...a, createdAt: now.toISOString() },
      { ...b, createdAt: now.toISOString() },
      { ...c, createdAt: yesterday.toISOString() },
      { ...d, createdAt: '2020-04-15T12:00:00Z' },
    ]);
    render(<HistoryView />);
    await act(async () => undefined);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Today',
      'Yesterday',
      '15 April 2020',
    ]);
    expect(screen.getByRole('list', { name: 'Today' }).children).toHaveLength(2);
  });

  it('keeps the rows, and the focus in them, when a recording arrives', async () => {
    await renderWith(2);
    const row = screen.getAllByTestId('history-item')[0]!;
    act(() => row.focus());
    act(() => useHistoryStore.getState().add({ ...items(1)[0]!, id: 'new' }));
    expect(screen.getAllByTestId('history-item')).toHaveLength(3);
    expect(row).toHaveFocus();
  });

  it('keeps the ages true while it is open', async () => {
    vi.useFakeTimers({ now: new Date('2026-04-15T00:03:00Z') });
    try {
      await renderWith(1);
      expect(screen.getByText('3 minutes ago')).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(60_000));
      expect(screen.getByText('4 minutes ago')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not announce what a search finds while it is hidden', async () => {
    vi.useFakeTimers();
    try {
      await renderWith(2);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'text' } });
      act(() => useAppStore.setState({ currentTab: 'studio' }));
      act(() => useHistoryStore.getState().add({ ...items(1)[0]!, id: 'new' }));
      act(() => void vi.advanceTimersByTime(2000));
      expect(useAppStore.getState().announcement).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the saved file, announces it and shows it in Finder', async () => {
    await renderWith(1);
    const save = () =>
      act(async () => {
        fireEvent.change(screen.getByTestId('history-item-save'), { target: { value: 'wav' } });
      });
    await save();
    expect(screen.getByText('Saved text 0.wav')).toBeVisible();
    await waitFor(() =>
      expect(useAppStore.getState().announcement).toBe('Saved text 0.wav')
    );
    reveal.mockResolvedValueOnce({ error: 'open_path_failed' });
    fireEvent.click(screen.getByRole('button', { name: 'Show in Finder' }));
    expect(reveal).toHaveBeenCalledWith('/Music/freekoko/text 0.wav');
    expect(await screen.findByRole('alert')).toHaveTextContent('moved or deleted');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('saved-notice')).toBeNull();
    expect(useAppStore.getState().announcement).toBe('');
  });

  it('keeps everything when Clear All is cancelled or fails', async () => {
    await renderWith(2);
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('history-clear-all'));
    await act(async () => undefined);
    expect(clear).not.toHaveBeenCalled();

    clear.mockResolvedValue({ error: 'io' });
    fireEvent.click(screen.getByTestId('history-clear-all'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t delete the recordings. Try again.');
    expect(screen.getAllByTestId('history-item')).toHaveLength(2);
  });
});
