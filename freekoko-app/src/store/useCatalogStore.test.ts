import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  followServer,
  selectCatalogStatus,
  selectModelLoading,
  useCatalogStore,
} from './useCatalogStore';
import {
  fullCatalog,
  kartoffel,
  kartoffelVoices,
  kokoro,
  kokoroVoices,
} from '../lib/voiceCatalog.fixture';

const models = vi.fn();
const voices = vi.fn();
const loadingGerman = { ...kartoffel, loaded: false };
let stop = () => undefined as void;

const state = () => useCatalogStore.getState();
const status = () => selectCatalogStatus(state());
const germanLoading = () => selectModelLoading('kartoffel-nano')(state());
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useCatalogStore.setState(useCatalogStore.getInitialState());
  models.mockReset().mockResolvedValue([kokoro, kartoffel]);
  voices.mockReset().mockResolvedValue(fullCatalog.voices);
  window.electronAPI = { tts: { models, voices } } as unknown as Window['electronAPI'];
});

afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('catalogue store', () => {
  it('goes from no cache to live, and to cached when the server stops', async () => {
    expect(status()).toBe('none');
    stop = followServer();
    await wait();
    expect(status()).toBe('live');
    expect(state().catalog).toEqual(fullCatalog);
    stop();
    expect(status()).toBe('cached');
    expect(state().catalog).toEqual(fullCatalog);
  });

  it('restores the cache after a relaunch, as not live', async () => {
    stop = followServer();
    await wait();
    const saved = localStorage.getItem('freekoko.catalog')!;
    expect(Object.keys(JSON.parse(saved).state)).toEqual(['catalog']);
    stop();
    useCatalogStore.setState(useCatalogStore.getInitialState());
    localStorage.setItem('freekoko.catalog', saved);
    await useCatalogStore.persist.rehydrate();
    expect(status()).toBe('cached');
    expect(state().catalog.voices).toHaveLength(92);
  });

  it('stops calling a model loading 30 s after the server is running', async () => {
    models.mockResolvedValue([kokoro, loadingGerman]);
    stop = followServer();
    await wait(29_999);
    expect(state().overdue).toBe(false);
    await wait(1);
    expect(state().overdue).toBe(true);
    stop();
    expect(state().overdue).toBe(false);
  });

  it('refreshes with growing delays while a model loads, then stops', async () => {
    models.mockResolvedValue([kokoro, loadingGerman]);
    voices.mockResolvedValue(kokoroVoices);
    stop = followServer();
    await wait();
    expect(status()).toBe('live');
    expect(germanLoading()).toBe(true);
    expect(selectModelLoading('kokoro')(state())).toBe(false);

    let calls = 1;
    for (const ms of [500, 1000, 2000, 5000, 10_000, 10_000]) {
      await wait(ms - 1);
      expect(models).toHaveBeenCalledTimes(calls);
      await wait(1);
      expect(models).toHaveBeenCalledTimes(++calls);
    }

    models.mockResolvedValue([kokoro, kartoffel]);
    voices.mockResolvedValue(fullCatalog.voices);
    await wait(10_000);
    expect(germanLoading()).toBe(false);
    expect(state().catalog.voices).toHaveLength(92);
    await wait(60_000);
    expect(models).toHaveBeenCalledTimes(calls + 1);
  });

  it('stops asking when the server stops', async () => {
    models.mockResolvedValue([kokoro, loadingGerman]);
    stop = followServer();
    await wait();
    stop();
    expect(germanLoading()).toBe(false);
    await wait(60_000);
    expect(models).toHaveBeenCalledTimes(1);
  });

  it('ignores an answer that arrives after the server stopped', async () => {
    stop = followServer();
    stop();
    await wait(60_000);
    expect(status()).toBe('none');
    expect(models).toHaveBeenCalledTimes(1);
  });

  it('keeps cached voices of a loading model, but not of a removed one', async () => {
    useCatalogStore.setState({ catalog: fullCatalog });
    models.mockResolvedValue([kokoro, loadingGerman]);
    voices.mockResolvedValue(kokoroVoices);
    stop = followServer();
    await wait();
    expect(state().catalog.voices).toEqual([...kokoroVoices, ...kartoffelVoices]);
    stop();

    models.mockResolvedValue([kokoro]);
    stop = followServer();
    await wait();
    expect(state().catalog.voices).toEqual(kokoroVoices);
  });

  it('keeps the same catalogue object when nothing changed', async () => {
    models.mockResolvedValue([kokoro, loadingGerman]);
    stop = followServer();
    await wait();
    const before = state().catalog;
    await wait(500);
    expect(models).toHaveBeenCalledTimes(2);
    expect(state().catalog).toBe(before);
  });

  it.each([
    ['models', () => models],
    ['voices', () => voices],
  ])('reports failing %s, keeps the cache and retries', async (_name, mock) => {
    useCatalogStore.setState({ catalog: fullCatalog });
    mock().mockResolvedValueOnce({ error: 'sidecar_unreachable', message: 'No answer.' });
    stop = followServer();
    await wait();
    expect(state()).toMatchObject({ error: 'sidecar_unreachable', live: false, catalog: fullCatalog });
    await wait(500);
    expect(state()).toMatchObject({ error: null, live: true });
  });
});
