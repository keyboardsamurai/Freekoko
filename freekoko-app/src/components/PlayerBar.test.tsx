// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { HistoryItem } from '../lib/types';
import { useAppStore, type Tab } from '../store/useAppStore';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePreviewStore } from '../store/usePreviewStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { PlayerBar } from './PlayerBar';
import { ShellStatus } from './ShellStatus';

const saveWav = vi.fn();
const readWav = vi.fn();
const play = vi.fn();
const pause = vi.fn();
const abort = vi.fn();
const generateStream = vi.fn();
let send: { chunk: (e: unknown) => void; done: (e: unknown) => void; error: (e: unknown) => void };

const clip = { text: 'Call me Ishmael.', voice: 'af_heart', speed: 1 };
const item = {
  ...clip,
  id: 'a',
  createdAt: '2026-04-15T00:00:00Z',
  sampleCount: 288000,
  durationMs: 1,
  wavFilename: 'a.wav',
  previewText: clip.text,
} as HistoryItem;

/** One event channel with any number of listeners. */
function channel() {
  const subs = new Set<(e: unknown) => void>();
  return {
    on: (cb: (e: unknown) => void) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    emit: (e: unknown) => act(() => [...subs].forEach((cb) => cb(e))),
  };
}

beforeEach(() => {
  saveWav.mockReset().mockResolvedValue({ ok: true });
  readWav.mockReset().mockResolvedValue({ ok: true, bytes: new Uint8Array(4) });
  play.mockReset().mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      currentTime = 0;
      close = async () => undefined;
      suspend = async () => undefined;
      resume = async () => undefined;
    }
  );
  usePlayerStore.setState(usePlayerStore.getInitialState());
  abort.mockReset().mockResolvedValue({ ok: true });
  generateStream.mockReset().mockResolvedValue({ requestId: 'again' });
  usePreviewStore.setState({ playing: null });
  useCatalogStore.setState({ catalog: fullCatalog });
  useAppStore.setState({
    status: { state: 'running', port: 5002 },
    currentTab: 'generate',
    generateFailed: false,
    speakError: null,
  });
  const chunk = channel();
  const done = channel();
  const error = channel();
  send = { chunk: chunk.emit, done: done.emit, error: error.emit };
  window.electronAPI = {
    history: { saveWav, readWav },
    tts: { abort, generateStream },
    onTtsChunk: chunk.on,
    onTtsDone: done.on,
    onTtsError: error.on,
  } as unknown as Window['electronAPI'];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bar = () => screen.queryByRole('region', { name: 'Player' });
const button = (name: string) => screen.queryByRole('button', { name });
const store = () => usePlayerStore.getState();

async function renderBar(load?: () => void) {
  render(
    <>
      <PlayerBar />
      <ShellStatus />
    </>
  );
  await act(async () => load?.());
}

describe('PlayerBar states', () => {
  it('is hidden until a clip exists', async () => {
    await renderBar();
    expect(bar()).toBeNull();
  });

  it('streaming: progress, no total, no seeking, no Save, Stop for Close', async () => {
    await renderBar(() => store().start('r1', clip));
    expect(bar()).toHaveTextContent('Generating…');
    // Empty PCM: progress without needing a working AudioContext.
    send.chunk({ requestId: 'r1', chunkIndex: 2, totalChunks: 12, sampleRate: 24000, pcm: new Uint8Array(0) });
    expect(bar()).toHaveTextContent('Generating… part 3 of 12');
    expect(bar()).toHaveTextContent('–:––');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    const scrub = screen.getByRole('slider');
    expect(scrub).toHaveAttribute('aria-disabled', 'true');
    expect(scrub).toHaveAttribute('title', 'Seeking is available when generation finishes');
    expect(button('Save Audio…')).toBeNull();
    expect(button('Close')).toBeNull();
    expect(button('Stop Generating')).toHaveTextContent('Stop');
    expect(screen.getByRole('status')).toHaveTextContent('Generating');
  });

  it('done: total, Save and Close, before and after the handoff', async () => {
    await renderBar(() => store().start('r1', clip));
    send.done({ requestId: 'r1', item, partial: false });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(bar()).toHaveTextContent('0:12');
    expect(bar()).toHaveTextContent('“Call me Ishmael.”');
    expect(button('Save Audio…')).toBeEnabled();
    expect(button('Close')).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('Audio ready, 12 seconds');
    expect(readWav).not.toHaveBeenCalled();

    await act(async () => store().handoff(item));
    expect(readWav).toHaveBeenCalledWith({ id: 'a' });
    expect(screen.getByRole('slider')).not.toHaveAttribute('aria-disabled');
    expect(play).not.toHaveBeenCalled();
  });

  it('stopped: says the audio is partial and offers Save', async () => {
    await renderBar(() => store().start('r1', clip));
    send.done({ requestId: 'r1', item: { ...item, partial: true }, partial: true });
    expect(bar()).toHaveTextContent('Partial recording');
    expect(button('Save Audio…')).toBeEnabled();
  });

  it('goes away when generation fails', async () => {
    await renderBar(() => store().start('r1', clip));
    send.error({ requestId: 'r1', code: 'aborted', message: '' });
    expect(bar()).toBeNull();
  });

  it('history: plays the clip, again on a second Play, and unloads on Close', async () => {
    await renderBar(() => store().play(item));
    expect(play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('slider')).not.toHaveAttribute('aria-disabled');
    await act(async () => store().play(item));
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.click(button('Close')!);
    expect(bar()).toBeNull();
  });

  it('reports a missing file', async () => {
    readWav.mockResolvedValue({ error: 'not_found' });
    await renderBar(() => store().play(item));
    expect(screen.getByRole('alert')).toHaveTextContent('Audio file is missing.');
  });

  it('names voice and model, and falls back to the id', async () => {
    await renderBar(() => store().play(item));
    expect(bar()).toHaveTextContent('Heart · English · 1.0×');
    expect(bar()).not.toHaveTextContent('af_heart');
    await act(async () => store().play({ ...item, id: 'b', voice: 'gone', speed: 1.25 }));
    expect(bar()).toHaveTextContent('gone · English · 1.25×');
  });
});

describe('voice previews', () => {
  const previewing = (ref: string | null) =>
    act(async () => usePreviewStore.setState({ playing: ref }));

  it('hold a playing clip and let it go on afterwards', async () => {
    let paused = true;
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
    await renderBar(() => store().play(item));
    play.mockClear();
    pause.mockClear();

    await previewing('kokoro:af_sky');
    await previewing(null);
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();

    paused = false;
    await previewing('kokoro:af_sky');
    expect(pause).toHaveBeenCalledTimes(1);
    await previewing(null);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('stop when the player is started by hand', async () => {
    await renderBar(() => store().play(item));
    await previewing('kokoro:af_sky');
    fireEvent.play(document.querySelector('audio')!);
    expect(usePreviewStore.getState().playing).toBeNull();
  });
});

describe('PlayerBar keyboard', () => {
  const press = (target: Element, init: KeyboardEventInit) =>
    act(async () => {
      fireEvent.keyDown(target, init);
    });

  it('Space toggles playback, except where Space means something else', async () => {
    render(
      <>
        <textarea data-testid="own" />
        <button data-testid="own">b</button>
        <div role="option" aria-selected data-testid="own" />
      </>
    );
    await renderBar(() => store().play(item));
    play.mockClear();
    await press(document.body, { key: ' ' });
    expect(play).toHaveBeenCalledTimes(1);
    for (const el of screen.getAllByTestId('own')) await press(el, { key: ' ' });
    expect(play).toHaveBeenCalledTimes(1);
    // The scrubber handles Space itself; it must not toggle twice.
    await press(screen.getByRole('slider'), { key: ' ' });
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('Cmd+S saves only once the clip is complete', async () => {
    await renderBar(() => store().start('r1', clip));
    await press(document.body, { key: 's', metaKey: true });
    expect(saveWav).not.toHaveBeenCalled();
    send.done({ requestId: 'r1', item, partial: false });
    await press(document.body, { key: 's', metaKey: true });
    expect(saveWav).toHaveBeenCalledTimes(1);
    expect(saveWav.mock.calls[0][0]).toMatchObject({ id: 'a' });
  });
});

describe('PlayerBar and the store', () => {
  const segments = [0, 1, 2].map((i) => ({ start: i, end: i + 1, t0: i, t1: i + 0.8 }));

  it('does not render for a new sentence', async () => {
    const onRender = vi.fn();
    render(
      <Profiler id="bar" onRender={onRender}>
        <PlayerBar />
      </Profiler>
    );
    await act(async () => store().play({ ...item, segments }));
    onRender.mockClear();
    act(() => store().tick(1.2));
    expect(store().segmentIndex).toBe(1);
    expect(onRender).not.toHaveBeenCalled();
  });

  it('publishes the controls and the playing state while a clip is loaded', async () => {
    await renderBar(() => store().play({ ...item, segments }));
    act(() => store().controls!.seek(2.1));
    expect(document.querySelector('audio')!.currentTime).toBe(2.1);
    expect(store().segmentIndex).toBe(2);
    fireEvent.play(document.querySelector('audio')!);
    expect(store().playing).toBe(true);
    // The same clip again, without a pause in between.
    await act(async () => store().play({ ...item, segments }));
    expect(store().playing).toBe(true);
    act(() => store().reset());
    expect(store()).toMatchObject({ controls: null, playing: false });
  });

  it('plays a queue through to the end', async () => {
    await renderBar(() => store().playQueue([item, { ...item, id: 'b' }]));
    expect(play).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.ended(document.querySelector('audio')!);
    });
    expect(readWav).toHaveBeenLastCalledWith({ id: 'b' });
    expect(play).toHaveBeenCalledTimes(2);
    expect(store().queueIndex).toBe(1);
    await act(async () => {
      fireEvent.ended(document.querySelector('audio')!);
    });
    expect(play).toHaveBeenCalledTimes(2);
    expect(store().queueIndex).toBe(-1);
  });

  it('goes to the previous and the next block while a queue plays, no further', async () => {
    await renderBar(() => store().play(item, 'studio'));
    expect(button('Next Block')).toBeNull();
    await act(async () => store().playQueue([item, { ...item, id: 'b' }]));
    expect(button('Previous Block')).toHaveAttribute('aria-disabled', 'true');
    button('Next Block')!.focus();
    await act(async () => button('Next Block')!.click());
    expect(readWav).toHaveBeenLastCalledWith({ id: 'b' });
    expect(store()).toMatchObject({ queueIndex: 1, origin: 'studio' });
    expect(button('Next Block')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => button('Next Block')!.click());
    expect(store().queueIndex).toBe(1);
    await act(async () => button('Previous Block')!.click());
    expect(store()).toMatchObject({ queueIndex: 0, item: { id: 'a' } });
    await act(async () => store().skip(1));
    // The buttons go with the queue; the focus stays in the bar.
    go('studio');
    await heard();
    expect(button('Next Block')).toBeNull();
    expect(document.querySelector('.audio-playpause')).toHaveFocus();
  });

  it('Show Text opens the text in Generate, and closes it there', async () => {
    useAppStore.setState({ currentTab: 'history' });
    await renderBar(() => store().play(item));
    const show = button('Show Text')!;
    expect(show).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(show);
    expect(store().reader).toBe(true);
    expect(useAppStore.getState().currentTab).toBe('generate');
    expect(show).toHaveAttribute('aria-pressed', 'true');
    // Not visible from another view, so the button brings it back.
    act(() => useAppStore.setState({ currentTab: 'history' }));
    fireEvent.click(show);
    expect(store().reader).toBe(true);
    fireEvent.click(show);
    expect(store().reader).toBe(false);
  });

  it('has no Show Text for a clip without text', async () => {
    await renderBar(() => store().play({ ...item, text: ' ' }));
    expect(button('Show Text')).toBeNull();
  });
});

const go = (tab: Tab) => act(() => useAppStore.setState({ currentTab: tab }));
const failure = () => screen.queryByRole('region', { name: 'Generation' });
const heard = () =>
  act(async () => {
    fireEvent.ended(document.querySelector('audio')!);
  });

describe('where the clip comes from', () => {
  it.each([
    ['generate', 'Generate', 'generate'],
    ['studio', 'Studio', 'studio'],
    ['history', 'History', 'history'],
    ['external', 'From another app', 'generate'],
  ] as const)('%s: names the source and opens its view', async (origin, name, tab) => {
    go('settings');
    await renderBar(() => store().play(item, origin));
    fireEvent.click(button(name)!);
    expect(useAppStore.getState().currentTab).toBe(tab);
    // Foreign text is not the draft; it has to be shown.
    expect(store().reader).toBe(origin === 'external');
    expect(button(name)).toHaveAttribute('aria-disabled', 'true');
  });

  it('numbers the block of a Studio clip, through a queue', async () => {
    const block = (id: string) => ({ id, speaker: '', text: id, audio: { itemId: id, key: '' } });
    useStudioStore.setState({ blocks: [block('a'), block('b'), block('c')] });
    await renderBar(() => store().playQueue([item, { ...item, id: 'b' }], 'studio'));
    expect(button('Studio · Block 1 of 3')).toBeInTheDocument();
    await heard();
    expect(button('Studio · Block 2 of 3')).toBeInTheDocument();
    act(() => useStudioStore.setState({ blocks: [] }));
    expect(button('Studio')).toBeInTheDocument();
  });
});

describe('when the bar shows', () => {
  it('hides a clip that was heard outside its view, without unmounting it', async () => {
    await renderBar(() => store().play(item));
    const audio = document.querySelector('audio')!;
    fireEvent.play(audio);
    go('settings');
    fireEvent.pause(audio);
    expect(bar()).toBeVisible();
    fireEvent.play(audio);
    await heard();
    expect(bar()).toBeNull();
    expect(document.querySelector('audio')).toBe(audio);

    // Its keys are off with it.
    play.mockClear();
    fireEvent.keyDown(document.body, { key: ' ' });
    fireEvent.keyDown(document.body, { key: 's', metaKey: true });
    expect(play).not.toHaveBeenCalled();
    expect(saveWav).not.toHaveBeenCalled();

    go('history');
    expect(bar()).toBeVisible();
    // Played again, by a shortcut for example, it shows everywhere.
    go('settings');
    fireEvent.play(audio);
    expect(bar()).toBeVisible();
  });

  it('stays in Generate while the text is shown there', async () => {
    await renderBar(() => store().play(item));
    await heard();
    expect(bar()).toBeNull();
    act(() => store().setReader(true));
    expect(bar()).toBeVisible();
  });

  it('hands focus to the sidebar when it goes', async () => {
    render(<button className="sidebar-item" aria-current="page">Settings</button>);
    go('settings');
    await renderBar(() => store().play(item));
    button('Pause')?.focus();
    button('Play')?.focus();
    await heard();
    expect(button('Settings')).toHaveFocus();
  });

  it('says elsewhere that a generation failed, with a way there', async () => {
    go('logs');
    await renderBar(() => store().start('r1', clip));
    act(() => useAppStore.setState({ generateFailed: true }));
    expect(failure()).toBeNull();
    send.error({ requestId: 'r1', code: 'tts_failed', message: '' });
    expect(failure()).toHaveTextContent('Couldn’t generate audio.');
    fireEvent.click(button('Show')!);
    expect(useAppStore.getState().currentTab).toBe('generate');
  });
});

describe('Stop in the bar', () => {
  it('ends the generation, and a double click does not close the clip', async () => {
    go('settings');
    await renderBar(() => store().start('r1', clip));
    const stop = button('Stop Generating')!;
    await act(async () => {
      fireEvent.click(stop, { detail: 1 });
    });
    expect(abort).toHaveBeenCalledWith('r1');
    send.done({ requestId: 'r1', item: { ...item, partial: true }, partial: true });
    expect(button('Close')).toBe(stop);
    fireEvent.click(stop, { detail: 2 });
    expect(bar()).toBeVisible();
    fireEvent.click(stop, { detail: 1 });
    expect(bar()).toBeNull();
  });
});

describe('a missing file', () => {
  beforeEach(() => readWav.mockResolvedValue({ error: 'not_found' }));

  it('offers to generate the clip again, not to save it', async () => {
    await renderBar(() => store().play({ ...item, params: { warmth: 1 } }));
    expect(button('Save Audio…')).toBeNull();
    fireEvent.keyDown(document.body, { key: 's', metaKey: true });
    expect(saveWav).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(button('Generate Again')!);
    });
    expect(generateStream.mock.calls[0]![0]).toEqual({
      text: clip.text,
      voice: 'af_heart',
      speed: 1,
      params: { warmth: 1 },
    });
    expect(store()).toMatchObject({ generating: true, origin: 'history' });
    expect(document.querySelector('.audio-playpause')).toHaveFocus();
    send.error({ requestId: 'again', code: 'tts_failed', message: '' });
    expect(useAppStore.getState().speakError).toMatch(/^Couldn't generate audio\. /);
  });

  it('waits with a block while its script is being generated', async () => {
    const regenerate = vi.fn();
    useStudioStore.setState({
      blocks: [{ id: 'x', speaker: '', text: 'x', audio: { itemId: 'a', key: '' } }],
      running: true,
      regenerate,
    });
    await renderBar(() => store().play(item, 'studio'));
    expect(button('Generate Again')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => void fireEvent.click(button('Generate Again')!));
    expect(regenerate).not.toHaveBeenCalled();
    expect(store().clip).not.toBeNull();
    act(() => useStudioStore.setState({ running: false }));
    expect(button('Generate Again')).not.toHaveAttribute('aria-disabled');
  });

  it('regenerates the block when the clip belongs to one', async () => {
    const regenerate = vi.fn().mockResolvedValue(undefined);
    useStudioStore.setState({
      blocks: [{ id: 'x', speaker: '', text: 'x', audio: { itemId: 'a', key: '' } }],
      regenerate,
    });
    await renderBar(() => store().play(item, 'studio'));
    await act(async () => {
      fireEvent.click(button('Generate Again')!);
    });
    expect(regenerate).toHaveBeenCalledWith('x');
    expect(generateStream).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentTab).toBe('studio');
  });
});

it('leaves Space and ⌘S to an open sheet', async () => {
  await renderBar(() => store().play(item));
  play.mockClear();
  const sheet = document.createElement('dialog');
  sheet.setAttribute('open', '');
  document.body.append(sheet);
  const press = () => {
    fireEvent.keyDown(document.body, { key: ' ' });
    fireEvent.keyDown(document.body, { key: 's', metaKey: true });
  };
  press();
  expect(play).not.toHaveBeenCalled();
  expect(saveWav).not.toHaveBeenCalled();
  sheet.remove();
  await act(async () => press());
  expect(play).toHaveBeenCalledTimes(1);
  expect(saveWav).toHaveBeenCalledTimes(1);
});

describe('the progress bar', () => {
  const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number) =>
    act(async () => {
      fireEvent[type](screen.getByRole('slider'), { clientX, pointerId: 1, button: 0 });
    });

  /** A finished stream of 12 s that is still playing. */
  async function finishedStream() {
    await renderBar(() => store().start('r1', clip));
    const scrub = screen.getByRole('slider');
    scrub.setPointerCapture = vi.fn();
    scrub.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    await pointer('pointerDown', 50);
    expect(scrub).toHaveAttribute('aria-valuenow', '0');
    send.done({ requestId: 'r1', item, partial: false });
    expect(scrub).not.toHaveAttribute('aria-disabled');
  }

  it('shows the target while dragging and seeks on release, once the clip is saved', async () => {
    await finishedStream();
    await pointer('pointerDown', 25);
    await pointer('pointerMove', 50);
    expect(bar()).toHaveTextContent('0:06');
    expect(readWav).not.toHaveBeenCalled();
    await pointer('pointerUp', 75);
    expect(readWav).toHaveBeenCalledWith({ id: 'a' });
    expect(document.querySelector('audio')!.currentTime).toBe(9);
    expect(store().finished).toBe(false);
  });

  it('leaves a paused clip paused', async () => {
    await finishedStream();
    // The stub never reports `running`, so this stream counts as paused.
    await pointer('pointerDown', 50);
    await pointer('pointerUp', 50);
    expect(document.querySelector('audio')!.currentTime).toBe(6);
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(button('Play')!);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
