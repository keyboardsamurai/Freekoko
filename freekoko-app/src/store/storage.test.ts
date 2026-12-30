import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveVoice, resolveDefaultVoice, buildSections } from '../lib/voiceCatalog';
import { fullCatalog, kartoffel, kokoro, kokoroVoices } from '../lib/voiceCatalog.fixture';
import { useAppStore } from './useAppStore';
import { useCatalogStore } from './useCatalogStore';
import { useDraftStore } from './useDraftStore';
import { useVoiceStore } from './useVoiceStore';

const stores = [useAppStore, useCatalogStore, useDraftStore, useVoiceStore];

beforeEach(() => {
  vi.useFakeTimers();
  for (const store of stores) store.setState(store.getInitialState() as never);
  vi.runAllTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function load(store: (typeof stores)[number], state: unknown) {
  localStorage.setItem(store.persist.getOptions().name!, JSON.stringify({ state, version: 0 }));
  void store.persist.rehydrate();
}

describe('malformed saved state', () => {
  it.each([[null], ['x'], [[]], [{}], [7]])('%j leaves every store at its defaults', (state) => {
    for (const store of stores) {
      load(store, state);
      expect(store.getState()).toEqual(store.getInitialState());
    }
  });

  it('ignores text that is not JSON', () => {
    for (const store of stores) {
      localStorage.setItem(store.persist.getOptions().name!, '{"state":');
      void store.persist.rehydrate();
      expect(store.getState()).toEqual(store.getInitialState());
    }
  });

  it.each([['nowhere'], [null], [3]])('app: tab %j', (currentTab) => {
    load(useAppStore, { currentTab });
    expect(useAppStore.getState().currentTab).toBe('generate');
  });

  it.each([[null], [5], [{ a: 1 }]])('draft: text %j', (text) => {
    load(useDraftStore, { text });
    expect(useDraftStore.getState().text).toBe('');
  });

  it.each([
    [{}],
    [null],
    [{ models: [kokoro] }],
    [{ voices: 'x', models: {} }],
    [{ models: [null, { id: 'kokoro' }], voices: [null, 1, { id: 'af_heart', model: 'kokoro' }] }],
    [{ models: [], voices: [{ ...kokoroVoices[0], language: '??' }] }],
  ])('catalogue: %j still renders', (catalog) => {
    load(useCatalogStore, { catalog });
    const read = useCatalogStore.getState().catalog;
    expect(read.voices).toEqual([]);
    resolveVoice(read, 'kokoro:af_heart');
    resolveDefaultVoice(read, true, 'kokoro:af_heart');
    const filters = { scope: null, gender: 'Any', query: '', favourites: [], recents: [] } as const;
    buildSections({ catalog: read, live: true, ...filters, favourites: [], recents: [] });
  });

  it('catalogue: keeps the good entries, all of them in a real one', () => {
    const { models, voices } = fullCatalog;
    const badParams = { ...kartoffel, id: 'x', params: [{ id: 'emotion', kind: 'enum' }] };
    load(useCatalogStore, {
      catalog: { models: [...models, badParams], voices: [...voices, { id: 'x' }] },
    });
    expect(useCatalogStore.getState().catalog).toEqual(fullCatalog);
  });

  it('voices: replaces only the bad fields', () => {
    load(useVoiceStore, {
      voiceDecided: 'yes',
      favourites: { a: 1 },
      recents: ['a:1', 2, null],
      scope: 5,
      gender: 'Purple',
      params: { x: { emotion: 'sad', strength: 0.5, bad: {} }, y: null, z: [1] },
      defaultVoice: 'must:not',
    });
    expect(useVoiceStore.getState()).toEqual({
      ...useVoiceStore.getInitialState(),
      recents: ['a:1'],
      params: { x: { emotion: 'sad', strength: 0.5 } },
    });
  });
});

it('a full disk quota breaks no action', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const setItem = vi.fn(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  vi.stubGlobal('localStorage', { setItem });
  useAppStore.getState().setTab('logs');
  useVoiceStore.getState().toggleFavourite('a:1');
  useCatalogStore.setState({ catalog: fullCatalog });
  useDraftStore.getState().setText('x');
  vi.runAllTimers();
  expect(setItem).toHaveBeenCalledTimes(4);
  expect(useAppStore.getState().currentTab).toBe('logs');
});

describe('draft', () => {
  const saved = () => JSON.parse(localStorage.getItem('freekoko.draft') ?? 'null')?.state.text;

  it('is written once typing pauses', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem });
    for (const text of ['a', 'ab', 'abc']) useDraftStore.getState().setText(text);
    vi.advanceTimersByTime(299);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(setItem.mock.calls[0]![1]).state).toEqual({ text: 'abc' });
  });

  it.each([
    ['unloaded', () => window.dispatchEvent(new Event('pagehide'))],
    [
      'hidden',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      },
    ],
  ])('is written at once when the window is %s', (_how, leave) => {
    useDraftStore.getState().setText('last words');
    leave();
    expect(saved()).toBe('last words');
  });
});
