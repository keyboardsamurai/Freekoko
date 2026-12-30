import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { friendlyError, incompleteSpeech } from '../lib/errors';
import { formatSpeed } from '../lib/format';
import { isIpcError, onStreamFailure, onTtsChunk, onTtsDone, onTtsError } from '../lib/ipc';
import { speak, stopGenerating } from '../lib/speak';
import { resolveVoice } from '../lib/voiceCatalog';
import { useAppStore, type Tab } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import {
  usePlayerStore,
  type ClipInfo,
  type PlayerControls,
  type PlayerOrigin,
} from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { AudioPlayer } from './AudioPlayer';
import { Icon, type IconName } from './Icon';

/** "Heart · English", with ids standing in for names not known. */
function useClipLabel(clip: ClipInfo | null): string {
  const catalog = useCatalogStore((s) => s.catalog);
  if (!clip) return '';
  const { name, family } = resolveVoice(
    catalog,
    makeVoiceRef(clip.model ?? DEFAULT_MODEL, clip.voice)
  );
  return `${name} · ${family}`;
}

/** `view` shows the clip; text from outside can be read in Generate. */
const SOURCES: Record<PlayerOrigin, { label: string; icon: IconName; view: Tab }> = {
  generate: { label: 'Generate', icon: 'waveform', view: 'generate' },
  studio: { label: 'Studio', icon: 'studio', view: 'studio' },
  history: { label: 'History', icon: 'clock', view: 'history' },
  external: { label: 'From another app', icon: 'import', view: 'generate' },
};

interface SourceProps {
  origin: PlayerOrigin;
  /** Which part of the source. */
  detail?: string;
  /** Its view is open already. */
  here: boolean;
}

function Source({ origin, detail, here }: SourceProps) {
  const { label, icon, view } = SOURCES[origin];
  let hint: string | undefined;
  if (!here) hint = origin === 'external' ? 'Show the text in Generate' : `Open ${label}`;
  return (
    <button
      type="button"
      className="player-source"
      aria-label={detail ? `${label} · ${detail}` : label}
      aria-disabled={here || undefined}
      title={hint}
      onClick={() => {
        if (here) return;
        if (origin === 'external') usePlayerStore.getState().setReader(true);
        useAppStore.getState().setTab(view);
      }}
    >
      <Icon name={icon} />
      <span className="player-source-text">
        <span>{label}</span>
        {detail && <span className="player-source-detail">{detail}</span>}
      </span>
    </button>
  );
}

const setPlaying = (playing: boolean) =>
  usePlayerStore.setState(playing ? { playing, finished: false } : { playing });
const setControls = (controls: PlayerControls | null) => usePlayerStore.setState({ controls });

function reportFailure(code: string, model?: string) {
  useAppStore.setState({
    speakError: `Couldn't generate audio. ${friendlyError(code, model)}`,
  });
}

/** The app's only player. Mounted in the shell so no view can remount it. */
export function PlayerBar() {
  // Not the whole store: it changes with every sentence.
  const {
    clip,
    origin,
    requestId,
    generating,
    receivedChunks,
    totalChunks,
    sampleRate,
    item,
    playCount,
    finished,
  } = usePlayerStore(
      useShallow((s) => ({
        clip: s.clip,
        origin: s.origin,
        requestId: s.requestId,
        generating: s.generating,
        receivedChunks: s.receivedChunks,
        totalChunks: s.totalChunks,
        sampleRate: s.sampleRate,
        item: s.item,
        playCount: s.playCount,
        finished: s.finished,
      }))
    );
  const { handoff, tick, ended, close } = usePlayerStore.getState();
  // The text shows in Generate, so from another view the button leads there.
  const reader = usePlayerStore((s) => s.reader);
  const currentTab = useAppStore((s) => s.currentTab);
  const setTab = useAppStore((s) => s.setTab);
  const textShown = currentTab === 'generate' && reader;
  const label = useClipLabel(clip);
  /** 0 if the clip isn't a block of the script any more. */
  const blockNumber = useStudioStore((s) =>
    origin === 'studio' && item ? s.blocks.findIndex((b) => b.audio?.itemId === item.id) + 1 : 0
  );
  const blockCount = useStudioStore((s) => s.blocks.length);

  // A clip that was heard to its end keeps the bar only where it belongs.
  const shown =
    clip !== null && (!finished || textShown || currentTab === SOURCES[origin].view);
  const failed = useAppStore((s) => s.generateFailed) && !shown;
  /** A generation started by Generate Again; nothing else reports its failure. */
  const againRef = useRef<{ id: string; model?: string } | null>(null);

  useEffect(() => {
    const { chunk, finish, fail } = usePlayerStore.getState();
    const offs = [
      onTtsChunk(chunk),
      onTtsDone((evt) => finish(evt.requestId, evt.item)),
      onTtsError((evt) => fail(evt.requestId)),
      onStreamFailure((evt) => {
        const again = againRef.current;
        if (evt.requestId !== again?.id) return;
        if (evt.saved) useAppStore.setState({ speakError: incompleteSpeech(evt.code, again.model) });
        else reportFailure(evt.code, again.model);
      }),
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

  /** For a clip whose file is gone. */
  async function generateAgain() {
    if (!clip) return;
    if (blockNumber > 0) {
      // Repairs the script; a clip of its own would leave the block broken.
      const { blocks, regenerate } = useStudioStore.getState();
      close();
      setTab('studio');
      await regenerate(blocks[blockNumber - 1]!.id);
      return;
    }
    // Its own button is about to go.
    document.querySelector<HTMLElement>('.audio-playpause')?.focus();
    const { text, voice, model, speed, params } = clip;
    useAppStore.setState({ speakError: null });
    const res = await speak({ text, voice, model, speed, params }, origin);
    if (!res) return;
    if (isIpcError(res)) reportFailure(res.error, model);
    else againRef.current = { id: res.requestId, model };
  }

  // Whatever takes the focused button away, the keyboard stays in the window.
  // React sends no blur event for an element it removes.
  const hadFocus = useRef(false);
  const visible = shown || failed;
  useLayoutEffect(() => {
    if (visible || !hadFocus.current) return;
    hadFocus.current = false;
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest('[hidden]')) return;
    document.querySelector<HTMLElement>('.sidebar-item[aria-current]')?.focus();
  }, [visible]);

  const focus = {
    onFocus: () => {
      hadFocus.current = true;
    },
    onBlur: () => {
      hadFocus.current = false;
    },
  };

  return (
    <>
      {clip && (
        <section className="player-bar" aria-label="Player" hidden={!shown} {...focus}>
          <AudioPlayer
            keys={shown}
            source={
              <Source
                origin={origin}
                detail={blockNumber > 0 ? `Block ${blockNumber} of ${blockCount}` : undefined}
                here={origin === 'external' ? textShown : currentTab === origin}
              />
            }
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
            speed={`${formatSpeed(clip.speed)}×`}
            progress={generating ? { received: receivedChunks, total: totalChunks } : undefined}
            partial={item?.partial}
            saveItemId={item?.id}
            onClose={close}
            onStop={() => void stopGenerating()}
            onGenerateAgain={() => void generateAgain()}
          />
        </section>
      )}
      {failed && (
        <section className="player-bar player-failure" aria-label="Generation" {...focus}>
          <Icon name="warning" />
          <span>Couldn’t generate audio.</span>
          <button type="button" className="btn" onClick={() => setTab('generate')}>
            Show
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => useAppStore.setState({ generateFailed: false })}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </section>
      )}
    </>
  );
}
