// @vitest-environment happy-dom
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest';
import { act, cleanup, render, fireEvent, waitFor } from '@testing-library/react';
import { HistoryItem } from './HistoryItem';
import { useAppStore } from '../store/useAppStore';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import type { HistoryItem as HistoryItemType } from '../lib/types';

type ApiMock = {
  dialog: { confirm: ReturnType<typeof vi.fn> };
  history: {
    list: ReturnType<typeof vi.fn>;
    readWav: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    saveWav: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
  };
};

function installApi(overrides: Partial<ApiMock['history']> = {}): ApiMock {
  const api: ApiMock = {
    dialog: { confirm: vi.fn().mockResolvedValue(true) },
    history: {
      list: vi.fn().mockResolvedValue([]),
      readWav: vi.fn().mockResolvedValue({
        ok: true,
        bytes: new Uint8Array([1, 2, 3]),
      }),
      get: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      delete: vi.fn().mockResolvedValue({ ok: true, removed: true }),
      saveWav: vi.fn().mockResolvedValue({ ok: true, savedPath: '/tmp/out.wav' }),
      clear: vi.fn().mockResolvedValue({ ok: true }),
      ...overrides,
    },
  };
  // Happy-dom exposes `window` on globalThis; tolerate either path.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = globalThis as any;
  if (g.window) g.window.electronAPI = api;
  g.electronAPI = api;
  return api;
}

const fixedNow = new Date('2026-04-14T12:00:00Z');

const longText =
  'Hello, world. This is a test of the freekoko TTS system and it should be truncated because it is way longer than one hundred and twenty characters in length.';

const baseItem: HistoryItemType = {
  id: 'abc-123',
  createdAt: '2026-04-14T11:57:00Z',
  voice: 'af_heart',
  speed: 1.0,
  text: longText,
  previewText: longText.slice(0, 120),
  wavFilename: 'abc-123.wav',
  durationMs: 5000,
  sampleCount: 120000,
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  useCatalogStore.setState({ catalog: fullCatalog });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (!(globalThis as any).URL.createObjectURL) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).URL.createObjectURL = vi.fn(() => 'blob:mock');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (!(globalThis as any).URL.revokeObjectURL) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).URL.revokeObjectURL = vi.fn();
  }
});

describe('HistoryItem', () => {
  it('names German voices, and falls back to the ids of unknown ones', () => {
    installApi();
    const badge = (voice: string, model: string) => {
      const { container } = render(<HistoryItem item={{ ...baseItem, voice, model }} />);
      return container.querySelector('.history-item-voice-badge')?.textContent;
    };
    expect(badge('f01', 'kartoffel-nano')).toBe('Female 01 · German');
    expect(badge('x9', 'gone')).toBe('x9 · gone');
  });

  it('renders relative timestamp, voice badge, and truncated preview', () => {
    installApi();
    // Force a preview longer than 120 chars so the truncate helper adds
    // an ellipsis — independent of what previewText the server supplied.
    const item: HistoryItemType = {
      ...baseItem,
      previewText: 'x'.repeat(300),
    };
    const { getByText, container } = render(
      <HistoryItem item={item} now={fixedNow} />
    );
    expect(getByText('3 minutes ago')).toBeTruthy();
    const badge = container.querySelector('.history-item-voice-badge');
    expect(badge?.textContent).toBe('Heart · English');
    const preview = container.querySelector('.history-item-preview')?.textContent ?? '';
    expect(preview.length).toBeLessThanOrEqual(125); // includes quotes
    expect(preview.includes('…')).toBe(true);
  });

  it('invokes onDeleted when Delete is confirmed', async () => {
    const api = installApi();
    const onDeleted = vi.fn();
    const { getByTestId } = render(
      <HistoryItem
        item={baseItem}
        now={fixedNow}
        onDeleted={onDeleted}
        confirmFn={async () => true}
      />
    );
    fireEvent.click(getByTestId('history-item-delete'));
    await waitFor(() => {
      expect(api.history.delete).toHaveBeenCalledWith({ id: 'abc-123' });
      expect(onDeleted).toHaveBeenCalledWith('abc-123');
    });
  });

  it('does not delete when confirmation is declined', async () => {
    const api = installApi();
    const onDeleted = vi.fn();
    const { getByTestId } = render(
      <HistoryItem
        item={baseItem}
        now={fixedNow}
        onDeleted={onDeleted}
        confirmFn={() => false}
      />
    );
    fireEvent.click(getByTestId('history-item-delete'));
    // Allow any microtasks to flush
    await new Promise((r) => setTimeout(r, 0));
    expect(api.history.delete).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('asks with the native sheet, never with window.confirm', async () => {
    const api = installApi();
    api.dialog.confirm.mockResolvedValueOnce(false);
    const windowConfirm = vi.fn(() => true);
    window.confirm = windowConfirm;
    const { getByTestId } = render(<HistoryItem item={baseItem} now={fixedNow} />);
    fireEvent.click(getByTestId('history-item-delete'));
    await act(async () => undefined);
    expect(api.dialog.confirm).toHaveBeenCalledWith({
      message: 'Delete this recording?',
      detail: "This can't be undone.",
      confirmLabel: 'Delete',
      destructive: true,
    });
    expect(api.history.delete).not.toHaveBeenCalled();

    fireEvent.click(getByTestId('history-item-delete'));
    await waitFor(() => expect(api.history.delete).toHaveBeenCalledWith({ id: 'abc-123' }));
    expect(windowConfirm).not.toHaveBeenCalled();
  });

  it('says so when a delete fails', async () => {
    installApi({ delete: vi.fn().mockResolvedValue({ error: 'io' }) });
    const onDeleted = vi.fn();
    const { getByTestId, findByRole } = render(
      <HistoryItem item={baseItem} onDeleted={onDeleted} />
    );
    fireEvent.click(getByTestId('history-item-delete'));
    expect((await findByRole('alert')).textContent).toBe("Couldn't delete the recording. Try again.");
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it.each([
    ['a Kokoro item', { model: 'kokoro' }, 'Heart · English · 1.0× · 0:05 · 3 minutes ago'],
    [
      'a German item',
      { model: 'kartoffel-nano', voice: 'f01', speed: 1.25, sampleRate: 48000, partial: true },
      'Female 01 · German · 1.25× · 0:02 · 3 minutes agoPartial',
    ],
    ['a legacy item', {}, 'Heart · English · 1.0× · 0:05 · 3 minutes ago'],
  ])('describes %s', (_, extra, expected) => {
    installApi();
    const { container } = render(<HistoryItem item={{ ...baseItem, ...extra }} now={fixedNow} />);
    expect(container.querySelector('.history-item-meta')?.textContent).toBe(expected);
  });

  it('shows the audio length, with the synthesis time in a tooltip', () => {
    installApi();
    const { getByText } = render(
      <HistoryItem item={{ ...baseItem, sampleCount: 19.8 * 24000, durationMs: 2140 }} />
    );
    // Rounded down, as in the player.
    expect(getByText('0:19').title).toBe('Generated in 2.1 s');
  });

  it('asks for the item to be played on Play click', () => {
    const api = installApi();
    const onPlay = vi.fn();
    const { getByTestId, container } = render(
      <HistoryItem item={baseItem} now={fixedNow} onPlay={onPlay} />
    );
    fireEvent.click(getByTestId('history-item-play'));
    expect(onPlay.mock.calls).toEqual([[baseItem]]);
    expect(api.history.readWav).not.toHaveBeenCalled();
    expect(container.querySelector('audio')).toBeNull();
  });

  it('refuses Play during a generation and says why', () => {
    installApi();
    const onPlay = vi.fn();
    const { getByTestId } = render(
      <HistoryItem item={baseItem} now={fixedNow} onPlay={onPlay} playBlocked />
    );
    const play = getByTestId('history-item-play');
    expect(play.getAttribute('aria-disabled')).toBe('true');
    expect(play.title).toBe('Stop the current generation first');
    fireEvent.click(play);
    expect(onPlay).not.toHaveBeenCalled();
  });

  it('keeps Re-use Text off while a generation locks the draft', () => {
    installApi();
    useAppStore.setState({ pendingGenerate: null });
    const { getByTestId } = render(<HistoryItem item={baseItem} now={fixedNow} playBlocked />);
    const reuse = getByTestId('history-item-reuse');
    expect(reuse.getAttribute('aria-disabled')).toBe('true');
    expect(reuse.title).toBe('Stop the current generation first');
    fireEvent.click(reuse);
    expect(useAppStore.getState().pendingGenerate).toBeNull();
  });

  it('passes speed and emotion on with Re-use Text, and shows the emotion', () => {
    installApi();
    useAppStore.setState({ pendingGenerate: null });
    const params = { emotion: 'sad', strength: 0.5 };
    const german = { ...baseItem, model: 'kartoffel-nano', voice: 'f01', speed: 1.25, params };
    const { getByTestId, container, rerender } = render(<HistoryItem item={german} now={fixedNow} />);
    const meta = () => container.querySelector('.history-item-meta')?.textContent;
    expect(meta()).toBe('Female 01 · German · 1.25× · Sad · 0:05 · 3 minutes ago');
    fireEvent.click(getByTestId('history-item-reuse'));
    expect(useAppStore.getState().pendingGenerate).toMatchObject({
      text: longText,
      voice: 'kartoffel-nano:f01',
      speed: 1.25,
      params,
    });
    rerender(
      <HistoryItem item={{ ...german, params: { emotion: 'neutral' } }} now={fixedNow} />
    );
    expect(meta()).not.toContain('Neutral');
  });

  it('pauses and resumes the loaded recording instead of starting it over', () => {
    installApi();
    const onPlay = vi.fn();
    const toggle = vi.fn();
    usePlayerStore.setState({ playing: true, controls: { toggle, seek: vi.fn() } });
    const { getByTestId, rerender } = render(<HistoryItem item={baseItem} onPlay={onPlay} loaded />);
    const play = getByTestId('history-item-play');
    expect(play.getAttribute('aria-label')).toMatch(/^Pause “Hello, world/);
    fireEvent.click(play);
    act(() => usePlayerStore.setState({ playing: false }));
    expect(play.getAttribute('aria-label')).toMatch(/^Play “/);
    fireEvent.click(play);
    expect(toggle).toHaveBeenCalledTimes(2);
    expect(onPlay).not.toHaveBeenCalled();

    // Another row stays a plain Play button.
    act(() => usePlayerStore.setState({ playing: true }));
    rerender(<HistoryItem item={baseItem} onPlay={onPlay} />);
    expect(play.getAttribute('aria-label')).toMatch(/^Play “/);
    fireEvent.click(play);
    expect(onPlay).toHaveBeenCalledTimes(1);
    usePlayerStore.setState(usePlayerStore.getInitialState());
  });

  it('names every control after the recording', () => {
    installApi();
    const { container } = render(<HistoryItem item={baseItem} />);
    const names = [...container.querySelectorAll('article, button, select')].map((el) =>
      el.getAttribute('aria-label')
    );
    const start = '“Hello, world. This is a test of the…”';
    expect(names).toEqual([
      start,
      `Play ${start}`,
      `Re-use Text ${start}`,
      `Save As… ${start}`,
      `Delete ${start}`,
    ]);
  });

  it('says when the audio belongs to the Studio script', async () => {
    const api = installApi();
    const audio = { itemId: 'abc-123', key: 'k' };
    useStudioStore.setState({
      blocks: [
        { id: 'a', speaker: 'Anna', text: 'x' },
        { id: 'b', speaker: 'Anna', text: 'y', audio },
      ],
    });
    const { getByTestId } = render(<HistoryItem item={baseItem} />);
    fireEvent.click(getByTestId('history-item-delete'));
    await act(async () => undefined);
    expect(api.dialog.confirm.mock.calls[0][0].detail).toBe(
      "It is the audio of block 2 in your Studio script. This can't be undone."
    );
    useStudioStore.setState(useStudioStore.getInitialState());
  });

  it('marks the item the player has loaded', () => {
    installApi();
    const { getByTestId } = render(<HistoryItem item={baseItem} now={fixedNow} loaded />);
    expect(getByTestId('history-item').getAttribute('aria-current')).toBe('true');
  });

  describe('Save As', () => {
    const exportItem = vi.fn();
    const cancel = vi.fn();
    const off = vi.fn();
    const subscribe = vi.fn();
    let progress: (fraction: number) => void;

    beforeEach(() => {
      vi.resetAllMocks();
      cancel.mockResolvedValue({ ok: true });
      subscribe.mockImplementation((cb: (e: { fraction: number }) => void) => {
        progress = (fraction) => act(() => cb({ fraction }));
        return off;
      });
    });

    const show = (extra: Partial<HistoryItemType> = {}) => {
      const api = installApi({ export: exportItem } as Partial<ApiMock['history']>);
      Object.assign(api, { export: { cancel }, onExportProgress: subscribe });
      useAppStore.setState({ savedPath: '/old.wav' });
      const view = render(<HistoryItem item={{ ...baseItem, ...extra }} />);
      const saved = () => useAppStore.getState().savedPath;
      const select = view.getByRole('combobox', { name: /^Save As… “Hello, world/ }) as HTMLSelectElement;
      const pick = (value: string) =>
        act(async () => void fireEvent.change(select, { target: { value } }));
      return { ...view, api, select, pick, saved };
    };

    it('saves WAV as before and exports the other formats', async () => {
      exportItem.mockResolvedValue({ ok: true, savedPath: '/x' });
      const { api, select, pick, queryByRole, saved } = show({
        segments: [{ start: 0, end: 5, t0: 0, t1: 1 }],
      });
      expect([...select.options].some((o) => o.disabled)).toBe(false);
      await pick('wav');
      expect(api.history.saveWav).toHaveBeenCalledWith({ id: 'abc-123', destPath: undefined });
      expect(exportItem).not.toHaveBeenCalled();
      expect(saved()).toBe('/tmp/out.wav');
      for (const format of ['m4a', 'flac', 'srt', 'vtt']) {
        await pick(format);
        expect(exportItem).toHaveBeenLastCalledWith({ id: 'abc-123', format });
        expect(select.value).toBe('');
      }
      expect(exportItem).toHaveBeenCalledTimes(4);
      expect(saved()).toBe('/x');
      expect(queryByRole('alert')).toBeNull();
    });

    it('disables subtitles without timings and says why', () => {
      const { select } = show();
      const off = [...select.options].filter((o) => o.disabled);
      expect(off.map((o) => [o.value, o.title])).toEqual([
        ['srt', 'No timings for this recording'],
        ['vtt', 'No timings for this recording'],
      ]);
    });

    it('shows progress, and a cancelled export leaves nothing behind', async () => {
      let finish!: (result: unknown) => void;
      exportItem.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      const { pick, select, getByRole, queryByRole, getByText, saved } = show();
      expect(subscribe).not.toHaveBeenCalled();
      await pick('m4a');
      // The save dialog may still be open: nothing runs that could be cancelled.
      expect(queryByRole('progressbar')).toBeNull();
      expect(queryByRole('button', { name: 'Cancel' })).toBeNull();
      progress(0.5);
      expect(getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
      await pick('flac');
      expect(getByRole('alert').textContent).toMatch(/^Another export is still running\./);
      expect(exportItem).toHaveBeenCalledTimes(1);
      await act(async () => getByText('Cancel').click());
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(select);
      await act(async () => finish({ ok: true, canceled: true }));
      expect(queryByRole('progressbar')).toBeNull();
      expect(queryByRole('alert')).toBeNull();
      expect(off).toHaveBeenCalledTimes(1);
      expect(saved()).toBeNull();
    });

    it('words a failure', async () => {
      exportItem.mockResolvedValueOnce({ error: 'export_busy', message: 'raw' });
      const { pick, getByRole } = show();
      await pick('flac');
      expect(getByRole('alert').textContent).toBe(
        "Couldn't export the recording. Another export is still running. Wait for it to finish, then try again."
      );
    });
  });
});
