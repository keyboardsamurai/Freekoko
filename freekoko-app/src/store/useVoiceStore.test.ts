import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyFirstRunVoice,
  loadDefaultVoice,
  receiveDefaultVoice,
  saveDefaultVoice,
  useVoiceStore,
} from './useVoiceStore';
import { fullCatalog, kartoffel, kokoro, kokoroVoices } from '../lib/voiceCatalog.fixture';

const setSettings = vi.fn();
const listHistory = vi.fn();
const state = () => useVoiceStore.getState();
const locale = (language: string) =>
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);

beforeEach(() => {
  localStorage.clear();
  useVoiceStore.setState(useVoiceStore.getInitialState());
  setSettings.mockReset().mockResolvedValue({});
  listHistory.mockReset().mockResolvedValue([]);
  window.electronAPI = {
    settings: { set: setSettings },
    history: { list: listHistory },
  } as unknown as Window['electronAPI'];
  locale('en-US');
});

afterEach(() => vi.restoreAllMocks());

describe('selection', () => {
  it('keeps favourites in the order they were added', () => {
    for (const ref of ['a:1', 'a:2', 'a:3', 'a:2']) state().toggleFavourite(ref);
    expect(state().favourites).toEqual(['a:1', 'a:3']);
    state().toggleFavourite('a:2');
    expect(state().favourites).toEqual(['a:1', 'a:3', 'a:2']);
  });

  it('keeps the last five voices used, most recent first, without repeats', () => {
    for (const n of [1, 2, 3, 4, 5, 6, 3]) state().markUsed(`a:${n}`);
    expect(state().recents).toEqual(['a:3', 'a:6', 'a:5', 'a:4', 'a:2']);
  });

  it('stores parameters per model', () => {
    state().setParam('x', 'emotion', 'sad');
    state().setParam('x', 'strength', 0.5);
    state().setParam('y', 'emotion', 'happy');
    expect(state().params).toEqual({
      x: { emotion: 'sad', strength: 0.5 },
      y: { emotion: 'happy' },
    });
  });

  it('survives a relaunch, except for the mirrored setting', async () => {
    receiveDefaultVoice('kokoro:bf_emma');
    state().toggleFavourite('a:1');
    state().markUsed('a:2');
    state().setScope('en');
    state().setGender('Male');
    state().setParam('x', 'emotion', 'sad');
    const saved = localStorage.getItem('freekoko.voices')!;
    useVoiceStore.setState(useVoiceStore.getInitialState());
    localStorage.setItem('freekoko.voices', saved);
    await useVoiceStore.persist.rehydrate();
    expect(state()).toMatchObject({
      defaultVoice: null,
      voiceDecided: true,
      favourites: ['a:1'],
      recents: ['a:2'],
      scope: 'en',
      gender: 'Male',
      params: { x: { emotion: 'sad' } },
    });
  });
});

describe('saveDefaultVoice', () => {
  it('writes the setting, with others if given, and applies at once', async () => {
    const saving = saveDefaultVoice('kokoro:bf_emma', { defaultSpeed: 1.2 });
    expect(state()).toMatchObject({ defaultVoice: 'kokoro:bf_emma', voiceDecided: true });
    await saving;
    expect(setSettings).toHaveBeenCalledWith({ defaultVoice: 'kokoro:bf_emma', defaultSpeed: 1.2 });
    expect(state().recents).toEqual([]);
  });

  it('returns a failure and keeps the choice', async () => {
    setSettings.mockRejectedValue(new Error('Disk full.'));
    expect(await saveDefaultVoice('kokoro:bf_emma')).toEqual({
      error: 'ipc_failed',
      message: 'Disk full.',
    });
    expect(state().defaultVoice).toBe('kokoro:bf_emma');
  });
});

describe('first run', () => {
  const FACTORY = 'kokoro:af_heart';
  const GERMAN = 'kartoffel-nano:m10';

  it.each(['de', 'de-DE', 'de-AT'])('on %s: Deutsch, then the German voice once loaded', async (lang) => {
    locale(lang);
    await loadDefaultVoice(FACTORY);
    expect(state().scope).toBe('de');

    const loading = { ...fullCatalog, models: [kokoro, { ...kartoffel, loaded: false }] };
    applyFirstRunVoice(loading, true);
    applyFirstRunVoice({ models: [kokoro], voices: kokoroVoices }, true);
    applyFirstRunVoice(fullCatalog, false);
    expect(state().defaultVoice).toBe(FACTORY);
    expect(setSettings).not.toHaveBeenCalled();

    applyFirstRunVoice(fullCatalog, true);
    expect(state().defaultVoice).toBe(GERMAN);
    expect(setSettings).toHaveBeenCalledWith({ defaultVoice: GERMAN });

    receiveDefaultVoice(FACTORY);
    applyFirstRunVoice(fullCatalog, true);
    expect(setSettings).toHaveBeenCalledTimes(1);
  });

  it('leaves the voice of someone with recordings alone, for good', async () => {
    locale('de-DE');
    listHistory.mockResolvedValue([{ id: 'a' }]);
    await loadDefaultVoice(FACTORY);
    applyFirstRunVoice(fullCatalog, true);
    expect(listHistory).toHaveBeenCalledWith({ limit: 1 });
    expect(state()).toMatchObject({ scope: 'all', defaultVoice: FACTORY, voiceDecided: true });
    expect(setSettings).not.toHaveBeenCalled();
  });

  it('waits for the history, and does nothing while it is unknown', async () => {
    locale('de-DE');
    listHistory.mockResolvedValue({ error: 'ipc_failed' });
    const loading = loadDefaultVoice(FACTORY);
    applyFirstRunVoice(fullCatalog, true);
    await loading;
    applyFirstRunVoice(fullCatalog, true);
    expect(state()).toMatchObject({ scope: null, defaultVoice: FACTORY, voiceDecided: false });
  });

  it('changes nothing in other languages', async () => {
    await loadDefaultVoice(FACTORY);
    applyFirstRunVoice(fullCatalog, true);
    expect(state()).toMatchObject({ scope: 'all', defaultVoice: FACTORY });
  });

  it('changes nothing when another voice was saved before', async () => {
    locale('de-DE');
    await loadDefaultVoice('kokoro:bf_emma');
    applyFirstRunVoice(fullCatalog, true);
    expect(state()).toMatchObject({ scope: 'all', defaultVoice: 'kokoro:bf_emma' });
  });

  it.each([
    ['picked', () => void saveDefaultVoice(FACTORY)],
    ['used', () => state().markUsed(FACTORY)],
  ])('leaves the factory voice alone once it was %s', async (_how, decide) => {
    locale('de-DE');
    await loadDefaultVoice(FACTORY);
    decide();
    applyFirstRunVoice(fullCatalog, true);
    expect(state().defaultVoice).toBe(FACTORY);
  });

  it('never overrides a remembered scope', async () => {
    locale('de-DE');
    state().setScope('en');
    await loadDefaultVoice(FACTORY);
    expect(state().scope).toBe('en');
  });
});
