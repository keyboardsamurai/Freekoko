import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { stubPopover } from '../test/popover';
import { kartoffel } from '../lib/voiceCatalog.fixture';
import { friendlyError, incompleteSpeech } from '../lib/errors';
import { GenerateView } from './GenerateView';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useDraftStore } from '../store/useDraftStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';
import type { TtsDoneEvent } from '@shared/types';
import type { AppSettings, HistoryItem, ServerState, TtsErrorEvent, VoiceInfo } from '../lib/types';

const settings: AppSettings = {
  port: 5002,
  outputDir: '/tmp/out',
  defaultVoice: 'kokoro:af_heart',
  defaultSpeed: 1,
  launchOnLogin: false,
  autoStartServer: true,
};
const voices: VoiceInfo[] = [
  { id: 'af_heart', model: 'kokoro', name: 'Heart', language: 'en-US', languageName: 'English' },
  { id: 'jakob', model: 'kartoffel', name: 'Jakob', language: 'de-DE', languageName: 'German' },
];

const generateStream = vi.fn();
const abort = vi.fn();
const setSettings = vi.fn();
let ttsError: (e: TtsErrorEvent) => void;
let ttsDone: (e: TtsDoneEvent) => void;

beforeEach(() => {
  stubPopover();
  localStorage.clear();
  generateStream.mockReset().mockResolvedValue({ requestId: 'r1' });
  abort.mockReset().mockResolvedValue({ ok: true });
  setSettings.mockReset().mockResolvedValue(settings);
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useDraftStore.setState({ text: '' });
  useCatalogStore.setState({ catalog: { models: [], voices }, live: true, error: null });
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    defaultVoice: settings.defaultVoice,
  });
  window.electronAPI = {
    tts: { generateStream, abort },
    settings: { getAll: async () => settings, set: setSettings },
    onSettingsChanged: () => () => undefined,
    onTtsError: (cb: typeof ttsError) => {
      ttsError = cb;
      return () => undefined;
    },
    onTtsDone: (cb: typeof ttsDone) => {
      ttsDone = cb;
      return () => undefined;
    },
  } as unknown as Window['electronAPI'];
});

afterEach(cleanup);

async function show(text = '', state: ServerState = 'running') {
  useAppStore.setState({
    currentTab: 'generate',
    pendingGenerate: null,
    status: { state, port: 5002 },
  });
  render(<GenerateView />);
  await act(async () => undefined);
  if (text) fireEvent.change(editor(), { target: { value: text } });
}

const editor = () => screen.getByRole('textbox', { name: 'Text to speak' });
const slider = () => screen.getByRole('slider', { name: 'Speed' });
const primary = () => document.querySelector<HTMLElement>('.composer-action')!;
const press = (init: KeyboardEventInit, target: Element = document.body) =>
  act(async () => {
    fireEvent.keyDown(target, init);
  });
const CMD_RETURN = { key: 'Enter', metaKey: true };

describe('composer', () => {
  it('offers a reset only while the speed is not 1.0×', async () => {
    await show();
    expect(screen.getByText('1.0×').tagName).toBe('SPAN');
    fireEvent.change(slider(), { target: { value: '1.5' } });
    fireEvent.click(screen.getByTitle('Reset to 1.0×'));
    expect(slider()).toHaveValue('1');
    expect(slider()).toHaveFocus();
    expect(screen.queryByTitle('Reset to 1.0×')).toBeNull();
  });

  it('shows the estimate for the text and speed, and none without text', async () => {
    await show();
    expect(screen.queryByText(/^About/)).toBeNull();
    expect(primary()).toHaveAccessibleDescription('Type some text first.');
    fireEvent.change(editor(), { target: { value: 'word '.repeat(30) } });
    expect(screen.getByText('About 10 s of audio')).toBeInTheDocument();
    fireEvent.change(slider(), { target: { value: '2' } });
    expect(screen.getByText('About 5 s of audio')).toBeInTheDocument();
    await press(CMD_RETURN);
    expect(screen.queryByText(/^About/)).toBeNull();
  });

  it.each<[string, ServerState, string, string | null, string | null]>([
    ['ready', 'running', 'hi', 'false', null],
    ['no text', 'running', ' ', 'true', 'Type some text first.'],
    ['no server', 'idle', 'hi', 'true', 'Start the server to generate.'],
  ])('primary action: %s', async (_name, state, text, disabled, title) => {
    await show(text, state);
    expect(primary()).toHaveAttribute('aria-disabled', disabled);
    expect(primary().getAttribute('title')).toBe(title);
    await act(async () => primary().click());
    await press(CMD_RETURN);
    expect(generateStream).toHaveBeenCalledTimes(disabled === 'true' ? 0 : 1);
  });

  it('waits for a server that is on its way instead of asking for a start', async () => {
    await show('hi', 'starting');
    expect(primary()).toHaveAccessibleDescription('Waiting for the server…');
    act(() => useAppStore.setState({ status: { state: 'crashed', port: 5002 } }));
    expect(primary()).toHaveAccessibleDescription('Waiting for the server…');
    act(() => useAppStore.setState({ status: { state: 'crashed', port: 5002, gaveUp: true } }));
    expect(primary()).toHaveAccessibleDescription('Start the server to generate.');
  });

  it('turns Generate into Stop in place and locks the text', async () => {
    await show('hi');
    const button = primary();
    await act(async () => button.click());
    expect(primary()).toBe(button);
    expect(button).toHaveTextContent(/^Stop$/);
    expect(button).toHaveAttribute('aria-disabled', 'false');
    const draft = document.querySelector('#tts-text')!;
    expect(draft).toHaveAttribute('readonly');
    expect(draft).toBeEnabled();
    await act(async () => button.click());
    expect(abort).toHaveBeenCalledWith('r1');
  });

  it.each([{ key: 'Escape' }, { key: '.', metaKey: true }])('stops on %o', async (key) => {
    await show('hi');
    await press(CMD_RETURN);
    await press(key);
    expect(abort).toHaveBeenCalledWith('r1');
  });

  it('gives the button back when stopping fails', async () => {
    abort.mockRejectedValue(new Error('gone'));
    await show('hi');
    await act(async () => primary().click());
    await act(async () => primary().click());
    expect(primary()).toHaveTextContent(/^Generate/);
    expect(editor()).not.toHaveAttribute('readonly');
  });

  it('generates on Cmd+Return even from the voice control, open or not', async () => {
    await show('hi');
    const voice = screen.getByRole('button', { name: /^Voice/ });
    await press(CMD_RETURN, voice);
    expect(generateStream).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('listbox')).toBeNull();

    act(() => usePlayerStore.getState().fail('r1'));
    fireEvent.click(voice);
    await press(CMD_RETURN, screen.getByRole('combobox', { name: 'Search voices' }));
    expect(generateStream).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('ignores Cmd+Return while another view is showing', async () => {
    await show('hi');
    act(() => useAppStore.setState({ currentTab: 'logs' }));
    await press(CMD_RETURN);
    expect(generateStream).not.toHaveBeenCalled();
  });
});

describe('errors', () => {
  it.each([
    ['model_not_found', 'kokoro', /isn't available/],
    ['invalid_param', 'kartoffel', /can't use the current Emotion or Emotion strength/],
    ['model_not_loaded', 'kokoro', /^The English voices are still loading/],
    ['model_not_loaded', 'kartoffel', /^The German voices aren't ready\. Try again/],
    ['tts_failed', 'kokoro', /^The speech server isn't responding\. Try again, or restart it/],
    ['something_else', 'kokoro', /^Something went wrong\. See Logs for details\.$/],
  ])('%s from %s', (code, model, expected) => {
    expect(friendlyError(code, model)).toMatch(expected);
  });

  it('shows a failed start, tries again, and keeps the defaults untouched', async () => {
    generateStream.mockResolvedValueOnce({ error: 'timeout' });
    await show('hi');
    await press(CMD_RETURN);
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Couldn't generate audio. ${friendlyError('timeout')}`
    );
    expect(setSettings).not.toHaveBeenCalled();
    await act(async () => screen.getByRole('button', { name: 'Try Again' }).click());
    expect(generateStream).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the failed model when a stream breaks, and can be dismissed', async () => {
    await show('hi');
    await act(async () => useAppStore.getState().reuseInGenerate({ text: 'hallo', voice: 'kartoffel:jakob' }));
    await press(CMD_RETURN);
    act(() => {
      usePlayerStore.getState().fail('r1');
      ttsError({ requestId: 'r1', code: 'model_not_loaded', message: '' });
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      friendlyError('model_not_loaded', 'kartoffel')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(editor()).toHaveFocus();
  });

  it('says that the audio is incomplete but saved, except after a stop', async () => {
    await show('hi');
    await press(CMD_RETURN);
    const done = { requestId: 'r1', partial: true } as TtsDoneEvent;
    act(() => ttsDone(done));
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => ttsDone({ ...done, error: { code: 'tts_failed', message: '' } }));
    expect(screen.getByRole('alert')).toHaveTextContent(incompleteSpeech('tts_failed'));
  });

  it('shows one strip while the server is away, and its own once that can be tried again', async () => {
    await show('hi');
    await press(CMD_RETURN);
    act(() => {
      useAppStore.setState({ status: { state: 'crashed', port: 5002 } });
      ttsDone({
        requestId: 'r1',
        partial: true,
        error: { code: 'sidecar_unreachable', message: '' },
      } as TtsDoneEvent);
    });
    const strips = () => [...document.querySelectorAll('.notice')].map((n) => n.textContent);
    expect(strips()).toEqual([expect.stringContaining('quit unexpectedly. Restarting it…')]);
    act(() => useAppStore.setState({ status: { state: 'running', port: 5002 } }));
    // By now the reason is history, but the audio is still incomplete.
    expect(strips()).toEqual([expect.stringContaining(incompleteSpeech())]);
  });

  it('drops a failure of the server once that runs again', async () => {
    generateStream.mockResolvedValueOnce({ error: 'tts_failed' });
    await show('hi');
    await press(CMD_RETURN);
    expect(screen.getByRole('alert')).toHaveTextContent(friendlyError('tts_failed'));
    act(() => useAppStore.setState({ status: { state: 'crashed', port: 5002 } }));
    act(() => useAppStore.setState({ status: { state: 'running', port: 5002 } }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('persistence', () => {
  it('keeps the draft across a relaunch', async () => {
    await show('my draft');
    window.dispatchEvent(new Event('pagehide'));
    const saved = localStorage.getItem('freekoko.draft')!;
    cleanup();
    useDraftStore.setState({ text: '' });
    localStorage.setItem('freekoko.draft', saved);
    await useDraftStore.persist.rehydrate();
    await show();
    expect(editor()).toHaveValue('my draft');
  });

  it('saves a changed speed once it settles, and reports a failure', async () => {
    await show('hi');
    vi.useFakeTimers();
    try {
      setSettings.mockResolvedValue({ error: 'invalid_settings', message: 'Bad speed.' });
      for (const value of ['1.1', '1.2', '1.3']) fireEvent.change(slider(), { target: { value } });
      await act(() => vi.advanceTimersByTimeAsync(399));
      expect(setSettings).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(setSettings.mock.calls).toEqual([[{ defaultSpeed: 1.3 }]]);
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't save this speed as the default. This value isn't allowed."
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves the voice and speed used as the defaults', async () => {
    await show('hi');
    fireEvent.change(slider(), { target: { value: '1.2' } });
    await press(CMD_RETURN);
    expect(setSettings).toHaveBeenCalledWith({
      defaultVoice: 'kokoro:af_heart',
      defaultSpeed: 1.2,
    });
  });

  it.each([
    ["This value isn't allowed.", () => Promise.resolve({ error: 'invalid_settings', message: 'Bad speed.' })],
    ['Something went wrong. See Logs for details.', () => Promise.reject(new Error('Bad speed.'))],
  ])('reports defaults that could not be saved, without offering a retry: %s', async (reason, fail) => {
    setSettings.mockImplementation(fail);
    await show('hi');
    await press(CMD_RETURN);
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Couldn't save this voice and speed as the defaults. ${reason}`
    );
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    expect(primary()).toHaveTextContent('Stop');
  });

  it('saves a picked voice right away, without counting it as used', async () => {
    await show('hi');
    fireEvent.click(screen.getByRole('button', { name: /^Voice/ }));
    await act(async () => fireEvent.click(screen.getAllByRole('option', { name: /Jakob/ })[0]!));
    expect(setSettings).toHaveBeenCalledWith({ defaultVoice: 'kartoffel:jakob' });
    expect(useVoiceStore.getState().recents).toEqual([]);
    await press(CMD_RETURN);
    expect(useVoiceStore.getState().recents).toEqual(['kartoffel:jakob']);
  });

  it('sends the values of the voice it speaks with', async () => {
    useCatalogStore.setState({
      catalog: { models: [{ ...kartoffel, id: 'kartoffel' }], voices },
      live: true,
    });
    useVoiceStore.setState({ defaultVoice: 'kartoffel:jakob' });
    await show('hi');
    fireEvent.change(screen.getByRole('combobox', { name: 'Emotion' }), {
      target: { value: 'happy' },
    });
    await press(CMD_RETURN);
    expect(generateStream).toHaveBeenCalledWith({
      text: 'hi',
      model: 'kartoffel',
      voice: 'jakob',
      speed: 1,
      params: { emotion: 'happy', strength: 1 },
    });
  });

  it('generates with an existing voice when the saved one is gone', async () => {
    useVoiceStore.setState({ defaultVoice: 'kokoro:gone' });
    await show('hi');
    await press(CMD_RETURN);
    expect(generateStream).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'kokoro', voice: 'af_heart' })
    );
  });

  it('shows a failed voice load until a later attempt works', async () => {
    await show('hi');
    act(() => useCatalogStore.setState({ error: 'sidecar_unreachable' }));
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the voices. The speech server isn't responding.");
    act(() => useCatalogStore.setState({ error: null }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('reader', () => {
  const text = 'One. Two.';
  const recording = {
    id: 'a',
    text,
    voice: 'af_heart',
    model: 'kokoro',
    speed: 1,
    segments: [
      { start: 0, end: 4, t0: 0, t1: 1 },
      { start: 5, end: 9, t0: 1, t1: 2 },
    ],
  } as HistoryItem;
  const player = () => usePlayerStore.getState();
  const reader = () => screen.queryByRole('region', { name: 'Spoken text' });
  const draft = () => document.querySelector<HTMLTextAreaElement>('#tts-text')!;
  const editText = () => fireEvent.click(screen.getByRole('button', { name: 'Edit Text' }));

  /** Generates `text` from the view and speaks up to its second sentence. */
  async function speakDraft() {
    await show(text);
    act(() => editor().focus());
    await press(CMD_RETURN);
    act(() => {
      player().finish('r1', recording);
      player().tick(1.5);
    });
  }

  it('takes the place of the draft, and focus, when a generation starts', async () => {
    await show(text);
    const before = draft();
    act(() => before.focus());
    await press(CMD_RETURN);
    expect(reader()).toHaveFocus();
    expect(draft()).toBe(before);
    expect(draft()).not.toBeVisible();
  });

  it('stays away when the generation cannot start', async () => {
    generateStream.mockResolvedValue({ error: 'timeout' });
    await show(text);
    await press(CMD_RETURN);
    expect(reader()).toBeNull();
    expect(editor()).toBeVisible();
  });

  it.each<[string, () => unknown]>([
    ['Edit Text', editText],
    ['Escape', () => press({ key: 'Escape' })],
    ['closing the player', () => act(() => player().close())],
  ])('%s returns to the draft at the current sentence', async (_name, leave) => {
    await speakDraft();
    await leave();
    expect(reader()).toBeNull();
    expect(editor()).toHaveValue(text);
    expect(editor()).toHaveFocus();
    expect([draft().selectionStart, draft().selectionEnd]).toEqual([5, 5]);
  });

  it('shows the text of another clip and leaves the draft as it was', async () => {
    await show('my draft');
    draft().setSelectionRange(2, 2);
    act(() => {
      player().play(recording);
      player().setReader(true);
      player().tick(1.5);
    });
    expect(reader()).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: 'Edit Text' })).toBeNull();
    expect(screen.getByText('Reading a clip. Your draft is unchanged.')).toBeVisible();
    expect(screen.queryByText(/^About/)).toBeNull();
    expect(primary()).toHaveAttribute('aria-disabled', 'true');
    expect(primary()).toHaveAccessibleDescription('Go back to your draft to generate.');
    await act(async () => primary().click());
    await press(CMD_RETURN);
    expect(generateStream).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Draft' }));
    expect(editor()).toHaveValue('my draft');
    expect(draft().selectionStart).toBe(2);
    expect(primary()).toHaveAttribute('aria-disabled', 'false');
  });

  it('takes the text of another clip over into the draft', async () => {
    await show('my draft');
    act(() => {
      player().play(recording);
      player().setReader(true);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use This Text' }));
    expect(reader()).toBeNull();
    expect(editor()).toHaveValue(text);
    expect(editor()).toHaveFocus();
    await press(CMD_RETURN);
    expect(generateStream).toHaveBeenCalledWith(expect.objectContaining({ text }));
  });

  it('knows its own text by any line ending', async () => {
    await show('One.\nTwo.');
    act(() => {
      player().play({ ...recording, text: 'One.\r\nTwo.' });
      player().setReader(true);
    });
    expect(screen.queryByText(/^Reading a clip/)).toBeNull();
  });

  it('does not open a locked draft', async () => {
    await show(text);
    await press(CMD_RETURN);
    const button = screen.getByRole('button', { name: 'Edit Text' });
    expect(button).toHaveAttribute('title', 'Available when generation finishes');
    fireEvent.click(button);
    expect(reader()).toBeVisible();
    act(() => player().setReader(false));
    expect(screen.getByText('You can edit the text when generation finishes.')).toBeVisible();
  });

  it.each([
    ['mouse', 1],
    ['keyboard', 0],
  ])('leaves Space to the player after a %s click', async (how, detail) => {
    await show(text);
    const click = () => act(async () => void fireEvent.click(primary(), { detail }));
    for (let i = 0; i < 2; i++) {
      // Generate, then Stop
      primary().focus();
      await click();
      expect(how === 'mouse' ? reader() : primary()).toHaveFocus();
    }
    expect(abort).toHaveBeenCalledWith('r1');
    act(() => player().finish('r1', recording));
    // Again, with the reader already open
    primary().focus();
    await click();
    expect(how === 'mouse' ? reader() : primary()).toHaveFocus();
  });

  it('stops a running generation with Escape before it closes', async () => {
    await show(text);
    await press(CMD_RETURN);
    await press({ key: 'Escape' });
    expect(abort).toHaveBeenCalledWith('r1');
    expect(reader()).toBeVisible();
    act(() => player().finish('r1', recording));
    await press({ key: 'Escape' });
    expect(reader()).toBeNull();
  });

  it('stops a generation that was started elsewhere', async () => {
    await show(text);
    act(() => player().start('r9', recording));
    await act(async () => primary().click());
    expect(abort).toHaveBeenCalledWith('r9');
  });

  it('makes way for a reused text', async () => {
    await speakDraft();
    await act(async () => useAppStore.getState().reuseInGenerate({ text: 'again' }));
    expect(reader()).toBeNull();
    expect(editor()).toHaveValue('again');
    expect(editor()).toHaveFocus();
  });
});

describe('Re-use Text', () => {
  afterEach(() => {
    delete (document as Partial<Document>).execCommand;
  });

  it('is typed over the whole draft, so that ⌘Z brings the draft back', async () => {
    await show('my draft');
    const exec = vi.fn(function () {
      const el = editor() as HTMLTextAreaElement;
      expect([el.selectionStart, el.selectionEnd]).toEqual([0, 8]);
      expect(el).toBeVisible();
      expect(el).toHaveFocus();
      expect(el).not.toHaveAttribute('readonly');
      return true;
    });
    document.execCommand = exec;
    act(() => {
      usePlayerStore.getState().play({ id: 'a', text: 'x', voice: 'v', speed: 1 } as HistoryItem);
      usePlayerStore.getState().setReader(true);
    });
    await act(async () => useAppStore.getState().reuseInGenerate({ text: 'again' }));
    expect(exec.mock.calls).toEqual([['insertText', false, 'again']]);
  });

  it('takes over the speed and the emotion', async () => {
    await show('my draft');
    const params = { emotion: 'sad' };
    await act(async () =>
      useAppStore
        .getState()
        .reuseInGenerate({ text: 'again', voice: 'kartoffel-nano:m10', speed: 1.5, params })
    );
    expect(screen.getByRole('slider', { name: 'Speed' })).toHaveValue('1.5');
    expect(useVoiceStore.getState().params['kartoffel-nano']).toEqual(params);
  });

  it('waits for a generation that has just started', async () => {
    await show('my draft');
    await press(CMD_RETURN);
    await act(async () => useAppStore.getState().reuseInGenerate({ text: 'again' }));
    expect(useDraftStore.getState().text).toBe('my draft');
    await act(async () => usePlayerStore.getState().fail('r1'));
    expect(editor()).toHaveValue('again');
  });
});

describe('dropped files', () => {
  const drop = (...files: File[]) =>
    act(async () => {
      const init = { dataTransfer: { types: ['Files'], files } };
      fireEvent.drop(document.querySelector('.generate-view')!, init);
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

  it('puts the text at the caret', async () => {
    await show('One. Two.');
    (editor() as HTMLTextAreaElement).setSelectionRange(5, 5);
    await drop(new File(['Drei. '], 'a.txt'));
    expect(editor()).toHaveValue('One. Drei. Two.');
    expect(useDraftStore.getState().text).toBe('One. Drei. Two.');
  });

  it('says why it refuses a file, and leaves a locked draft alone', async () => {
    await show('hi');
    await drop(new File(['x'], 'a.pdf'));
    expect(screen.getByRole('alert')).toHaveTextContent('Only text files (.txt or .md)');
    await press(CMD_RETURN);
    await drop(new File(['x'], 'a.txt'));
    expect(useDraftStore.getState().text).toBe('hi');
  });
});

describe('Generate Again', () => {
  const label = () => primary().textContent;

  it('shows while the settings differ from the clip of this text', async () => {
    await show('hi');
    await press(CMD_RETURN);
    act(() => usePlayerStore.getState().finish('r1', { id: 'a', text: 'hi' } as HistoryItem));
    expect(label()).toMatch(/^Generate ⌘/);
    fireEvent.change(slider(), { target: { value: '1.5' } });
    expect(label()).toBe('Generate Again');
    fireEvent.change(slider(), { target: { value: '1' } });
    expect(label()).toMatch(/^Generate ⌘/);
    act(() => useVoiceStore.setState({ defaultVoice: 'kartoffel:jakob' }));
    expect(label()).toBe('Generate Again');
    act(() => usePlayerStore.getState().setReader(false));
    fireEvent.change(editor(), { target: { value: 'other' } });
    expect(label()).toMatch(/^Generate ⌘/);
  });
});

it('says how long a pause can be when one is not right', async () => {
  await show('One. [pause 0.8s] Two.');
  expect(screen.queryByText(/^Pauses can last/)).toBeNull();
  fireEvent.change(editor(), { target: { value: 'One. [pause 60s] Two.' } });
  expect(editor()).toHaveAccessibleDescription(/^Pauses can last 0\.1 to 10 seconds\./);
});

it('offers no retry for a text that cannot be spoken', async () => {
  await show('…');
  await press(CMD_RETURN);
  act(() => ttsError({ requestId: 'r1', code: 'text_unpronounceable', message: '' }));
  expect(screen.getByRole('alert')).toHaveTextContent(friendlyError('text_unpronounceable'));
  expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
});

describe('Insert Pause', () => {
  const insert = () => screen.getByRole('button', { name: 'Insert Pause' });

  it('puts the markup at the caret and in the draft, replacing nothing', async () => {
    await show('One. Two.');
    const el = editor() as HTMLTextAreaElement;
    el.setSelectionRange(0, 5);
    fireEvent.click(insert());
    expect(el).toHaveValue('One. [pause 0.8s]Two.');
    expect(useDraftStore.getState().text).toBe('One. [pause 0.8s]Two.');
    expect(el).toHaveFocus();
  });

  it('is off while the text is locked', async () => {
    await show('hi');
    act(() =>
      usePlayerStore.getState().start('r9', { text: 'x', voice: 'af_heart', speed: 1 })
    );
    expect(insert()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(insert());
    expect(useDraftStore.getState().text).not.toContain('[pause');
  });
});

it('marks the draft with the language of the voice, but not the placeholder', async () => {
  await show();
  act(() => useVoiceStore.setState({ defaultVoice: 'kartoffel:jakob' }));
  expect(editor()).not.toHaveAttribute('lang');
  fireEvent.change(editor(), { target: { value: 'Guten Tag' } });
  expect(editor().lang).toMatch(/^de/);
});
