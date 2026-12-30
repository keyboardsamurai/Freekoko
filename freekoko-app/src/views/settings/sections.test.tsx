import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { AppSettings, IntegrationsInfo, ShortcutStatus } from '@shared/types';

import { stubDialog } from '../../test/dialog';
import { fullCatalog } from '../../lib/voiceCatalog.fixture';
import { useAppStore } from '../../store/useAppStore';
import { useCatalogStore } from '../../store/useCatalogStore';
import { usePlayerStore } from '../../store/usePlayerStore';
import { usePreviewStore } from '../../store/usePreviewStore';
import { usePronunciationDraftStore } from '../../store/usePronunciationDraftStore';
import { SettingsView } from '../SettingsView';
import { cleanEntries, entryErrors } from './pronunciations';

let settings: AppSettings;
let info: IntegrationsInfo;
let status: ShortcutStatus;

const setSetting = vi.fn();
const setRecording = vi.fn();
const shortcutStatus = vi.fn();
const accessibility = vi.fn();
const install = vi.fn();
const preview = vi.fn();
const confirm = vi.fn();
const writeText = vi.fn();

class FakeAudio {
  static last: FakeAudio;
  onended?: () => void;
  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  constructor(readonly src: string) {
    FakeAudio.last = this;
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  stubDialog();
  vi.stubGlobal('Audio', FakeAudio);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  settings = {
    port: 5002,
    outputDir: '/tmp',
    defaultVoice: 'kokoro:af_heart',
    defaultSpeed: 1,
    launchOnLogin: false,
    autoStartServer: true,
    shortcuts: {
      speakClipboard: 'Control+Alt+S',
      speakSelection: '',
      togglePlayback: 'Control+Alt+P',
      stop: 'Control+Alt+.',
    },
    pronunciations: [],
    voiceBlends: [],
  };
  info = { apiBaseUrl: 'http://127.0.0.1:5002', cli: { installed: false }, accessibility: false };
  status = { speakClipboard: 'ok', speakSelection: 'off', togglePlayback: 'ok', stop: 'ok' };

  setSetting.mockImplementation(async (patch) => (settings = { ...settings, ...patch }));
  setRecording.mockResolvedValue({ ok: true });
  shortcutStatus.mockImplementation(async () => status);
  accessibility.mockResolvedValue({ trusted: false });
  preview.mockResolvedValue({ ok: true, bytes: new Uint8Array(4) });
  writeText.mockResolvedValue(undefined);

  window.electronAPI = {
    settings: { getAll: async () => settings, set: setSetting },
    onSettingsChanged: () => () => undefined,
    shortcuts: { status: shortcutStatus, setRecording },
    integrations: { info: async () => info },
    permissions: { accessibility },
    cli: { install },
    tts: { preview },
    dialog: { confirm },
    app: { getVersion: async () => '0.1.0' },
  } as unknown as Window['electronAPI'];

  useCatalogStore.setState({ catalog: fullCatalog });
  useAppStore.setState({
    currentTab: 'settings',
    status: { state: 'running', port: 5002 },
    audiobook: null,
  });
  usePlayerStore.setState({ generating: false });
  usePreviewStore.setState({ playing: null, error: null });
  usePronunciationDraftStore.setState({ rows: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function section(name: string, pane = name) {
  render(<SettingsView />);
  fireEvent.click(await screen.findByRole('radio', { name: pane }));
  const heading = await screen.findByRole('heading', { level: 3, name });
  await act(async () => {});
  return within(heading.closest('section')!);
}

describe('Shortcuts', () => {
  const stopButton = () => screen.getByRole('button', { name: /^Stop Speaking shortcut/ });
  const press = (key: string, mods = {}) =>
    fireEvent.keyDown(stopButton(), { key, code: `Key${key.toUpperCase()}`, ...mods });

  it('saves a recorded shortcut and shows when macOS refuses it', async () => {
    const view = await section('Shortcuts');
    expect(view.queryByRole('alert')).toBeNull();
    fireEvent.click(stopButton());
    status = { ...status, stop: 'failed' };
    press('x', { ctrlKey: true, altKey: true });

    expect(await view.findByRole('alert')).toHaveTextContent(
      'This shortcut is taken by macOS or another app. Choose another.'
    );
    expect(setSetting).toHaveBeenCalledWith({
      shortcuts: { ...settings.shortcuts, stop: 'Control+Alt+X' },
    });
    expect(stopButton()).toHaveTextContent('⌃⌥X');
    expect(stopButton()).toHaveAccessibleDescription(/is taken by macOS/);
    // Main has to be off "recording" by the time it is asked.
    expect(setRecording.mock.invocationCallOrder.at(-1)).toBeLessThan(
      shortcutStatus.mock.invocationCallOrder.at(-1)!
    );
  });

  it('refuses a shortcut another action has', async () => {
    const view = await section('Shortcuts');
    fireEvent.click(stopButton());
    press('p', { ctrlKey: true, altKey: true });
    expect(view.getByRole('alert')).toHaveTextContent('Already used for Pause/Resume');
    fireEvent.keyDown(stopButton(), { key: 'Escape', code: 'Escape' });
    expect(view.queryByRole('alert')).toBeNull();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('reports a failed save and keeps the old shortcut', async () => {
    setSetting.mockResolvedValue({ error: 'invalid_settings' });
    const view = await section('Shortcuts');
    fireEvent.click(stopButton());
    press('x', { ctrlKey: true });
    expect(await view.findByRole('alert')).toHaveTextContent("Couldn't save.");
    expect(stopButton()).toHaveTextContent('⌃⌥.');
  });

  it('asks for the Accessibility permission and notices when it is given', async () => {
    const view = await section('Shortcuts');
    expect(view.getByText('Needs permission to copy from other apps.')).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Allow…' }));
    expect(accessibility).toHaveBeenCalledWith({ prompt: true });
    expect(await view.findByText(/Turn on freekoko in System Settings/)).toBeInTheDocument();

    info = { ...info, accessibility: true };
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(await view.findByText('Copies the selected text with ⌘C.')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Allow…' })).toBeNull();
  });
});

describe('Shortcuts that need explaining', () => {
  it('says at once that Speak Selection lacks its permission', async () => {
    settings.shortcuts.speakSelection = 'F6';
    const view = await section('Shortcuts');
    expect(view.getByRole('alert')).toHaveTextContent("This shortcut doesn't work yet.");
    info = { ...info, accessibility: true };
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
  });

  it('restores the defaults, which leave VoiceOver its commands', async () => {
    const view = await section('Shortcuts');
    expect(view.getAllByText(/^VoiceOver uses ⌃⌥/)).toHaveLength(3);
    const restore = view.getByRole('button', { name: 'Restore Defaults' });
    fireEvent.click(restore);
    await waitFor(() => expect(view.queryByText(/^VoiceOver uses/)).toBeNull());
    expect(setSetting).toHaveBeenCalledWith({
      shortcuts: {
        speakClipboard: 'Control+Shift+Command+S',
        speakSelection: '',
        togglePlayback: 'Control+Shift+Command+P',
        stop: 'Control+Shift+Command+.',
      },
    });
    expect(restore).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(restore);
    expect(setSetting).toHaveBeenCalledTimes(1);
  });
});

describe('Integrations', () => {
  const copied = async (view: Awaited<ReturnType<typeof section>>, name: string) => {
    fireEvent.click(view.getByRole('button', { name }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    return writeText.mock.lastCall![0] as string;
  };

  it('copies a request that is valid as pasted', async () => {
    info = { ...info, apiBaseUrl: 'http://127.0.0.1:5050' };
    const view = await section('Other apps and scripts', 'Advanced');
    expect(await copied(view, 'Copy API address')).toBe('http://127.0.0.1:5050');
    const button = view.getByRole('button', { name: 'Copy API address' });
    await waitFor(() => expect(button).toHaveTextContent('Copied'));

    writeText.mockClear();
    const curl = await copied(view, 'Copy example request');
    expect(curl).toMatch(/^curl http:\/\/127\.0\.0\.1:5050\/v1\/audio\/speech \\\n/);
    expect(curl).toMatch(/--output speech\.wav$/);
    expect(JSON.parse(/-d '(.*)'/.exec(curl)![1])).toEqual({
      model: 'kokoro',
      input: 'Hello from freekoko.',
      voice: 'af_heart',
      response_format: 'wav',
    });
  });

  it('says so when copying fails', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const view = await section('Other apps and scripts', 'Advanced');
    await copied(view, 'Copy API address');
    expect(await view.findByRole('button', { name: 'Copy API address' })).toHaveTextContent(
      'Couldn’t Copy'
    );
  });

  it('encodes a blend in its link', async () => {
    settings.defaultVoice = 'kokoro:af_heart*0.6+am_adam*0.4';
    const view = await section('Other apps and scripts', 'Advanced');
    const url = await copied(view, 'Copy link: With a voice');
    expect(url).toBe('freekoko://speak?text=Hello%20world&voice=af_heart*0.6%2Bam_adam*0.4');
    expect(new URL(url).searchParams.get('voice')).toBe('af_heart*0.6+am_adam*0.4');
  });

  it('installs the command line tool and gives the missing PATH line', async () => {
    install.mockResolvedValue({ ok: true, path: '/Users/me/.local/bin/freekoko', onPath: false });
    const view = await section('Other apps and scripts', 'Advanced');
    view.getByRole('button', { name: 'Install' }).focus();
    fireEvent.click(view.getByRole('button', { name: 'Install' }));
    expect(view.getByRole('button', { name: 'Installing…' })).toHaveFocus();
    expect(await view.findByText('/Users/me/.local/bin/freekoko')).toBeInTheDocument();
    expect(view.getByText('Installed')).toHaveFocus();
    expect(await copied(view, 'Copy shell profile line')).toBe(
      'export PATH="/Users/me/.local/bin:$PATH"'
    );
    // Only this installation knows about the PATH, so its answer outlives the pane.
    fireEvent.click(screen.getByRole('radio', { name: 'About' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Advanced' }));
    expect(screen.getByRole('button', { name: 'Copy shell profile line' })).toBeInTheDocument();
  });

  it('explains a failed installation and shows an existing one', async () => {
    install.mockResolvedValue({ error: 'cli_exists' });
    const view = await section('Other apps and scripts', 'Advanced');
    fireEvent.click(view.getByRole('button', { name: 'Install' }));
    expect(await view.findByRole('alert')).toHaveTextContent('Another file named “freekoko”');

    info = { ...info, cli: { installed: true, path: '/usr/local/bin/freekoko' } };
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(await view.findByText('/usr/local/bin/freekoko')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Install' })).toBeNull();
  });
});

describe('Pronunciation', () => {
  const field = (name: string) => screen.getByRole('textbox', { name });
  const type = (name: string, value: string) =>
    fireEvent.change(field(name), { target: { value } });
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

  async function openSheet() {
    const view = await section('Pronunciation');
    click('Edit pronunciations');
    return view;
  }

  it('adds rows with Return, drops empty ones and saves', async () => {
    const view = await openSheet();
    expect(view.getByText('No words yet')).toBeInTheDocument();
    expect(field('Word, row 1')).toHaveFocus();
    type('Word, row 1', ' Nguyen ');
    type('Respelling, row 1', 'win');
    fireEvent.keyDown(field('Respelling, row 1'), { key: 'Enter' });
    expect(field('Word, row 2')).toHaveFocus();

    click('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setSetting).toHaveBeenCalledWith({ pronunciations: [{ from: 'Nguyen', to: 'win' }] });
    expect(view.getByText('1 word')).toBeInTheDocument();
  });

  it('flags mistakes and takes the focus to the first', async () => {
    await openSheet();
    type('Word, row 1', 'Nguyen');
    expect(screen.queryByRole('alert')).toBeNull();
    click('Save');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a respelling.');
    expect(field('Respelling, row 1')).toHaveFocus();

    type('Respelling, row 1', 'win');
    click('Add Word');
    type('Word, row 2', 'Nguyen');
    expect(screen.getByRole('alert')).toHaveTextContent('This word is already in the list.');
    expect(field('Word, row 2')).toBeInvalid();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('forgets the edits on Cancel, once confirmed', async () => {
    confirm.mockResolvedValue(true);
    settings.pronunciations = [
      { from: 'a', to: 'b' },
      { from: 'c', to: 'd' },
    ];
    const view = await openSheet();
    click('Remove a');
    expect(screen.getByRole('button', { name: 'Remove c' })).toHaveFocus();
    expect(screen.getAllByRole('textbox', { name: /^Word/ })).toHaveLength(1);
    click('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setSetting).not.toHaveBeenCalled();
    expect(view.getByText('2 words')).toBeInTheDocument();
    click('Edit pronunciations');
    expect(field('Word, row 1')).toHaveValue('a');
    // Nothing changed, nothing to ask.
    click('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each(['Esc', 'Cancel'])('asks before %s drops edits, and stays open if refused', async (how) => {
    confirm.mockResolvedValue(false);
    await openSheet();
    type('Word, row 1', 'Nguyen');
    if (how === 'Esc') fireEvent.keyDown(field('Word, row 1'), { key: 'Escape' });
    else click('Cancel');
    await act(async () => {});
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Discard changes?' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(field('Word, row 1')).toHaveValue('Nguyen');
  });

  it('keeps edits through a tab change and resumes them', async () => {
    const view = await openSheet();
    type('Word, row 1', 'Nguyen');
    type('Respelling, row 1', 'win');
    act(() => useAppStore.getState().setTab('logs'));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useAppStore.getState().setTab('settings'));
    expect(view.getByText('No words yet · Unsaved changes')).toBeInTheDocument();
    click('Edit pronunciations');
    expect(field('Word, row 1')).toHaveValue('Nguyen');
    click('Save');
    expect(await view.findByText('1 word')).toBeInTheDocument();
    expect(setSetting).toHaveBeenCalledWith({ pronunciations: [{ from: 'Nguyen', to: 'win' }] });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps edits when the window goes away, until they are saved', async () => {
    settings.pronunciations = [{ from: 'a', to: 'b' }];
    await openSheet();
    type('Respelling, row 1', '');
    window.dispatchEvent(new Event('pagehide'));
    const saved = localStorage.getItem('freekoko.pronunciation-draft')!;
    cleanup();
    // As the next launch reads it.
    usePronunciationDraftStore.setState({ rows: null });
    window.dispatchEvent(new Event('pagehide'));
    localStorage.setItem('freekoko.pronunciation-draft', saved);
    await usePronunciationDraftStore.persist.rehydrate();

    const view = await openSheet();
    expect(view.getByText('1 word · Unsaved changes')).toBeInTheDocument();
    expect(field('Respelling, row 1')).toHaveValue('');
    type('Respelling, row 1', 'c');
    click('Save');
    expect(await view.findByText('1 word')).toBeInTheDocument();
    expect(usePronunciationDraftStore.getState().rows).toBeNull();
  });

  it('stays open when saving fails', async () => {
    setSetting.mockResolvedValue({ error: 'invalid_settings' });
    await openSheet();
    type('Word, row 1', 'a');
    type('Respelling, row 1', 'b');
    click('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes with its view, or the window would stay blocked', async () => {
    await openSheet();
    act(() => useAppStore.getState().setTab('logs'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('plays a respelling in the default voice until stopped', async () => {
    settings.pronunciations = [{ from: 'Nguyen', to: 'win' }];
    await openSheet();
    click('Preview Nguyen');
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ voiceRef: 'kokoro:af_heart', text: 'win' })
    );
    // The player pauses for this.
    expect(usePreviewStore.getState().playing).not.toBeNull();
    await waitFor(() => expect(FakeAudio.last.play).toHaveBeenCalled());
    click('Stop preview of Nguyen');
    expect(FakeAudio.last.pause).toHaveBeenCalled();
    expect(usePreviewStore.getState().playing).toBeNull();

    click('Preview Nguyen');
    await waitFor(() => expect(FakeAudio.last.pause).not.toHaveBeenCalled());
    await act(async () => {});
    click('Cancel');
    expect(FakeAudio.last.pause).toHaveBeenCalled();
  });

  it('shows why a respelling could not be played, and when none can', async () => {
    settings.pronunciations = [{ from: 'Nguyen', to: 'win' }];
    preview.mockResolvedValue({ error: 'timeout' });
    await openSheet();
    click('Preview Nguyen');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't play.*took too long/);
    act(() => useAppStore.setState({ status: { state: 'idle', port: 5002 } }));
    expect(screen.getByRole('button', { name: 'Preview Nguyen' })).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('entryErrors', () => {
  const text = (from: string, to: string) => entryErrors([{ from, to }])[0]?.text;

  it('applies the limits of main and the sidecar', () => {
    expect(text('a'.repeat(100), 'b'.repeat(200))).toBeUndefined();
    expect(text('a'.repeat(101), 'b')).toBe('Use at most 100 characters.');
    // 51 emoji are 102 UTF-16 units.
    expect(text('😀'.repeat(51), 'b')).toBe('Use at most 100 characters.');
    expect(text('a', 'b'.repeat(201))).toBe('Use at most 200 characters.');
    expect(text('  ', 'b')).toBe('Enter a word.');
    expect(text('a', ' ')).toBe('Enter a respelling.');
    expect(text(' ', ' ')).toBeUndefined();
  });

  it('flags the characters main refuses', () => {
    expect(text('\u200b', 'b')).toBe('This word has no visible characters.');
    expect(text('\u0301', 'b')).toBe('This word has no visible characters.');
    expect(text('a\ud800', 'b')).toBe('One character is damaged. Type it again.');
    expect(text('a', 'b\udc00')).toBe('One character is damaged. Type it again.');
    expect(text('👩‍🚀', 'astronaut')).toBeUndefined();
  });

  it('compares trimmed words, case-sensitively', () => {
    const rows = [
      { from: 'Polish', to: 'x' },
      { from: 'polish', to: 'y' },
      { from: ' Polish ', to: 'z' },
    ];
    expect(entryErrors(rows).map((e) => e?.text)).toEqual([
      undefined,
      undefined,
      'This word is already in the list.',
    ]);
    expect(cleanEntries([...rows.slice(1), { from: ' ', to: '' }])).toEqual([
      { from: 'polish', to: 'y' },
      { from: 'Polish', to: 'z' },
    ]);
  });
});

describe('the saved pronunciation draft', () => {
  const read = async (state: unknown) => {
    localStorage.setItem('freekoko.pronunciation-draft', JSON.stringify({ state, version: 0 }));
    await usePronunciationDraftStore.persist.rehydrate();
    return usePronunciationDraftStore.getState().rows;
  };

  it('is written as it is edited', () => {
    usePronunciationDraftStore.getState().setRows([{ from: 'x', to: '' }]);
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem('freekoko.pronunciation-draft')!).state).toEqual({
      rows: [{ from: 'x', to: '' }],
    });
  });

  it('is checked row by row when read', async () => {
    expect(await read({ rows: [{ from: 'a', to: 'b', x: 1 }, { from: 1, to: 'b' }, null] })).toEqual([
      { from: 'a', to: 'b' },
    ]);
    expect(await read({ rows: [] })).toEqual([]);
    for (const bad of [null, 5, {}, { rows: 'x' }, { rows: [7] }]) expect(await read(bad)).toBeNull();
    const many = Array.from({ length: 600 }, (_, i) => ({ from: `w${i}`, to: 'x' }));
    expect(await read({ rows: many })).toHaveLength(500);
  });
});
