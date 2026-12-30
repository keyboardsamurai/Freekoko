import { useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { onTtsChunk, onTtsDone, onTtsError } from '../lib/ipc';
import { resolveVoice } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore, type ClipInfo, type PlayerControls } from '../store/usePlayerStore';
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

const setPlaying = (playing: boolean) => usePlayerStore.setState({ playing });
const setControls = (controls: PlayerControls | null) => usePlayerStore.setState({ controls });

/** The app's only player. Mounted in the shell so no view can remount it. */
export function PlayerBar() {
  // Not the whole store: it changes with every sentence.
  const { clip, requestId, generating, receivedChunks, totalChunks, sampleRate, item, playCount } =
    usePlayerStore(
      useShallow((s) => ({
        clip: s.clip,
        requestId: s.requestId,
        generating: s.generating,
        receivedChunks: s.receivedChunks,
        totalChunks: s.totalChunks,
        sampleRate: s.sampleRate,
        item: s.item,
        playCount: s.playCount,
      }))
    );
  const { handoff, tick, ended } = usePlayerStore.getState();
  // The text shows in Generate, so from another view the button leads there.
  const reader = usePlayerStore((s) => s.reader);
  const textShown = useAppStore((s) => s.currentTab === 'generate') && reader;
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

  function toggleText() {
    usePlayerStore.getState().setReader(!textShown);
    if (!textShown) useAppStore.getState().setTab('generate');
  }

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
        onTime={tick}
        onPlayingChange={setPlaying}
        onEnded={ended}
        controlsRef={setControls}
        textShown={textShown}
        onToggleText={toggleText}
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
