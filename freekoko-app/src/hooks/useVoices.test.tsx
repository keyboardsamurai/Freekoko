import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useDefaultVoice, useVoiceSync } from './useVoices';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import type { AppSettings, ServerState } from '../lib/types';
import { fullCatalog } from '../lib/voiceCatalog.fixture';

let saved: Partial<AppSettings>;
let changeSettings: (s: Partial<AppSettings>) => void;
const models = vi.fn();

const server = (state: ServerState) =>
  act(async () => useAppStore.setState({ status: { state, port: 5002 } }));

async function mount() {
  renderHook(() => useVoiceSync());
  const a = renderHook(() => useDefaultVoice());
  const b = renderHook(() => useDefaultVoice());
  await act(async () => undefined);
  return { a: () => a.result.current, b: () => b.result.current };
}

beforeEach(() => {
  localStorage.clear();
  useCatalogStore.setState(useCatalogStore.getInitialState());
  useVoiceStore.setState(useVoiceStore.getInitialState());
  useAppStore.setState({ status: { state: 'idle', port: 5002 } });
  saved = { defaultVoice: 'kokoro:af_heart' };
  models.mockReset().mockResolvedValue(fullCatalog.models);
  window.electronAPI = {
    tts: { models, voices: async () => fullCatalog.voices },
    settings: { getAll: async () => saved, set: async (p: Partial<AppSettings>) => p },
    history: { list: async () => [] },
    onSettingsChanged: (cb: typeof changeSettings) => {
      changeSettings = cb;
      return () => undefined;
    },
  } as unknown as Window['electronAPI'];
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('voice sync', () => {
  it('loads the catalogue only while the server runs', async () => {
    await mount();
    expect(models).not.toHaveBeenCalled();
    await server('running');
    expect(useCatalogStore.getState()).toMatchObject({ live: true, catalog: fullCatalog });
    await server('stopping');
    expect(useCatalogStore.getState()).toMatchObject({ live: false, catalog: fullCatalog });
    await server('running');
    expect(models).toHaveBeenCalledTimes(2);
  });

  it('shares one voice between views and follows Settings', async () => {
    const { a, b } = await mount();
    expect(a().ref).toBe('kokoro:af_heart');
    await act(async () => void a().select('kokoro:bf_emma'));
    expect(b().ref).toBe('kokoro:bf_emma');
    act(() => changeSettings({ defaultVoice: 'kokoro:am_adam' }));
    expect(a().ref).toBe('kokoro:am_adam');
  });

  it('replaces a missing voice once the server shows it is gone', async () => {
    saved = { defaultVoice: 'kartoffel-nano:x99' };
    const { a } = await mount();
    expect(a().ref).toBe('kartoffel-nano:x99');
    expect(a().missing).toBeUndefined();
    await server('running');
    expect(a()).toMatchObject({ ref: 'kartoffel-nano:m10', missing: 'kartoffel-nano:x99' });
  });

  it('switches to the German voice on a first run in German', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('de-DE');
    const { a } = await mount();
    expect(a().ref).toBe('kokoro:af_heart');
    await server('running');
    expect(a().ref).toBe('kartoffel-nano:m10');
  });
});
