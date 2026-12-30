import { useEffect, useMemo } from 'react';
import { getAllSettings, onSettingsChanged } from '../lib/ipc';
import type { VoiceRef } from '../lib/types';
import { effectiveParams, resolveDefaultVoice, resolveVoice } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { followServer, useCatalogStore } from '../store/useCatalogStore';
import {
  applyFirstRunVoice,
  loadDefaultVoice,
  receiveDefaultVoice,
  saveDefaultVoice,
  useVoiceStore,
} from '../store/useVoiceStore';

/** Feeds the voice catalogue and default voice into the stores. Mount once, in App. */
export function useVoiceSync() {
  const running = useAppStore((s) => s.status.state === 'running');
  const { catalog, live } = useCatalogStore();
  const defaultVoice = useVoiceStore((s) => s.defaultVoice);
  const firstGermanRun = useVoiceStore((s) => s.firstGermanRun);

  useEffect(() => {
    getAllSettings()
      .then((s) => {
        // A voice picked before this arrived is newer.
        void loadDefaultVoice(useVoiceStore.getState().defaultVoice ?? s.defaultVoice);
      })
      .catch(() => undefined);
    return onSettingsChanged((s) => receiveDefaultVoice(s.defaultVoice));
  }, []);

  useEffect(() => (running ? followServer() : undefined), [running]);

  useEffect(
    () => applyFirstRunVoice(catalog, live),
    [catalog, live, defaultVoice, firstGermanRun]
  );
}

/** The current voice, shared by every view, and how to change it. */
export function useDefaultVoice() {
  const saved = useVoiceStore((s) => s.defaultVoice);
  const { catalog, live } = useCatalogStore();
  const resolved = useMemo(() => resolveDefaultVoice(catalog, live, saved), [catalog, live, saved]);
  return { ...resolved, select: saveDefaultVoice };
}

/** The voice's model and the values its parameters have right now. */
export function useVoiceParams(ref: VoiceRef) {
  const catalog = useCatalogStore((s) => s.catalog);
  const stored = useVoiceStore((s) => s.params);
  return useMemo(() => {
    const { model } = resolveVoice(catalog, ref);
    return { model, params: effectiveParams(model, model && stored[model.id]) };
  }, [catalog, ref, stored]);
}
