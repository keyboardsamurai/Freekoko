import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isIpcError, listModels, listVoices } from '../lib/ipc';
import type { IpcError, ModelInfo, ModelParam, VoiceInfo } from '../lib/types';
import type { VoiceCatalog } from '../lib/voiceCatalog';
import { isRecord, safeStorage } from './storage';

interface CatalogState {
  /** The last one seen; empty until a server has run once. */
  catalog: VoiceCatalog;
  /** `catalog` comes from the server that is running now. */
  live: boolean;
  /** The running server had time to load every model; one that hasn't loaded
   * by now may have failed, which the server doesn't tell apart. */
  overdue: boolean;
  /** Why the last refresh failed. */
  error: string | null;
}

const isOptional = (v: unknown, type: 'string' | 'number' | 'boolean') =>
  v === undefined || typeof v === type;

const hasStrings = (v: Record<string, unknown>, ...keys: string[]) =>
  keys.every((key) => typeof v[key] === 'string');

const isParam = (v: unknown): v is ModelParam =>
  isRecord(v) &&
  hasStrings(v, 'id', 'label') &&
  (v.kind === 'enum'
    ? typeof v.default === 'string' &&
      Array.isArray(v.options) &&
      v.options.every((o) => typeof o === 'string')
    : v.kind === 'number' &&
      typeof v.default === 'number' &&
      ['min', 'max', 'step'].every((key) => isOptional(v[key], 'number')));

const isModel = (v: unknown): v is ModelInfo =>
  isRecord(v) &&
  hasStrings(v, 'id', 'name', 'defaultVoice') &&
  typeof v.sampleRate === 'number' &&
  typeof v.loaded === 'boolean' &&
  Array.isArray(v.params) &&
  v.params.every(isParam);

const isVoice = (v: unknown): v is VoiceInfo =>
  isRecord(v) &&
  hasStrings(v, 'id', 'model', 'name', 'language', 'languageName') &&
  // `Intl.DisplayNames` throws on anything that isn't a language tag.
  /^[a-z]{2,3}(-[a-z\d]+)*$/i.test(v.language as string) &&
  [undefined, 'Female', 'Male'].includes(v.gender as undefined) &&
  isOptional(v.quality, 'string') &&
  isOptional(v.description, 'string') &&
  isOptional(v.recommended, 'boolean');

/** The usable part of a cached catalogue. */
function readCatalog(saved: unknown): VoiceCatalog {
  const catalog = isRecord(saved) && isRecord(saved.catalog) ? saved.catalog : {};
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return {
    models: list(catalog.models).filter(isModel),
    voices: list(catalog.voices).filter(isVoice),
  };
}

/** Cached on disk, so voices have names while the server is stopped. */
export const useCatalogStore = create<CatalogState>()(
  persist(
    (): CatalogState => ({ catalog: { models: [], voices: [] }, live: false, overdue: false, error: null }),
    {
      name: 'freekoko.catalog',
      storage: safeStorage<Pick<CatalogState, 'catalog'>>(),
      partialize: ({ catalog }) => ({ catalog }),
      merge: (saved, current) => ({ ...current, catalog: readCatalog(saved) }),
    }
  )
);

export type CatalogStatus = 'none' | 'cached' | 'live';

export const selectCatalogStatus = ({ catalog, live }: CatalogState): CatalogStatus =>
  catalog.voices.length === 0 ? 'none' : live ? 'live' : 'cached';

/** Whether a model's voices can't be used yet. */
export const selectModelLoading =
  (modelId: string) =>
  ({ catalog, live }: CatalogState): boolean =>
    live && catalog.models.some((m) => m.id === modelId && !m.loaded);

const OVERDUE_MS = 30_000;
const RETRY_MS = [500, 1000, 2000, 5000, 10_000];

/**
 * Follows a running server: refreshes now, then again with a growing delay
 * until every model has loaded. Returns a stop function for when the server
 * goes away.
 */
export function followServer(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  const overdueTimer = setTimeout(() => useCatalogStore.setState({ overdue: true }), OVERDUE_MS);

  const refresh = async () => {
    // In this order: a model finishing in between then still reads as loading
    // and is asked again, instead of loaded but without voices.
    const models = await listModels();
    const voices = isIpcError(models) ? models : await listVoices();
    if (stopped) return;

    let done = false;
    if (isIpcError(models) || isIpcError(voices)) {
      const failure = isIpcError(models) ? models : (voices as IpcError);
      useCatalogStore.setState({ error: failure.error });
    } else {
      const { catalog: old } = useCatalogStore.getState();
      // The server lists no voices for a loading model; keep the known ones.
      const loading = new Set(models.filter((m) => !m.loaded).map((m) => m.id));
      for (const v of voices) loading.delete(v.model);
      const next = { models, voices: [...voices, ...old.voices.filter((v) => loading.has(v.model))] };
      useCatalogStore.setState({
        // Keeps the reference when nothing changed, so polling renders nothing.
        catalog: JSON.stringify(next) === JSON.stringify(old) ? old : next,
        live: true,
        error: null,
      });
      done = models.every((m) => m.loaded);
    }
    if (!done) {
      timer = setTimeout(refresh, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]);
    }
  };
  void refresh();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(overdueTimer);
    useCatalogStore.setState({ live: false, overdue: false, error: null });
  };
}
