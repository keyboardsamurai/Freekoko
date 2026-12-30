// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerStore } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { speak, stopGenerating, stopSpeaking } from './speak';
import type { HistoryItem } from './types';

const generateStream = vi.fn();
const abort = vi.fn();
const player = () => usePlayerStore.getState();
const req = (text: string) => ({ text, voice: 'jakob', model: 'kartoffel', speed: 1.2 });

/** A generateStream call that answers when told to. */
function pendingStart() {
  let answer!: (res: unknown) => void;
  generateStream.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  return answer;
}

beforeEach(() => {
  generateStream.mockReset().mockResolvedValue({ requestId: 'r1' });
  abort.mockReset().mockResolvedValue({ ok: true });
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useVoiceStore.setState(useVoiceStore.getInitialState());
  window.electronAPI = { tts: { generateStream, abort } } as unknown as Window['electronAPI'];
});

describe('speak', () => {
  it('starts the stream in the player and remembers the voice', async () => {
    expect(await speak(req('one'))).toEqual({ requestId: 'r1' });
    expect(player()).toMatchObject({ requestId: 'r1', generating: true, clip: { text: 'one' } });
    expect(useVoiceStore.getState().recents).toEqual(['kartoffel:jakob']);
    expect(abort).not.toHaveBeenCalled();
  });

  it('keeps the loaded clip when it cannot start', async () => {
    player().play({ ...req('old'), id: 'a' } as HistoryItem);
    generateStream.mockResolvedValue({ error: 'timeout' });
    expect(await speak(req('one'))).toEqual({ error: 'timeout' });
    generateStream.mockRejectedValue(new Error('gone'));
    expect(await speak(req('one'))).toMatchObject({ error: 'ipc_failed' });
    expect(player().item?.id).toBe('a');
    expect(useVoiceStore.getState().recents).toEqual([]);
  });

  it.each([{ ok: true }, { error: 'ipc_failed' }])('replaces a running one (abort: %o)', async (res) => {
    await speak(req('one'));
    abort.mockResolvedValue(res);
    generateStream.mockResolvedValue({ requestId: 'r2' });
    await speak(req('two'));
    expect(abort.mock.calls).toEqual([['r1']]);
    expect(abort.mock.invocationCallOrder[0]).toBeLessThan(
      generateStream.mock.invocationCallOrder[1]
    );
    expect(player()).toMatchObject({ requestId: 'r2', clip: { text: 'two' }, generating: true });
  });

  it('aborts a start that a newer one overtook', async () => {
    const answerFirst = pendingStart();
    const first = speak(req('one'));
    generateStream.mockResolvedValue({ requestId: 'r2' });
    await speak(req('two'));
    answerFirst({ requestId: 'r1' });
    expect(await first).toBeNull();
    expect(abort.mock.calls).toEqual([['r1']]);
    expect(player().requestId).toBe('r2');
  });
});

describe('stopSpeaking', () => {
  it('aborts the generation and unloads the player', async () => {
    await speak(req('one'));
    stopSpeaking();
    expect(abort).toHaveBeenCalledWith('r1');
    expect(player()).toMatchObject({ clip: null, requestId: null, generating: false });
  });

  it('unloads a tail or queue that is only playing', () => {
    const item = { ...req('one'), id: 'a' } as HistoryItem;
    player().playQueue([item, item]);
    stopSpeaking();
    expect(player()).toMatchObject({ clip: null, queue: [] });
    expect(abort).not.toHaveBeenCalled();
  });

  it('stops a generation that has no id yet', async () => {
    const answer = pendingStart();
    const started = speak(req('one'));
    stopSpeaking();
    answer({ requestId: 'r1' });
    expect(await started).toBeNull();
    expect(abort).toHaveBeenCalledWith('r1');
    expect(player().clip).toBeNull();
  });
});

describe('stopGenerating', () => {
  const toggle = vi.fn();
  beforeEach(() => toggle.mockClear());

  it.each([true, false])('silences the voice and keeps the clip (playing: %s)', async (playing) => {
    await speak(req('one'));
    usePlayerStore.setState({ playing, controls: { toggle, seek: vi.fn() } });
    await stopGenerating();
    expect(abort).toHaveBeenCalledWith('r1');
    // A second toggle would start a voice the user had paused.
    expect(toggle).toHaveBeenCalledTimes(playing ? 1 : 0);
    expect(player().clip?.text).toBe('one');
  });

  it('leaves a finished clip playing', async () => {
    player().play({ ...req('old'), id: 'a' } as HistoryItem);
    usePlayerStore.setState({ playing: true, controls: { toggle, seek: vi.fn() } });
    await stopGenerating();
    expect(toggle).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });
});
