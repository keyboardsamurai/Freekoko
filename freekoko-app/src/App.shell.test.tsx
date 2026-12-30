import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { App } from './App';
import { useAppStore } from './store/useAppStore';
import { showSpeakError } from './lib/speak';
import { useHistoryStore } from './store/useHistoryStore';
import { usePlayerStore } from './store/usePlayerStore';
import { useStudioStore } from './store/useStudioStore';
import type { AppSettings, HistoryItem, LogEntry, ServerStatus } from './lib/types';
import type { AudiobookState, MenuCommand, NavigatePayload, TtsErrorEvent } from '@shared/types';

const settings: AppSettings = {
  port: 5002,
  outputDir: '/tmp/out',
  defaultVoice: 'kokoro:af_heart',
  defaultSpeed: 1,
  launchOnLogin: false,
  autoStartServer: true,
  shortcuts: { speakClipboard: '', speakSelection: '', togglePlayback: '', stop: '' },
  pronunciations: [],
  voiceBlends: [],
};

let navigate: (p: NavigatePayload) => void;
let pushStatus: (s: ServerStatus) => void;
let ttsError: ((e: TtsErrorEvent) => void)[];
let pushLog: (e: LogEntry) => void;
let changeSettings: (s: AppSettings) => void;
const listHistory = vi.fn();
const abort = vi.fn();
let menuCommand: (c: MenuCommand) => void;
const setMenu = vi.fn();
const chooseFiles = vi.fn();
const importBook = vi.fn();

const off = () => undefined;
const never = () => off;

function item(id: string): HistoryItem {
  return {
    id,
    createdAt: '2026-04-15T00:00:00Z',
    text: id,
    voice: 'af_heart',
    speed: 1,
    sampleCount: 24000,
    durationMs: 1000,
    wavFilename: `${id}.wav`,
    previewText: id,
  };
}

beforeEach(() => {
  localStorage.clear();
  ttsError = [];
  listHistory.mockReset().mockResolvedValue([]);
  abort.mockReset().mockResolvedValue({ ok: true });
  setMenu.mockReset().mockResolvedValue({ ok: true });
  chooseFiles.mockReset().mockResolvedValue([]);
  importBook.mockReset().mockResolvedValue({ canceled: true });
  useHistoryStore.setState({ items: [] });
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useStudioStore.setState(useStudioStore.getInitialState());
  useAppStore.setState({
    currentTab: 'generate',
    pendingSection: null,
    pendingGenerate: null,
    generateFailed: false,
    speakError: null,
    speakErrorByServer: false,
    interrupted: null,
    savedPath: null,
    endedJobs: {},
    audiobook: null,
    status: { state: 'running', port: 5002 },
  });
  const settingsSubs = new Set<(s: AppSettings) => void>();
  changeSettings = (s) => settingsSubs.forEach((cb) => cb(s));
  window.electronAPI = {
    supervisor: { status: async () => ({ state: 'running', port: 5002 }) },
    tts: {
      voices: async () => [],
      generateStream: async () => ({ requestId: 'r1' }),
      abort,
    },
    history: { list: listHistory },
    settings: { getAll: async () => settings, set: async () => settings },
    logs: { recent: async () => [] },
    app: { getVersion: async () => '0.1.0' },
    onServerStatus: (cb: typeof pushStatus) => {
      pushStatus = cb;
      return off;
    },
    onSettingsChanged: (cb: typeof changeSettings) => {
      settingsSubs.add(cb);
      return () => settingsSubs.delete(cb);
    },
    onNavigate: (cb: typeof navigate) => {
      navigate = cb;
      return off;
    },
    onLogLine: (cb: typeof pushLog) => {
      pushLog = cb;
      return off;
    },
    onTtsProgress: never,
    onTtsChunk: never,
    onTtsDone: never,
    onTtsError: (cb: (typeof ttsError)[number]) => {
      ttsError.push(cb);
      return off;
    },
    onAudiobookProgress: never,
    onSpeak: never,
    onPlayerCommand: never,
    onSpeakFailed: never,
    onExportProgress: never,
    onMenuCommand: (cb: typeof menuCommand) => {
      menuCommand = cb;
      return off;
    },
    menu: { setState: setMenu },
    audiobook: { chooseFiles, getState: async () => null },
    document: { import: importBook },
  } as unknown as Window['electronAPI'];
});

afterEach(cleanup);

const nav = (name: string) =>
  within(screen.getByRole('navigation')).getByRole('button', { name });

async function renderApp() {
  render(<App />);
  await act(async () => undefined);
}

describe('shell navigation', () => {
  it('marks the current view and shows one heading per view', async () => {
    await renderApp();
    const bar = screen.getByRole('navigation', { name: 'Main' });
    expect([...bar.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Generate',
      'Studio',
      'Audiobook',
      'History',
      'Logs',
      'Settings',
    ]);
    for (const name of ['Studio', 'Audiobook', 'History', 'Logs', 'Settings', 'Generate']) {
      fireEvent.click(nav(name));
      await waitFor(() =>
        expect(
          screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
        ).toEqual([name])
      );
      expect(bar.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
      expect(nav(name)).toHaveAttribute('aria-current', 'page');
    }
  });

  it('mounts views on first visit and keeps them mounted, draft included', async () => {
    await renderApp();
    expect(document.querySelector('.logs-view')).toBeNull();
    const draft = document.querySelector<HTMLTextAreaElement>('#tts-text')!;
    fireEvent.change(draft, { target: { value: 'my draft' } });
    fireEvent.click(nav('Logs'));
    expect(draft).toBeInTheDocument();
    expect(draft).not.toBeVisible();
    fireEvent.click(nav('Generate'));
    expect(document.querySelector('#tts-text')).toBe(draft);
    expect(draft).toBeVisible();
    expect(draft).toHaveValue('my draft');
  });

  it('mounts Studio on its first visit', async () => {
    await renderApp();
    expect(document.querySelector('.studio-view')).toBeNull();
    fireEvent.click(nav('Studio'));
    const studio = document.querySelector('.studio-view');
    expect(studio).toBeVisible();
    fireEvent.click(nav('History'));
    expect(document.querySelector('.studio-view')).toBe(studio);
    expect(studio).not.toBeVisible();
  });

  it('shows why a request from outside could not be spoken until dismissed', async () => {
    await renderApp();
    act(() => useAppStore.setState({ speakError: 'Text is empty.' }));
    const notice = screen.getByText('Text is empty.').parentElement!;
    expect(notice).toHaveAttribute('role', 'alert');
    // Above the view.
    expect(notice.compareDocumentPosition(document.querySelector('main')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    const dismiss = within(notice).getByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.queryByText('Text is empty.')).toBeNull();
    expect(document.querySelector('#tts-text')).toHaveFocus();
  });

  it('drops what the missing server caused once it runs again, and nothing else', async () => {
    await renderApp();
    act(() => pushStatus({ state: 'port_in_use', port: 5002 }));
    act(() => {
      showSpeakError("Couldn't speak the text.", 'port_in_use');
    });
    // Generate's own strip says it already.
    expect(screen.queryByText("Couldn't speak the text.")).toBeNull();
    fireEvent.click(nav('History'));
    expect(screen.getByText("Couldn't speak the text.")).toBeInTheDocument();
    act(() => pushStatus({ state: 'running', port: 5002 }));
    expect(useAppStore.getState().speakError).toBeNull();

    act(() => pushStatus({ state: 'crashed', port: 5002 }));
    act(() => showSpeakError('The audio is incomplete.'));
    fireEvent.click(nav('Generate'));
    act(() => pushStatus({ state: 'running', port: 5002 }));
    expect(screen.getByText('The audio is incomplete.')).toBeInTheDocument();
  });

  it('says that speech from outside stopped a text, and generates that again', async () => {
    const generateStream = vi.fn().mockResolvedValue({ requestId: 'r2' });
    await renderApp();
    window.electronAPI.tts.generateStream = generateStream;
    const clip = { text: 'Mine', voice: 'af_heart', speed: 1.2 };
    act(() => useAppStore.setState({ interrupted: { clip, origin: 'generate', saved: true } }));
    const text =
      'Stopped generating your text to speak something else. The finished part is in History.';
    expect(screen.getByText(text, { selector: '.notice-text' })).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('.content-pane > [role="status"]')).toHaveTextContent(text)
    );
    await act(async () => screen.getByRole('button', { name: 'Generate Again' }).click());
    expect(generateStream.mock.calls[0]![0]).toMatchObject(clip);
    expect(screen.queryByText(text, { selector: '.notice-text' })).toBeNull();
    act(() => ttsError.forEach((cb) => cb({ requestId: 'r2', code: 'timeout', message: '' })));
    expect(screen.getByText(/^Couldn't generate audio\. This took too long/)).toBeInTheDocument();
  });

  it('confirms a file saved from the player, in any view', async () => {
    window.electronAPI.history.readWav = async () => ({ ok: true, bytes: new Uint8Array(4) });
    window.electronAPI.history.saveWav = async () => ({ ok: true, savedPath: '/tmp/Hello.wav' });
    await renderApp();
    await act(async () => usePlayerStore.getState().play(item('a')));
    await act(async () => screen.getByRole('button', { name: 'Save Audio…' }).click());
    fireEvent.click(nav('Logs'));
    const notice = screen.getByTestId('saved-notice');
    expect(notice).toHaveTextContent('Saved Hello.wav');
    const dismiss = within(notice).getByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.queryByTestId('saved-notice')).toBeNull();
    expect(document.querySelector('#view-logs')).toContainElement(
      document.activeElement as HTMLElement
    );
    // One strip at most, and none once the next job begins.
    act(() => useAppStore.setState({ savedPath: '/tmp/b.flac' }));
    act(() => useStudioStore.getState().setScript([]));
    expect(screen.queryByTestId('saved-notice')).toBeNull();
  });

  it('remembers the last view', async () => {
    await renderApp();
    fireEvent.click(nav('Logs'));
    const saved = localStorage.getItem('freekoko.app')!;
    expect(JSON.parse(saved).state).toEqual({ currentTab: 'logs' });
    useAppStore.setState({ currentTab: 'generate' });
    localStorage.setItem('freekoko.app', saved);
    await useAppStore.persist.rehydrate();
    expect(useAppStore.getState().currentTab).toBe('logs');
  });

  it('consumes a section aimed at a view that is not mounted yet', async () => {
    await renderApp();
    for (const [section, name] of [
      ['about', 'About'],
      ['shortcuts', 'Shortcuts'],
      ['integrations', 'Other apps and scripts'],
    ]) {
      act(() => navigate({ tab: 'settings', section }));
      expect(await screen.findByRole('heading', { name })).toHaveFocus();
      expect(useAppStore.getState().pendingSection).toBeNull();
    }
    // Whoever is sent to the port wants to type one.
    act(() => navigate({ tab: 'settings', section: 'server' }));
    expect(await screen.findByLabelText('Port')).toHaveFocus();
  });

  it('has the text focused at launch', async () => {
    await renderApp();
    expect(document.querySelector('#tts-text')).toHaveFocus();
  });

  it('puts the focus into a view opened by shortcut, where it was the last time', async () => {
    await renderApp();
    const focused = () => document.activeElement;
    const slider = document.querySelector<HTMLElement>('.generate-view input[type="range"]')!;
    slider.focus();
    act(() => navigate({ tab: 'studio' }));
    expect(focused()).toHaveAttribute('id', 'studio-paste');
    act(() => navigate({ tab: 'settings' }));
    // A view without a text of its own: on its title.
    expect(focused()).toBe(document.querySelector('.settings-view h2'));
    act(() => navigate({ tab: 'generate' }));
    expect(slider).toHaveFocus();

    // Also from the sidebar, whose own focus stays with a click on it.
    nav('Studio').focus();
    fireEvent.click(nav('Studio'));
    expect(nav('Studio')).toHaveFocus();
    act(() => navigate({ tab: 'generate' }));
    expect(slider).toHaveFocus();
  });

  it('loads history on first visit even if a clip is already in the store', async () => {
    listHistory.mockResolvedValue([item('new'), item('old')]);
    useHistoryStore.setState({ items: [item('new')] });
    await renderApp();
    fireEvent.click(nav('History'));
    await waitFor(() => expect(useHistoryStore.getState().items).toHaveLength(2));
  });

  it('announces server changes in words', async () => {
    await renderApp();
    // One region for the whole shell; views may have their own.
    const regions = [...document.querySelectorAll('[role="status"], [aria-live]')].filter(
      (el) => !el.closest('main')
    );
    expect(regions).toHaveLength(1);
    expect(document.querySelector('.generate-view [role="status"]')).toBeNull();
    const region = regions[0];
    act(() => usePlayerStore.getState().start('r1', item('a')));
    expect(region).toHaveTextContent('Generating');
    act(() => pushStatus({ state: 'port_in_use', port: 5002 }));
    // Generate's notice strip is an alert, so the region leaves it to that.
    expect(region).toHaveTextContent('Generating');
    expect(document.querySelector('.generate-view .notice[role="alert"]')).toHaveTextContent('Another app is using port 5002');
    fireEvent.click(nav('History'));
    act(() => pushStatus({ state: 'running', port: 5002 }));
    act(() => pushStatus({ state: 'port_in_use', port: 5002 }));
    expect(region).toHaveTextContent('Another app is using port 5002');
    expect(document.body.innerHTML).not.toContain('port_in_use');
  });

  it('takes a burst of log lines while Logs is hidden and keeps following', async () => {
    await renderApp();
    fireEvent.click(nav('Logs'));
    fireEvent.click(nav('Generate'));
    // Not batched in one act(): each line is its own IPC message.
    for (let i = 0; i < 120; i++) {
      pushLog({ ts: '2026-04-15T00:00:00Z', level: 'info', msg: `line ${i}` });
    }
    fireEvent.click(nav('Logs'));
    expect(screen.getByTestId('logs-autoscroll-toggle')).toBeChecked();
    expect(screen.queryByTestId('logs-new-pill')).toBeNull();
  });

  it('applies a changed default speed to a hidden view', async () => {
    await renderApp();
    const slider = () =>
      document.querySelector<HTMLInputElement>('.generate-view input[type="range"]')!;
    fireEvent.click(nav('Settings'));
    act(() => changeSettings({ ...settings, defaultSpeed: 1.5 }));
    expect(slider().value).toBe('1.5');
  });

  it('keeps one player mounted across all views', async () => {
    await renderApp();
    expect(screen.queryByRole('region', { name: 'Player' })).toBeNull();
    act(() => usePlayerStore.getState().start('r1', item('a')));
    const player = screen.getByRole('region', { name: 'Player' }).firstChild;
    for (const name of ['Studio', 'Audiobook', 'History', 'Logs', 'Settings', 'Generate']) {
      fireEvent.click(nav(name));
      await act(async () => undefined);
      expect(screen.getByRole('region', { name: 'Player' }).firstChild).toBe(player);
    }
  });

  it('plays, blocks and unloads history rows through the shared player', async () => {
    listHistory.mockResolvedValue([item('a')]);
    window.electronAPI.history.readWav = async () => ({ ok: true, bytes: new Uint8Array(4) });
    window.electronAPI.history.delete = async () => ({ ok: true, removed: true });
    window.electronAPI.dialog = { confirm: async () => true };
    await renderApp();
    fireEvent.click(nav('History'));
    const play = await screen.findByTestId('history-item-play');

    act(() => usePlayerStore.getState().start('r1', item('b')));
    fireEvent.click(play);
    expect(usePlayerStore.getState().requestId).toBe('r1');
    act(() => usePlayerStore.getState().fail('r1'));

    fireEvent.click(play);
    expect(screen.getByTestId('history-item')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('region', { name: 'Player' })).toBeVisible();
    await act(async () => undefined);
    // A row of its own, under the sidebar too.
    expect(document.querySelector('.app-shell > .player-bar')).toBeInTheDocument();
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    expect(document.querySelector('audio[controls]')).toBeNull();

    fireEvent.click(screen.getByTestId('history-item-delete'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Player' })).toBeNull());
  });

  it('points to a failed generation from other views until Generate is visited', async () => {
    await renderApp();
    const fail = () =>
      act(() => ttsError.forEach((cb) => cb({ requestId: 'r1', code: 'tts_failed', message: 'terminated' })));
    const region = () => document.querySelector('.content-pane > [role="status"]');
    fireEvent.change(document.querySelector('#tts-text')!, { target: { value: 'hi' } });
    fireEvent.click(document.querySelector('.composer-action')!);
    await screen.findByText('Stop', { selector: '.generate-view *' });
    fireEvent.click(nav('Logs'));
    expect(nav('Generate')).not.toHaveAccessibleDescription();
    fail();
    expect(region()).toHaveTextContent("Couldn't generate audio. Open Generate for details.");
    expect(nav('Generate')).toHaveAccessibleDescription('Generation failed');

    fireEvent.click(nav('Generate'));
    expect(nav('Generate')).not.toHaveAccessibleDescription();
    expect(region()).toBeEmptyDOMElement();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't generate audio. The speech server isn't responding. Try again, or restart it in Settings > Advanced."
    );

    // In plain sight, the alert is enough.
    await act(async () => document.querySelector<HTMLElement>('.composer-action')!.click());
    fail();
    expect(nav('Generate')).not.toHaveAccessibleDescription();
  });

  it('Escape stops a stream only from the Generate view', async () => {
    await renderApp();
    fireEvent.change(document.querySelector('#tts-text')!, { target: { value: 'hi' } });
    fireEvent.click(document.querySelector('.composer-action')!);
    await screen.findByText('Stop', { selector: '.generate-view *' });
    fireEvent.click(nav('Logs'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(abort).not.toHaveBeenCalled();
    fireEvent.click(nav('Generate'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(abort).toHaveBeenCalledWith('r1');
  });
});

describe('jobs', () => {
  const book = (state: Partial<AudiobookState>): AudiobookState => ({
    running: true,
    files: [
      { path: '/a.txt', status: 'done' },
      { path: '/b.txt', status: 'converting' },
    ],
    outDir: '/out',
    voice: 'af_heart',
    model: 'kokoro',
    speed: 1,
    fileIndex: 1,
    total: 2,
    ...state,
  });
  const setBook = (state: Partial<AudiobookState>) =>
    act(() => useAppStore.setState({ audiobook: book(state) }));
  const done: Partial<AudiobookState> = {
    running: false,
    files: [
      { path: '/a.txt', status: 'done' },
      { path: '/b.txt', status: 'done' },
    ],
  };
  const jobs = () => setMenu.mock.lastCall![0].jobs;

  it('shows a book at work from every view, then how it went until it is looked at', async () => {
    await renderApp();
    setBook({});
    expect(nav('Audiobook')).toHaveAccessibleDescription('Converting audiobook, 2 of 2');
    expect(nav('Audiobook').querySelector('.sidebar-ring')).toBeInTheDocument();
    expect(jobs()).toEqual([{ tab: 'audiobook', text: 'Converting audiobook, 2 of 2' }]);
    const calls = setMenu.mock.calls.length;
    setBook({ chunkIndex: 3, chunkTotal: 9 });
    expect(setMenu).toHaveBeenCalledTimes(calls);

    setBook(done);
    const text = '2 chapters converted. Saved in “out”.';
    expect(nav('Audiobook')).toHaveAccessibleDescription(text);
    expect(nav('Audiobook').querySelector('.sidebar-dot')).toBeInTheDocument();
    expect(jobs()).toEqual([{ tab: 'audiobook', text }]);
    fireEvent.click(nav('Audiobook'));
    fireEvent.click(nav('Generate'));
    expect(nav('Audiobook')).not.toHaveAccessibleDescription();
    expect(jobs()).toEqual([]);
  });

  it('says when a job waits for the server', async () => {
    await renderApp();
    setBook({ waitingForServer: true });
    expect(nav('Audiobook')).toHaveAccessibleDescription('Audiobook: waiting for the server…');
    act(() =>
      useStudioStore.setState({ running: true, waiting: true, progress: { done: 1, total: 4 } })
    );
    expect(nav('Studio')).toHaveAccessibleDescription('Script: waiting for the server…');
  });

  it('marks a Studio run that failed', async () => {
    await renderApp();
    act(() => useStudioStore.setState({ running: true, progress: { done: 1, total: 4 } }));
    expect(nav('Studio')).toHaveAccessibleDescription('Generating script, block 2 of 4');
    act(() =>
      useStudioStore.setState({ running: false, runFailed: true, outcome: '3 blocks generated, 1 failed' })
    );
    expect(nav('Studio')).toHaveAccessibleDescription('3 blocks generated, 1 failed');
    expect(nav('Studio').querySelector('.sidebar-mark-failed')).toBeInTheDocument();
  });

  it('keeps an end that nobody saw for the menu bar, until the window is back in front', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await renderApp();
    fireEvent.click(nav('Audiobook'));
    setBook({});
    setBook(done);
    expect(jobs()).toEqual([]);
    focus.mockReturnValue(false);
    setBook({});
    setBook(done);
    expect(jobs()).toHaveLength(1);
    expect(nav('Audiobook')).not.toHaveAccessibleDescription();
    fireEvent.focus(window);
    expect(jobs()).toEqual([]);
    focus.mockRestore();
  });

  it('says nothing about a job that was over before the page loaded', async () => {
    await renderApp();
    setBook(done);
    expect(jobs()).toEqual([]);
  });
});

describe('menu bar', () => {
  it('opens Audiobook and asks for files or a book, also on its first visit', async () => {
    await renderApp();
    await act(async () => menuCommand('add-files'));
    expect(nav('Audiobook')).toHaveAttribute('aria-current', 'page');
    expect(chooseFiles).toHaveBeenCalledTimes(1);
    expect(importBook).not.toHaveBeenCalled();
    fireEvent.click(nav('Logs'));
    await act(async () => menuCommand('import-book'));
    expect(nav('Audiobook')).toHaveAttribute('aria-current', 'page');
    expect(importBook).toHaveBeenCalledTimes(1);
    expect(chooseFiles).toHaveBeenCalledTimes(1);
  });

  it('starts and stops the work of the view on screen, and reports it', async () => {
    await renderApp();
    expect(setMenu).toHaveBeenLastCalledWith({
      tab: 'generate',
      running: false,
      canSave: false,
      clip: false,
      playing: false,
      textShown: false,
      jobs: [],
    });
    fireEvent.change(document.querySelector('#tts-text')!, { target: { value: 'hi' } });
    await act(async () => menuCommand('start'));
    expect(setMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ running: true, clip: true, canSave: false })
    );
    fireEvent.click(nav('Logs'));
    expect(setMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ tab: 'logs', running: false })
    );
    await act(async () => menuCommand('stop'));
    expect(abort).not.toHaveBeenCalled();
    fireEvent.click(nav('Generate'));
    await act(async () => menuCommand('stop'));
    expect(abort).toHaveBeenCalledWith('r1');
  });

  it('shows and hides the text of the clip, from any view', async () => {
    await renderApp();
    act(() => usePlayerStore.getState().play(item('a')));
    fireEvent.click(nav('History'));
    await act(async () => menuCommand('show-text'));
    expect(nav('Generate')).toHaveAttribute('aria-current', 'page');
    expect(usePlayerStore.getState().reader).toBe(true);
    expect(setMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ textShown: true, canSave: true })
    );
    await act(async () => menuCommand('show-text'));
    expect(usePlayerStore.getState().reader).toBe(false);
  });

  it('offers Save only with the bar, and Export only for a finished script', async () => {
    await renderApp();
    const canSave = () => setMenu.mock.lastCall![0].canSave;
    act(() => usePlayerStore.getState().play(item('a'), 'generate'));
    fireEvent.click(nav('History'));
    expect(canSave()).toBe(true);
    act(() => usePlayerStore.setState({ finished: true }));
    expect(canSave()).toBe(false);
    fireEvent.click(nav('Studio'));
    act(() => useStudioStore.getState().setScript([{ speaker: 'Anna', text: 'Hi' }]));
    expect(canSave()).toBe(false);
    act(() => useStudioStore.setState({ canExport: true }));
    expect(canSave()).toBe(true);
  });

  it('⌘. silences the player when nothing is being generated', async () => {
    await renderApp();
    fireEvent.click(nav('History'));
    const toggle = vi.fn();
    act(() => usePlayerStore.setState({ playing: true, controls: { toggle, seek: vi.fn() } }));
    fireEvent.keyDown(document.body, { key: '.', metaKey: true });
    expect(toggle).toHaveBeenCalledTimes(1);
    // In Studio it is for the run.
    fireEvent.click(nav('Studio'));
    act(() => useStudioStore.setState({ running: true }));
    fireEvent.keyDown(document.body, { key: '.', metaKey: true });
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(useStudioStore.getState().stopping).toBe(true);
  });

  it('sizes the reading text', async () => {
    await renderApp();
    const size = () => document.documentElement.style.getPropertyValue('--text-editor');
    await act(async () => menuCommand('text-bigger'));
    expect(size()).toBe('17px');
    await act(async () => menuCommand('text-reset'));
    await act(async () => menuCommand('text-smaller'));
    expect(size()).toBe('13px');
    await act(async () => menuCommand('text-reset'));
    expect(size()).toBe('15px');
  });

  it('leaves an open sheet alone', async () => {
    await renderApp();
    const sheet = document.createElement('dialog');
    sheet.setAttribute('open', '');
    document.body.append(sheet);
    await act(async () => menuCommand('add-files'));
    sheet.remove();
    expect(chooseFiles).not.toHaveBeenCalled();
    expect(nav('Generate')).toHaveAttribute('aria-current', 'page');
  });
});
