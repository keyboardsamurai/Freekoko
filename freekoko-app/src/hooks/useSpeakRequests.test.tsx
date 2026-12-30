// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ModelInfo, SpeakRequest, TtsDoneEvent, TtsErrorEvent, VoiceInfo } from '@shared/types';
import { incompleteSpeech } from '../lib/errors';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { speak } from '../lib/speak';
import { useSpeakRequests } from './useSpeakRequests';

const model: ModelInfo = {
  id: 'kartoffel',
  name: 'Kartoffel',
  sampleRate: 24000,
  loaded: true,
  defaultVoice: 'jakob',
  params: [{ id: 'temperature', label: 'Temperature', kind: 'number', default: 0.7, min: 0, max: 2 }],
};
const voice: VoiceInfo = {
  id: 'jakob',
  model: 'kartoffel',
  name: 'Jakob',
  language: 'de-DE',
  languageName: 'German',
};

let pending: SpeakRequest | null;
const take = vi.fn();
const generateStream = vi.fn();
const abort = vi.fn();
let emit: {
  speak: () => void;
  command: (c: { command: 'toggle' | 'stop' }) => void;
  failed: (f: { code: string; message: string }) => void;
  error: (e: TtsErrorEvent) => void;
  done: (e: TtsDoneEvent) => void;
};

beforeEach(() => {
  pending = null;
  take.mockReset().mockImplementation(async () => {
    const req = pending;
    pending = null;
    return req;
  });
  generateStream.mockReset().mockResolvedValue({ requestId: 'r1' });
  abort.mockReset().mockResolvedValue({ ok: true });
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useVoiceStore.setState(useVoiceStore.getInitialState());
  useCatalogStore.setState({ catalog: { models: [model], voices: [voice] }, live: false });
  useAppStore.setState({ speakError: null, interrupted: null });
  emit = {} as typeof emit;
  const channel = (name: keyof typeof emit) => (cb: never) => {
    emit[name] = cb;
    return () => undefined;
  };
  window.electronAPI = {
    speak: { take },
    tts: { generateStream, abort },
    settings: { getAll: async () => ({ defaultVoice: 'kartoffel:jakob', defaultSpeed: 1.3 }) },
    onSpeak: channel('speak'),
    onPlayerCommand: channel('command'),
    onSpeakFailed: channel('failed'),
    onTtsError: channel('error'),
    onTtsDone: channel('done'),
  } as unknown as Window['electronAPI'];
});

afterEach(cleanup);

const speakError = () => useAppStore.getState().speakError;

async function mount() {
  renderHook(() => useSpeakRequests());
  await act(async () => undefined);
}
async function request(req: SpeakRequest) {
  pending = req;
  await act(async () => emit.speak());
}

describe('requests', () => {
  it('speaks one that was waiting on mount, with the saved defaults', async () => {
    pending = { text: 'Hallo', source: 'clipboard' };
    await mount();
    expect(generateStream).toHaveBeenCalledTimes(1);
    expect(generateStream).toHaveBeenCalledWith({
      text: 'Hallo',
      model: 'kartoffel',
      voice: 'jakob',
      speed: 1.3,
      params: { temperature: 0.7 },
    });
    expect(usePlayerStore.getState()).toMatchObject({ clip: { text: 'Hallo' }, origin: 'external' });
  });

  it("prefers the request's own voice and speed, then the chosen ones", async () => {
    await mount();
    expect(generateStream).not.toHaveBeenCalled();
    await request({ text: 'Hi', voice: 'kokoro:af_sky', speed: 0.8, source: 'url' });
    expect(generateStream.mock.calls[0][0]).toMatchObject({
      model: 'kokoro',
      voice: 'af_sky',
      speed: 0.8,
      params: {},
    });
    useVoiceStore.setState({
      defaultVoice: 'kartoffel:jakob',
      params: { kartoffel: { temperature: 1.1 } },
    });
    await request({ text: 'Hi', source: 'tray' });
    expect(abort).toHaveBeenCalledWith('r1');
    expect(generateStream.mock.calls[1][0]).toMatchObject({
      voice: 'jakob',
      params: { temperature: 1.1 },
    });
  });
});

describe('a generation that is replaced', () => {
  const interrupted = () => useAppStore.getState().interrupted;
  const own = { text: 'Mine', voice: 'jakob', model: 'kartoffel', speed: 1 };
  const chunk = { requestId: 'r1', chunkIndex: 0, totalChunks: 40, sampleRate: 24000 };

  it('is remembered, with whether a part of it is in History', async () => {
    await mount();
    await act(async () => void (await speak(own)));
    await request({ text: 'Hi', source: 'url' });
    expect(interrupted()).toEqual({ clip: own, origin: 'generate', saved: false });

    await act(async () => void (await speak(own)));
    expect(interrupted()).toBeNull();
    act(() => usePlayerStore.getState().chunk(chunk));
    await request({ text: 'Hi', source: 'url' });
    expect(interrupted()).toMatchObject({ saved: true });
    // More speech from outside doesn't take the offer away.
    await request({ text: 'Again', source: 'url' });
    expect(interrupted()).toMatchObject({ clip: { text: 'Mine' } });
  });

  it('counts before the server has answered, too', async () => {
    await mount();
    generateStream.mockReturnValueOnce(new Promise(() => undefined));
    void speak(own);
    await request({ text: 'Hi', source: 'url' });
    expect(interrupted()).toEqual({ clip: own, origin: 'generate', saved: false });
  });

  it('is nothing to mention if it came from outside or was over', async () => {
    await mount();
    await request({ text: 'One', source: 'url' });
    await request({ text: 'Two', source: 'url' });
    expect(interrupted()).toBeNull();
    usePlayerStore.getState().reset();
    await act(async () => void (await speak(own)));
    act(() => usePlayerStore.getState().fail('r1'));
    await request({ text: 'Three', source: 'url' });
    expect(interrupted()).toBeNull();
  });
});

describe('failures', () => {
  it('say why, and go away with the next request', async () => {
    await mount();
    act(() => emit.failed({ code: 'selection_empty', message: 'No text is selected.' }));
    expect(speakError()).toBe("Couldn't speak the text. No text is selected.");
    act(() => emit.failed({ code: 'accessibility_required', message: '' }));
    expect(speakError()).toMatch(/^Couldn't speak the text\. To speak selected text, allow/);

    generateStream.mockResolvedValueOnce({ error: 'server_not_running' });
    await request({ text: 'Hi', source: 'tray' });
    expect(speakError()).toMatch(/speech server is stopped/);
    await request({ text: 'Hi', source: 'tray' });
    expect(speakError()).toBeNull();
  });

  it('cover a stream that breaks, but not an abort or one started elsewhere', async () => {
    await mount();
    await request({ text: 'Hi', source: 'tray' });
    act(() => emit.error({ requestId: 'other', code: 'tts_failed', message: '' }));
    act(() => emit.error({ requestId: 'r1', code: 'aborted', message: '' }));
    expect(speakError()).toBeNull();
    act(() => emit.error({ requestId: 'r1', code: 'tts_failed', message: '' }));
    expect(speakError()).toMatch(/isn't responding/);
  });

  it('say what was saved when the speech broke off, but nothing about a stop', async () => {
    await mount();
    await request({ text: 'Hi', source: 'tray' });
    const done = { requestId: 'r1', partial: true } as TtsDoneEvent;
    act(() => emit.done(done));
    expect(speakError()).toBeNull();
    act(() => emit.done({ ...done, error: { code: 'server_stopped', message: '' } }));
    expect(speakError()).toBe(incompleteSpeech('server_stopped'));
  });

  it('stay quiet for the look on mount only', async () => {
    take.mockRejectedValue(new Error('gone'));
    await mount();
    expect(speakError()).toBeNull();
    await act(async () => emit.speak());
    expect(speakError()).toMatch(/Something went wrong/);
  });
});

describe('a model that is still loading', () => {
  const notLoaded = (requestId = 'r1') =>
    act(() => emit.error({ requestId, code: 'model_not_loaded', message: '' }));
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  beforeEach(async () => {
    vi.useFakeTimers();
    await mount();
    await request({ text: 'Hallo', source: 'clipboard' });
    notLoaded();
    expect(speakError()).toBeNull();
  });
  afterEach(() => vi.useRealTimers());

  it('gets the same request again', async () => {
    generateStream.mockResolvedValue({ requestId: 'r2' });
    await wait(500);
    expect(generateStream).toHaveBeenCalledTimes(2);
    expect(generateStream.mock.calls[1]).toEqual(generateStream.mock.calls[0]);
    act(() => emit.error({ requestId: 'r2', code: 'tts_failed', message: '' }));
    expect(speakError()).toMatch(/isn't responding/);
  });

  it('is not asked while the catalogue says it is loading, but is given up on in the end', async () => {
    useCatalogStore.setState({
      catalog: { models: [{ ...model, loaded: false }], voices: [voice] },
      live: true,
    });
    await wait(9000);
    expect(generateStream).toHaveBeenCalledTimes(1);
    await wait(1000);
    expect(generateStream).toHaveBeenCalledTimes(2);
    notLoaded();
    expect(speakError()).toMatch(/German voices aren't ready/);
    await wait(5000);
    expect(generateStream).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<unknown> | void, number]>([
    ['Stop', () => act(() => emit.command({ command: 'stop' })), 1],
    ['a newer request', () => request({ text: 'Neu', source: 'tray' }), 2],
  ])('is not asked again after %s', async (_name, overtake, calls) => {
    await overtake();
    await wait(11_000);
    expect(generateStream).toHaveBeenCalledTimes(calls);
    expect(speakError()).toBeNull();
  });
});

describe('player commands', () => {
  it('toggle reaches the player, and is harmless without one', async () => {
    await mount();
    act(() => emit.command({ command: 'toggle' }));
    const toggle = vi.fn();
    usePlayerStore.setState({ controls: { toggle, seek: vi.fn() } });
    act(() => emit.command({ command: 'toggle' }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('stop aborts and unloads', async () => {
    await mount();
    await request({ text: 'Hi', source: 'tray' });
    act(() => emit.command({ command: 'stop' }));
    expect(abort).toHaveBeenCalledWith('r1');
    expect(usePlayerStore.getState().clip).toBeNull();
  });
});
