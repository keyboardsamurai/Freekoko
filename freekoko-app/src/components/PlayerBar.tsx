import { useEffect, useMemo } from 'react';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { onTtsChunk, onTtsDone, onTtsError } from '../lib/ipc';
import { resolveVoice } from '../lib/voiceCatalog';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore, type ClipInfo } from '../store/usePlayerStore';
import { AudioPlayer } from './AudioPlayer';

/** "Heart · Kokoro · 1.0×", with ids standing in for names not known. */
function useClipLabel(clip: ClipInfo | null): string {
  const catalog = useCatalogStore((s) => s.catalog);
  if (!clip) return '';
  const { name, modelName } = resolveVoice(
    catalog,
    makeVoiceRef(clip.model ?? DEFAULT_MODEL, clip.voice)
  );
  const speed = clip.speed.toFixed(2).replace(/0$/, '');
  return `${name} · ${modelName} · ${speed}×`;
}

/** The app's only player. Mounted in the shell so no view can remount it. */
export function PlayerBar() {
  const { clip, requestId, generating, receivedChunks, totalChunks, sampleRate, item, playCount } =
    usePlayerStore();
  const handoff = usePlayerStore((s) => s.handoff);
  const label = useClipLabel(clip);

  useEffect(() => {
    const { chunk, finish, fail } = usePlayerStore.getState();
    const offs = [
      onTtsChunk(chunk),
      onTtsDone((evt) => finish(evt.requestId, evt.item)),
      onTtsError((evt) => fail(evt.requestId)),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const streamingSource = useMemo(
    () => (requestId ? { requestId, sampleRate, totalChunks } : undefined),
    [requestId, sampleRate, totalChunks]
  );

  function close() {
    usePlayerStore.getState().close();
    // The bar takes the focused button with it.
    document.querySelector<HTMLElement>('.sidebar-item[aria-current]')?.focus();
  }

  if (!clip) return null;
  return (
    <section className="player-bar" aria-label="Player">
      <AudioPlayer
        historyItemId={requestId ? null : (item?.id ?? null)}
        streamingSource={streamingSource}
        onStreamDone={handoff}
        playCount={playCount}
        text={clip.text}
        label={label}
        progress={generating ? { received: receivedChunks, total: totalChunks } : undefined}
        partial={item?.partial}
        saveItemId={item?.id}
        onClose={close}
      />
    </section>
  );
}
