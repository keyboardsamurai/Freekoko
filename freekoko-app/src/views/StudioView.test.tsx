import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { friendlyError } from '../lib/errors';
import type { HistoryItem, TtsRequest } from '../lib/types';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { stubDialog } from '../test/dialog';
import { stubPopover } from '../test/popover';
import { ShellNotices } from '../components/ShellNotices';
import { StudioView } from './StudioView';

const generate = vi.fn();
const exportStudio = vi.fn();
const cancelExport = vi.fn();
const confirm = vi.fn();
const listHistory = vi.fn();
let exportProgress: ((e: { fraction: number }) => void) | undefined;
let made = 0;

const item = (id: string): HistoryItem => ({
  id,
  createdAt: '2026-04-15T00:00:00Z',
  text: id,
  voice: 'af_heart',
  speed: 1,
  sampleCount: 24000,
  durationMs: 1000,
  wavFilename: `${id}.wav`,
  previewText: id,
});

beforeEach(() => {
  stubDialog();
  stubPopover();
  localStorage.clear();
  made = 0;
  exportProgress = undefined;
  generate.mockReset().mockImplementation(async (_req: TtsRequest) => ({
    ok: true,
    item: item(`item-${++made}`),
    wavPath: '/x.wav',
  }));
  exportStudio.mockReset().mockResolvedValue({ ok: true, savedPath: '/out.m4a' });
  cancelExport.mockReset().mockResolvedValue({ ok: true });
  confirm.mockReset().mockResolvedValue(true);
  listHistory.mockReset().mockImplementation(async () => useHistoryStore.getState().items);
  useStudioStore.setState(useStudioStore.getInitialState());
  useHistoryStore.setState(useHistoryStore.getInitialState());
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useAppStore.setState({ currentTab: 'studio', savedPath: null, status: { state: 'running', port: 5002 } });
  useCatalogStore.setState({ catalog: fullCatalog, live: true });
  useVoiceStore.setState({ ...useVoiceStore.getInitialState(), defaultVoice: 'kokoro:af_heart' });
  window.electronAPI = {
    tts: { generate },
    history: { list: listHistory },
    studio: { export: exportStudio },
    export: { cancel: cancelExport },
    dialog: { confirm },
    settings: { getAll: async () => ({ defaultSpeed: 1 }) },
    onSettingsChanged: () => () => undefined,
    onExportProgress: (cb: typeof exportProgress) => {
      exportProgress = cb;
      return () => (exportProgress = undefined);
    },
  } as unknown as Window['electronAPI'];
});
afterEach(cleanup);

async function show(...blocks: [speaker: string, text: string][]) {
  useStudioStore.getState().setScript(blocks.map(([speaker, text]) => ({ speaker, text })));
  render(
    <>
      <ShellNotices />
      <StudioView />
    </>
  );
  await act(async () => undefined);
}

const studio = () => useStudioStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => act(async () => button(name).click());
const row = (n: number) => screen.getByRole('listitem', { name: `Block ${n}` });
const text = (n: number) => screen.getByRole('textbox', { name: `Text of block ${n}` });
const press = (init: KeyboardEventInit, target: Element = document.body) =>
  act(async () => {
    fireEvent.keyDown(target, init);
  });
const THREE: [string, string][] = [['Anna', 'One'], ['Ben', 'Two'], ['Anna', 'Three']];

describe('Play All', () => {
  it('scrolls to the block being spoken, but not while someone writes', async () => {
    const scrolled = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(function (this: HTMLElement) {
        seen.push(this.getAttribute('aria-label'));
      });
    const seen: (string | null)[] = [];
    await show(...THREE);
    await click(/Generate All/);
    await click('Play All');
    expect(seen).toEqual(['Block 1']);
    text(1).focus();
    act(() => usePlayerStore.getState().skip(1));
    expect(seen).toEqual(['Block 1']);
    text(1).blur();
    // In another view nothing scrolls; it catches up afterwards.
    act(() => useAppStore.setState({ currentTab: 'history' }));
    act(() => usePlayerStore.getState().skip(1));
    expect(seen).toEqual(['Block 1']);
    act(() => useAppStore.setState({ currentTab: 'studio' }));
    expect(seen).toEqual(['Block 1', 'Block 3']);
    scrolled.mockRestore();
  });
});

describe('empty state', () => {
  it('turns a pasted script into blocks', async () => {
    await show();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Anna: Hello.\nBen: Hi.\nAll good?' },
    });
    await click('Create Script');
    expect(text(1)).toHaveValue('Hello.');
    expect(text(1)).toHaveFocus();
    expect(text(2)).toHaveValue('Hi.\nAll good?');
    expect(screen.getByRole('combobox', { name: 'Speaker of block 2' })).toHaveValue('Ben');
  });

  it('shows who it takes for a speaker, and lets the user say no', async () => {
    await show();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Anna: Listen.\nThe reason is simple: money\nAnna: Yes.' },
    });
    expect(screen.getByRole('checkbox', { name: 'Anna (2 lines)' })).toBeChecked();
    const phrase = screen.getByRole('checkbox', { name: 'The reason is simple (1 line)' });
    expect(phrase).not.toBeChecked();
    fireEvent.click(phrase);
    expect(phrase).toBeChecked();
    fireEvent.click(phrase);
    await click('Create Script');
    expect(text(1)).toHaveValue('Listen.\nThe reason is simple: money');
    expect(studio().blocks).toHaveLength(2);
  });

  it('takes the text of a dropped file, and says why it refuses one', async () => {
    await show();
    const drop = (name: string) =>
      act(async () => {
        const files = [new File(['Anna: Hello.'], name)];
        fireEvent.drop(screen.getByRole('textbox'), { dataTransfer: { types: ['Files'], files } });
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    await drop('a.pdf');
    expect(screen.getByRole('alert')).toHaveTextContent('Only text files');
    await drop('a.txt');
    expect(screen.getByRole('textbox')).toHaveValue('Anna: Hello.');
  });

  it('never offers to throw a pasted text away, and says why Create Script is off', async () => {
    await show();
    expect(button('Create Script')).toHaveAccessibleDescription('Paste a script first.');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Anna:' } });
    expect(screen.queryByRole('button', { name: 'Start with an Empty Block' })).toBeNull();
    await click('Create Script');
    expect(screen.getByRole('alert')).toHaveTextContent('nothing for them to say');
  });

  it('refuses a script that is too long instead of cutting it', async () => {
    await show();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Anna: Hi.\n'.repeat(501) } });
    await click('Create Script');
    expect(screen.getByRole('alert')).toHaveTextContent('501 blocks');
    expect(studio().blocks).toEqual([]);
  });

  it('starts with an empty block', async () => {
    await show();
    await click('Start with an Empty Block');
    expect(text(1)).toHaveFocus();
    expect(row(1)).toHaveTextContent('No text');
  });
});

describe('generating', () => {
  it('⌘↩ generates all, from inside a text too, and shows the outcome per block', async () => {
    generate.mockImplementationOnce(async () => ({ error: 'timeout' }));
    await show(...THREE);
    expect(row(1)).toHaveTextContent('Not generated');
    await press({ key: 'Enter', metaKey: true }, text(1));
    expect(within(row(1)).getByRole('alert')).toHaveTextContent(friendlyError('timeout'));
    expect(row(2)).toHaveTextContent('Ready');
    fireEvent.change(text(2), { target: { value: 'Two!' } });
    expect(row(2)).toHaveTextContent('Changed');
    await click('Regenerate block 3');
    expect(generate).toHaveBeenCalledTimes(4);
  });

  it('shows progress, and Stop and Escape end the run', async () => {
    let finish!: () => void;
    generate.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r({ ok: true, item: item('a'), wavPath: '/a' })))
    );
    await show(...THREE);
    await click(/Generate All/);
    expect(screen.getByText('Generating 1 of 3')).toBeInTheDocument();
    expect(row(1)).toHaveTextContent('Generating…');
    expect(screen.getByRole('progressbar')).toHaveAttribute('data-busy');
    expect(button('Stop After This Block')).toBeInTheDocument();
    await press({ key: 'Escape' });
    expect(screen.getByText('Stopping after block 1 of 3')).toBeInTheDocument();
    await act(async () => finish());
    expect(generate).toHaveBeenCalledTimes(1);
    expect(row(1)).toHaveTextContent('Ready');
    expect(button(/Generate All/)).not.toHaveAttribute('aria-disabled');
  });

  it('shows a failure in the header, and the first one when the run is over', async () => {
    const seen: (string | null)[] = [];
    const scrolled = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(function (this: HTMLElement) {
        seen.push(this.getAttribute('aria-label'));
      });
    const fail = async () => ({ error: 'timeout' });
    generate.mockImplementationOnce(async () => ({ ok: true, item: item('a'), wavPath: '/a' }));
    generate.mockImplementationOnce(fail).mockImplementationOnce(fail);
    await show(...THREE);
    await click(/Generate All/);
    expect(row(2).querySelector('.studio-block-head')).toHaveTextContent('Failed');
    const alert = within(row(2)).getByRole('alert');
    expect(alert.compareDocumentPosition(text(2)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(seen).toEqual(['Block 2']);
    // Someone who writes meanwhile stays where they are.
    generate.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r));
      fireEvent.input(text(3), { target: { value: 'Three, longer' } });
      return fail();
    });
    generate.mockImplementationOnce(fail);
    await click(/Generate All/);
    await vi.waitFor(() => expect(studio().running).toBe(false));
    expect(seen).toEqual(['Block 2']);
    scrolled.mockRestore();
  });

  it('says that it waits for the server, and Stop ends that', async () => {
    generate.mockResolvedValue({ error: 'tts_failed' });
    await show(...THREE);
    act(() => useAppStore.setState({ status: { state: 'running', port: 5002 } }));
    await click(/Generate All/);
    act(() => useAppStore.setState({ status: { state: 'crashed', port: 5002 } }));
    expect(document.querySelector('.studio-strip')).toHaveTextContent('Waiting for the server…');
    expect(row(1)).not.toHaveTextContent('Generating…');
    await click('Stop');
    await vi.waitFor(() => expect(studio().running).toBe(false));
    expect(studio()).toMatchObject({ runError: null, errors: {}, outcome: 'Stopped. 0 blocks generated' });
  });

  it('needs the server', async () => {
    await show(...THREE);
    act(() => useAppStore.setState({ status: { state: 'idle', port: 5002 } }));
    expect(button(/Generate All/)).toHaveAttribute('aria-disabled', 'true');
    await press({ key: 'Enter', metaKey: true });
    expect(generate).not.toHaveBeenCalled();
  });

  it('offers another try when the recordings could not be read', async () => {
    listHistory.mockResolvedValueOnce({ error: 'ipc_failed' });
    await show(...THREE);
    expect(row(1)).not.toHaveTextContent('Not generated');
    await click('Try Again');
    expect(row(1)).toHaveTextContent('Not generated');
  });

  it('goes on when the History view read the recordings after all', async () => {
    listHistory.mockResolvedValueOnce({ error: 'ipc_failed' });
    await show(...THREE);
    await act(async () => void (await useHistoryStore.getState().loadHistory()));
    expect(row(1)).toHaveTextContent('Not generated');
    expect(button(/Generate All/)).not.toHaveAttribute('aria-disabled');
  });
});

it('says before a run that it will push recordings out of History', async () => {
  const full = (n: number) => Array.from({ length: n }, (_, i) => item(`old-${i}`));
  useHistoryStore.setState({ items: full(497) });
  await show(...THREE);
  expect(screen.queryByText(/^History keeps/)).toBeNull();
  act(() => useHistoryStore.setState({ items: full(499) }));
  const warning =
    'History keeps the newest 500 recordings. Generating these 3 blocks deletes the 2 oldest. Save the ones you want to keep.';
  expect(screen.getByText(/^History keeps/)).toHaveTextContent(warning);
  expect(button(/Generate All/)).toHaveAccessibleDescription(expect.stringContaining(warning));
  await click(/Generate All/);
  expect(screen.queryByText(/^History keeps/)).toBeNull();
});

describe('playing', () => {
  it('plays the blocks in order and marks the current one', async () => {
    await show(...THREE);
    await click(/Generate All/);
    await click('Play All');
    expect(usePlayerStore.getState().queue.map((i) => i.id)).toEqual(['item-1', 'item-2', 'item-3']);
    expect(row(1)).toHaveAttribute('aria-current', 'true');
    act(() => usePlayerStore.getState().ended());
    expect(row(1)).not.toHaveAttribute('aria-current');
    expect(row(2)).toHaveAttribute('aria-current', 'true');
    await click('Play block 3');
    expect(usePlayerStore.getState()).toMatchObject({ queue: [], item: { id: 'item-3' } });
  });

  it('says what is missing and offers the ready blocks', async () => {
    await show(...THREE);
    await click('Generate block 3');
    await click('Generate block 1');
    expect(button('Play All')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Play All')).toHaveAccessibleDescription(
      '1 block not generated. Generate to export.'
    );
    await click('Play All');
    expect(usePlayerStore.getState().queue).toEqual([]);
    await click('Play the 2 Ready Blocks');
    expect(usePlayerStore.getState().queue.map((i) => i.id)).toEqual(['item-2', 'item-1']);
  });

  it('counts a block as not generated once its recording is gone, and says why', async () => {
    await show(...THREE);
    await click(/Generate All/);
    expect(screen.queryByText(/keeps the newest 500/)).toBeNull();
    act(() => useHistoryStore.setState({ items: [] }));
    expect(row(1)).toHaveTextContent('Not generated');
    expect(screen.getByText(/keeps the newest 500/)).toBeInTheDocument();
  });
});

describe('export', () => {
  it('is off while a block is missing or changed', async () => {
    await show(...THREE);
    expect(button('Export…')).toHaveAccessibleDescription(
      '3 blocks not generated. Generate to export.'
    );
    await click(/Generate All/);
    expect(button('Export…')).not.toHaveAttribute('aria-disabled');
    fireEvent.change(text(1), { target: { value: 'One!' } });
    expect(button('Export…')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('1 block changed. Generate to export.')).toBeInTheDocument();
    expect(button('Play block 1')).toHaveAttribute('title', 'Play the previous version');
    await click('Export…');
    expect(screen.queryByRole('dialog', { name: 'Export Script' })).toBeNull();
  });

  async function submit() {
    await show(...THREE, ['Ben', ' ']);
    await click(/Generate All/);
    await click('Export…');
    const sheet = within(screen.getByRole('dialog', { name: 'Export Script' }));
    expect(sheet.getByRole('textbox', { name: 'Title' })).toHaveValue('One');
    expect(sheet.getByRole('spinbutton')).toHaveValue(0.3);
    fireEvent.change(sheet.getByRole('spinbutton'), { target: { value: '0.45' } });
    fireEvent.click(sheet.getByRole('radio', { name: 'FLAC' }));
    await act(async () => sheet.getByRole('button', { name: 'Export…' }).click());
  }

  it('sends the recordings in order, shows progress and can be cancelled', async () => {
    let finish!: (res: unknown) => void;
    exportStudio.mockImplementation(() => new Promise((r) => (finish = r)));
    await submit();
    expect(exportStudio).toHaveBeenCalledWith({
      itemIds: ['item-1', 'item-2', 'item-3'],
      format: 'flac',
      title: 'One',
      gapMs: 450,
    });
    expect(screen.queryByRole('dialog', { name: 'Export Script' })).toBeNull();
    act(() => exportProgress!({ fraction: 0.5 }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    await click('Cancel');
    expect(cancelExport).toHaveBeenCalled();
    await act(async () => finish({ ok: true, canceled: true }));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(exportProgress).toBeUndefined();
  });

  it('opens with ⌘S, which never reaches the player', async () => {
    const player = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
    window.addEventListener('keydown', player);
    await show(...THREE);
    const save = { key: 's', metaKey: true, cancelable: true };
    await press(save);
    expect(screen.queryByRole('dialog', { name: 'Export Script' })).toBeNull();
    await click(/Generate All/);
    await press(save, text(1));
    expect(screen.getByRole('dialog', { name: 'Export Script' })).toBeInTheDocument();
    expect(player.mock.results.map((r) => r.value)).toEqual([true, true]);
    await press({ key: 'Escape' });
    act(() => useAppStore.setState({ currentTab: 'history' }));
    await press(save);
    expect(player.mock.results.at(-1)!.value).toBe(false);
    window.removeEventListener('keydown', player);
  });

  it('names the saved file until it is dismissed or the next export begins', async () => {
    await submit();
    expect(screen.getByText('Saved out.m4a')).toBeInTheDocument();
    expect(button('Show in Finder')).toBeInTheDocument();
    await click('Export…');
    exportStudio.mockResolvedValue({ ok: true, canceled: true });
    const sheet = within(screen.getByRole('dialog', { name: 'Export Script' }));
    await act(async () => sheet.getByRole('button', { name: 'Export…' }).click());
    expect(screen.queryByText('Saved out.m4a')).toBeNull();
  });

  it('reports a failure', async () => {
    exportStudio.mockResolvedValue({ error: 'encode_failed' });
    await submit();
    expect(screen.getByRole('alert')).toHaveTextContent(friendlyError('encode_failed'));
  });
});

describe('editing', () => {
  it('lists each speaker once in the cast, with the default voice until one is chosen', async () => {
    await show(...THREE);
    const anna = screen.getByRole('group', { name: 'Anna' });
    expect(anna).toHaveTextContent('Heart');
    expect(anna).toHaveTextContent('Default voice');
    act(() => studio().setVoice('Anna', 'kartoffel-nano:m10'));
    expect(anna).toHaveTextContent('Male 10');
    await click('Use the default voice for Anna');
    expect(studio().cast).toEqual([]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Speaker of block 3' }), {
      target: { value: 'Cleo' },
    });
    expect(screen.getByRole('group', { name: 'Cleo' })).toBeInTheDocument();
  });

  it("changes the script's speed and default voice", async () => {
    await show(...THREE);
    await click(/Generate All/);
    // Generate saves its own voice and speed as the defaults.
    act(() => useVoiceStore.setState({ defaultVoice: 'kokoro:am_adam' }));
    expect(row(1)).toHaveTextContent('Ready');
    fireEvent.change(screen.getByRole('slider', { name: 'Speed' }), { target: { value: '1.2' } });
    expect(studio().speed).toBe(1.2);
    expect(row(1)).toHaveTextContent('Changed');

    const picker = within(screen.getByRole('group', { name: 'Default voice' }));
    await act(async () => picker.getByRole('button', { name: /Voice/ }).click());
    await act(async () => picker.getAllByRole('option', { name: /Male 10/ })[0]!.click());
    expect(studio().defaultVoice).toBe('kartoffel-nano:m10');
    expect(screen.getByRole('group', { name: 'Anna' })).toHaveTextContent('Male 10');
  });

  it('lets the user replace a blend that was edited since', async () => {
    await show(...THREE);
    act(() => studio().setVoice('Anna', 'kokoro:af_heart*0.5+af_sky*0.5'));
    const anna = within(screen.getByRole('group', { name: 'Anna' }));
    await act(async () => anna.getByRole('button', { name: /Voice/ }).click());
    await act(async () => anna.getAllByRole('option', { name: /Male 10/ })[0]!.click());
    expect(studio().cast).toEqual([{ name: 'Anna', voice: 'kartoffel-nano:m10' }]);
  });

  it('keeps an edited blend as a voice, but reports a voice that is gone', async () => {
    await show(...THREE);
    act(() => {
      studio().setVoice('Anna', 'kokoro:af_heart*0.5+af_sky*0.5');
      studio().setVoice('Ben', 'kokoro:af_gone');
    });
    expect(screen.getByRole('group', { name: 'Anna' })).not.toHaveTextContent('not found');
    expect(screen.getByRole('group', { name: 'Ben' })).toHaveTextContent('af_gone not found');
  });

  it("offers a block its model's settings and sends them", async () => {
    await show(...THREE);
    expect(screen.queryByRole('button', { name: /Voice settings/ })).toBeNull();
    act(() => studio().setVoice('Ben', 'kartoffel-nano:m10'));
    await click('Voice settings of block 2');
    fireEvent.change(screen.getByRole('combobox', { name: 'Emotion' }), {
      target: { value: 'happy' },
    });
    expect(button('Voice settings of block 2: happy')).toBeInTheDocument();
    await click('Generate block 2');
    expect(generate).toHaveBeenCalledWith({
      text: 'Two',
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1,
      params: { emotion: 'happy' },
    });
  });

  it('moves with ⌃⌘ and the arrows, and leaves ⌥ to the text', async () => {
    await show(...THREE);
    const order = () => studio().blocks.map((b) => b.text);
    act(() => text(1).focus());
    await press({ key: 'ArrowDown', altKey: true }, text(1));
    await press(
      { key: 'ArrowDown', altKey: true },
      screen.getByRole('combobox', { name: 'Speaker of block 1' })
    );
    expect(order()).toEqual(['One', 'Two', 'Three']);
    await press({ key: 'ArrowDown', ctrlKey: true, metaKey: true }, text(1));
    expect(order()).toEqual(['Two', 'One', 'Three']);
    expect(text(2)).toHaveFocus();
    await press({ key: 'ArrowUp', altKey: true }, button('Play block 2'));
    expect(order()).toEqual(['One', 'Two', 'Three']);
  });

  it('splits a long paste and keeps the caret with it', async () => {
    await show(...THREE);
    const long = 'The quick brown fox. '.repeat(450).trim();
    fireEvent.change(text(1), { target: { value: long } });
    expect(studio().blocks).toHaveLength(4);
    expect(`${studio().blocks[0]!.text} ${studio().blocks[1]!.text}`).toBe(long);
    expect(text(2)).toHaveFocus();
    expect(screen.getByText(/the text was split into 2/)).toBeInTheDocument();
    await press({ key: 'z', metaKey: true }, text(2));
    expect(text(1)).toHaveValue('One');
    expect(text(1)).toHaveFocus();
  });

  it('renames a speaker in the cast once the name is complete', async () => {
    await show(...THREE);
    act(() => studio().setVoice('Anna', 'kartoffel-nano:m10'));
    const name = screen.getByRole('textbox', { name: 'Name of Anna' });
    act(() => name.focus());
    fireEvent.change(name, { target: { value: 'Be' } });
    await press({ key: 'Escape' }, name);
    expect(name).toHaveValue('Anna');
    fireEvent.change(name, { target: { value: 'Annabel' } });
    expect(studio().blocks[0]!.speaker).toBe('Anna');
    await press({ key: 'Enter' }, name);
    expect(studio().blocks.map((b) => b.speaker)).toEqual(['Annabel', 'Ben', 'Annabel']);
    expect(screen.getByRole('group', { name: 'Annabel' })).toHaveTextContent('Male 10');
    expect(name).toHaveFocus();
    // Leaving the field renames too, and must not pull the focus back.
    fireEvent.change(name, { target: { value: 'Anne' } });
    act(() => text(1).focus());
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(studio().blocks[0]!.speaker).toBe('Anne');
    expect(text(1)).toHaveFocus();
  });

  it('merges a speaker into another, and back', async () => {
    await show(...THREE);
    const merge = screen.getByRole('combobox', { name: 'Merge Ben into another speaker' });
    act(() => merge.focus());
    fireEvent.change(merge, { target: { value: 'Anna' } });
    await vi.waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Name of Anna' })).toHaveFocus()
    );
    expect(screen.queryByRole('group', { name: 'Ben' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Merge/ })).toBeNull();
    await click('Undo');
    expect(screen.getByRole('group', { name: 'Ben' })).toBeInTheDocument();
  });

  it('asks before it removes text, then focuses the next block', async () => {
    await show(...THREE);
    confirm.mockResolvedValueOnce(false);
    await click('Remove block 2');
    expect(studio().blocks).toHaveLength(3);
    await click('Remove block 2');
    expect(text(2)).toHaveValue('Three');
    expect(text(2)).toHaveFocus();
    await click('Remove block 2');
    expect(text(1)).toHaveFocus();
    await click('Add Block');
    expect(text(2)).toHaveFocus();
    confirm.mockClear();
    await click('Remove block 2');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('starts a new script but keeps the cast', async () => {
    await show(...THREE);
    act(() => studio().setVoice('Ben', 'kokoro:am_adam'));
    await click('New Script…');
    expect(studio()).toMatchObject({ blocks: [], cast: [{ name: 'Ben' }] });
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('⌘Z undoes a removal, unless something was typed since', async () => {
    await show(...THREE);
    const undo = { key: 'z', metaKey: true };
    await click('Remove block 2');
    await press(undo, text(2));
    expect(text(2)).toHaveValue('Two');
    expect(text(2)).toHaveFocus();
    await click('Remove block 2');
    fireEvent.input(text(1), { target: { value: 'One!' } });
    await press(undo, text(1));
    expect(studio().blocks).toHaveLength(2);
    await press(undo);
    expect(studio().blocks.map((b) => b.text)).toEqual(['One!', 'Two', 'Three']);
  });

  it('brings a script back without losing what is in the paste box', async () => {
    await show(...THREE);
    await click('New Script…');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Cleo: New.' } });
    await click('Undo');
    expect(studio().blocks).toHaveLength(3);
    expect(text(1)).toHaveFocus();
    await click('New Script…');
    expect(screen.getByRole('textbox')).toHaveValue('Cleo: New.');
  });
});

it('marks each block with the language of its voice', async () => {
  await show(['Anna', 'Hallo'], ['Ben', 'Hello'], ['Anna', '']);
  act(() => studio().setVoice('Anna', 'kartoffel-nano:f01'));
  expect(text(1).lang).toMatch(/^de/);
  expect(text(2).lang).toMatch(/^en/);
  expect(text(3)).not.toHaveAttribute('lang');
});

it('keeps the focus in the view when a strip is dismissed', async () => {
  await show(['Anna', 'Hallo']);
  act(() => useStudioStore.setState({ runError: 'No luck.' }));
  button('Dismiss').focus();
  await click('Dismiss');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Export…')).toHaveFocus();
});
