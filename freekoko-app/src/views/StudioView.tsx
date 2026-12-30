import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import type { StudioExportFormat } from '@shared/types';
import { Checkbox } from '../components/Checkbox';
import { Icon } from '../components/Icon';
import { ParamField } from '../components/ParamField';
import { ProgressBar } from '../components/ProgressBar';
import { Segmented } from '../components/Segmented';
import { ServerNotice } from '../components/ServerNotice';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { VoicePicker } from '../components/VoicePicker';
import { useRunKeys } from '../hooks/useRunKeys';
import { friendlyError } from '../lib/errors';
import {
  cancelExport,
  confirmDialog,
  exportStudio,
  isIpcError,
  onExportProgress,
} from '../lib/ipc';
import { serverHint } from '../lib/serverStatus';
import {
  blockParams,
  detectSpeakers,
  isStale,
  MAX_BLOCK_CHARS,
  MAX_BLOCKS,
  MAX_NAME_CHARS,
  parseScript,
  planBlock,
  resolveScriptVoice,
  sameSpeaker,
  scriptTitle,
  speakersOf,
  voiceOf,
  type FoundSpeaker,
  type StudioBlock,
  type StudioContext,
} from '../lib/studio';
import { carriesFiles, insertText, readDroppedText } from '../lib/textFile';
import type { HistoryItem, VoiceRef } from '../lib/types';
import { effectiveParams, langOf, resolveVoice } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { HISTORY_LIMIT, useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  followStudioInputs,
  knownSpeakers,
  MAX_GAP_MS,
  studioContext,
  useStudioStore,
} from '../store/useStudioStore';

const FORMATS: { id: StudioExportFormat; label: string }[] = [
  { id: 'wav', label: 'WAV' },
  { id: 'm4a', label: 'M4A' },
  { id: 'flac', label: 'FLAC' },
];
const PLAYER_BUSY = 'Stop the current generation first';

const blocksText = (n: number) => `${n} ${n === 1 ? 'block' : 'blocks'}`;
/** "1 block changed, 2 not generated." */
function openText(changed: number, missing: number): string {
  if (changed === 0) return `${blocksText(missing)} not generated.`;
  return `${blocksText(changed)} changed${missing ? `, ${missing} not generated` : ''}.`;
}
const textId = (blockId: string) => `studio-text-${blockId}`;
const focusText = (blockId: string | undefined) =>
  document.getElementById(blockId ? textId(blockId) : 'studio-paste')?.focus();
/** Before a strip goes and takes the focused button with it. */
const leaveStrip = () =>
  document.querySelector<HTMLElement>('#studio-export, #studio-paste')?.focus();
const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && ['text', 'number', 'search'].includes(target.type));

type Status = 'unknown' | 'empty' | 'none' | 'stale' | 'ready' | 'generating' | 'error';

const STATUS: Record<Status, { label: string; title?: string }> = {
  unknown: { label: '' },
  empty: { label: 'No text', title: 'Blocks without text are skipped' },
  none: { label: 'Not generated' },
  stale: {
    label: 'Changed',
    title: 'The text, voice, settings, speed or pronunciation changed since this was generated',
  },
  ready: { label: 'Ready' },
  generating: { label: 'Generating…' },
  error: { label: 'Failed' },
};

export function StudioView() {
  const { blocks, cast, speed, defaultVoice, pronunciations } = useStudioStore();
  const { unsaved, running, stopping, waiting, currentBlockId, runFailed } = useStudioStore();
  const loadHistory = useHistoryStore((s) => s.loadHistory);
  const { progress, errors, runError, undoable, generateAll, stop } = useStudioStore();
  const catalog = useCatalogStore((s) => s.catalog);
  const live = useCatalogStore((s) => s.live);
  const history = useHistoryStore((s) => s.items);
  const historyLoaded = useHistoryStore((s) => s.loaded);
  const historyError = useHistoryStore((s) => s.error);
  const active = useAppStore((s) => s.currentTab === 'studio');
  const noServer = useAppStore((s) => serverHint(s.status, 'generate'));
  const playerBusy = usePlayerStore((s) => s.generating);
  const loadedId = usePlayerStore((s) => (s.queue[s.queueIndex] ?? s.item)?.id);
  /** The block that Play All has come to. */
  const queuedId = usePlayerStore((s) => s.queue[s.queueIndex]?.id);
  const [exporting, setExporting] = useState(false);
  /** 0 to 1 while an export runs. */
  const [exported, setExported] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const closeExport = useCallback(() => setExporting(false), []);
  const speakerListId = useId();
  const noteId = useId();
  const limitId = useId();
  /** The paste box. Kept here, so that Undo can't lose what is in it. */
  const [draft, setDraft] = useState('');

  useEffect(followStudioInputs, []);

  const context = useMemo(
    () => studioContext({ cast, speed, defaultVoice, pronunciations }, { catalog, live }),
    [cast, speed, defaultVoice, pronunciations, catalog, live]
  );
  const known = context !== null && historyLoaded;

  const recordings = useMemo(() => new Map(history.map((i) => [i.id, i])), [history]);
  // ponytail: hashes the whole script on every edit; cache the key per block
  // if scripts of several megabytes ever feel slow.
  const states = useMemo(() => {
    const ids = new Set(recordings.keys());
    return blocks.map((block): { status: Status; item?: HistoryItem } => {
      const item = block.audio && recordings.get(block.audio.itemId);
      if (!block.text.trim()) return { status: 'empty' };
      if (!context || !historyLoaded) return { status: 'unknown', item };
      if (!isStale(block, planBlock(block, context).key, ids)) return { status: 'ready', item };
      return { status: item ? 'stale' : 'none', item };
    });
  }, [blocks, context, historyLoaded, recordings]);

  const ready = states.flatMap((s) => (s.status === 'ready' && s.item ? [s.item] : []));
  const spoken = states.filter((s) => s.status !== 'empty').length;
  const open = spoken - ready.length;
  const changed = states.filter((s) => s.status === 'stale').length;
  /** Recordings that Generate All would push out of History. */
  const pushedOut = known && open > 0 && !running ? history.length + open - HISTORY_LIMIT : 0;
  const lost = known && blocks.some((b, i) => b.audio && states[i]!.status !== 'empty' && !states[i]!.item);

  const notDone = !known
    ? 'Loading the recordings.'
    : spoken === 0
      ? 'Write some text first.'
      : open > 0
        ? `${openText(changed, open - changed)} Generate to export.`
        : undefined;
  const noGenerate =
    noServer ??
    (!known || spoken === 0
      ? notDone
      : open === 0
        ? 'Every block is up to date.'
        : undefined);
  /** Beside Generate All: keyboard users never see a tooltip. */
  const note = running ? undefined : (noGenerate ?? notDone);
  const noPlay = playerBusy ? PLAYER_BUSY : notDone;
  const noExport = exported !== null ? friendlyError('export_busy') : notDone;

  // For the menu bar, which offers Export Script… only then.
  const canExport = blocks.length > 0 && !noExport;
  useEffect(() => {
    useStudioStore.setState({ canExport });
  }, [canExport]);

  const start = () => {
    if (!running && !noGenerate) void generateAll();
  };
  useRunKeys({ active, running, onStart: start, onStop: stop });

  const undo = () => {
    const blockId = undoable?.blockId;
    flushSync(() => useStudioStore.getState().undo());
    focusText(blockId ?? useStudioStore.getState().blocks[0]?.id);
  };
  /** Room for a removed block may be gone. */
  const noUndo =
    undoable?.kind === 'block' && blocks.length >= MAX_BLOCKS
      ? `A script has up to ${MAX_BLOCKS} blocks. Remove one first.`
      : undefined;

  /** Typed since the last change that can be undone: ⌘Z is for the typing then. */
  const typed = useRef(false);
  useEffect(() => {
    typed.current = false;
  }, [undoable]);

  const onShortcut = useRef<(e: globalThis.KeyboardEvent) => void>(undefined);
  useEffect(() => {
    onShortcut.current = (e) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const sheetOpen = document.querySelector('dialog[open]') !== null;
      if (key === 's') {
        // Also when it does nothing: the player would save its clip.
        e.preventDefault();
        if (!e.repeat && !sheetOpen && blocks.length > 0 && !noExport) setExporting(true);
      } else if (key === 'z' && undoable && !noUndo && !sheetOpen) {
        if (typed.current && isTextField(e.target)) return;
        e.preventDefault();
        if (!e.repeat) undo();
      }
    };
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (e: globalThis.KeyboardEvent) => onShortcut.current?.(e);
    // Captured, to be ahead of the player's ⌘S.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active]);

  // Follows Play All, also when the view is opened again, but never takes a text
  // away from someone who is writing in it.
  const blocksRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!active || !queuedId || isTextField(document.activeElement)) return;
    const smooth = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
    blocksRef.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'instant' });
  }, [active, queuedId]);

  // A run that ended with failures shows the first of them, but not to someone
  // who has begun to write in another place meanwhile.
  const wroteDuringRun = useRef(false);
  const showFailure = useRef(false);
  useEffect(() => {
    wroteDuringRun.current = false;
    if (!running) return;
    return () => {
      showFailure.current = !wroteDuringRun.current;
    };
  }, [running]);
  useEffect(() => {
    if (running || !active || !showFailure.current) return;
    showFailure.current = false;
    // A single block was started from its own button, so it is in sight.
    if (runFailed && progress.total > 1) {
      blocksRef.current?.querySelector('[data-failed]')?.scrollIntoView({ block: 'start' });
    }
  }, [running, active, runFailed, progress.total]);

  const playQueue = () => usePlayerStore.getState().playQueue(ready, 'studio');

  const newScript = async () => {
    const ok = await confirmDialog({
      message: 'Start a new script?',
      detail:
        'This removes every block of the current one. You can undo it until you create the next script or quit freekoko. The recordings stay in History.',
      confirmLabel: 'New Script',
      destructive: true,
    });
    if (!ok || useStudioStore.getState().running) return;
    flushSync(() => useStudioStore.getState().setScript([]));
    focusText(undefined);
  };

  const runExport = async (format: StudioExportFormat, title: string) => {
    setExportError(null);
    useAppStore.setState({ savedPath: null });
    setExported(0);
    const off = onExportProgress(({ fraction }) => setExported(fraction));
    const res = await exportStudio({
      itemIds: ready.map((i) => i.id),
      format,
      title,
      gapMs: useStudioStore.getState().gapMs,
    });
    off();
    setExported(null);
    if (isIpcError(res)) setExportError(`Couldn't export the script. ${friendlyError(res.error)}`);
    else if (res.savedPath) useAppStore.setState({ savedPath: res.savedPath });
  };

  const cancel = async () => {
    // Its button is about to go.
    document.getElementById('studio-export')?.focus();
    if (isIpcError(await cancelExport())) setExportError("Couldn't cancel the export. Try again.");
  };

  const addBlock = () => {
    const id = flushSync(() => useStudioStore.getState().addBlock());
    if (id) focusText(id);
  };

  return (
    <section
      className="view studio-view"
      onInputCapture={() => {
        typed.current = true;
        wroteDuringRun.current = true;
      }}
    >
      <Toolbar title="Studio">
        {blocks.length > 0 && (
          <>
            <button
              type="button"
              className="btn"
              aria-disabled={running || undefined}
              title={running ? 'Stop generating first' : undefined}
              onClick={() => {
                if (!running) void newScript();
              }}
            >
              New Script…
            </button>
            <button
              id="studio-export"
              type="button"
              className="btn"
              aria-disabled={!!noExport || undefined}
              aria-describedby={noExport && note ? noteId : undefined}
              aria-keyshortcuts="Meta+S"
              title={noExport ?? 'Export (⌘S)'}
              onClick={() => {
                if (!noExport) setExporting(true);
              }}
            >
              Export…
            </button>
            <button
              type="button"
              className="btn"
              aria-disabled={!!noPlay || undefined}
              aria-describedby={noPlay && note ? noteId : undefined}
              title={noPlay}
              onClick={() => {
                if (!noPlay) playQueue();
              }}
            >
              Play All
            </button>
          </>
        )}
      </Toolbar>
      <ServerNotice />

      {runError && (
        <Notice text={runError} onDismiss={() => useStudioStore.setState({ runError: null })} />
      )}
      {exportError && <Notice text={exportError} onDismiss={() => setExportError(null)} />}
      {pushedOut > 0 && (
        <div className="notice">
          <span id={limitId} className="notice-text">
            History keeps the newest {HISTORY_LIMIT} recordings. Generating{' '}
            {open === 1 ? 'this block' : `these ${open} blocks`} deletes{' '}
            {pushedOut === 1 ? 'the oldest one' : `the ${pushedOut} oldest`}. Save the ones you want
            to keep.
          </span>
        </div>
      )}
      {unsaved && (
        <Notice text="This script is too large to be saved and will be lost when freekoko quits. Shorten it, or copy the text somewhere safe." />
      )}
      {historyError && !historyLoaded && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">Couldn’t load the recordings. {historyError}</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              leaveStrip();
              void loadHistory();
            }}
          >
            Try Again
          </button>
        </div>
      )}

      {undoable && (
        <div className="studio-strip">
          <span className="studio-undo-text">{undoable.what}</span>
          <button
            type="button"
            className="btn"
            aria-disabled={!!noUndo || undefined}
            aria-keyshortcuts="Meta+Z"
            title={noUndo ?? 'Undo (⌘Z)'}
            onClick={() => {
              if (!noUndo) undo();
            }}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              leaveStrip();
              useStudioStore.setState({ undoable: null });
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {running && (
        <div className="studio-strip">
          <span>
            {waiting ? (
              'Waiting for the server…'
            ) : (
              <>
                {stopping ? 'Stopping after block' : 'Generating'}{' '}
                {Math.min(progress.done + 1, progress.total)} of {progress.total}
              </>
            )}
          </span>
          <ProgressBar
            value={progress.done / progress.total}
            label="Generation progress"
            busy={!waiting}
          />
        </div>
      )}
      {exported !== null && (
        <div className="studio-strip">
          <span>Exporting…</span>
          <ProgressBar value={exported} label="Export progress" />
          <button type="button" className="btn" onClick={() => void cancel()}>
            Cancel
          </button>
        </div>
      )}

      {blocks.length === 0 ? (
        <EmptyScript text={draft} setText={setDraft} onAddBlock={addBlock} />
      ) : (
        <div className="view-body">
          {context && <Cast blocks={blocks} context={context} live={live} />}
          <ol ref={blocksRef} className="studio-blocks" role="list">
            {blocks.map((block, i) => (
              <BlockRow
                key={block.id}
                block={block}
                number={i + 1}
                last={i === blocks.length - 1}
                status={block.id === currentBlockId ? 'generating' : states[i]!.status}
                item={states[i]!.item}
                error={errors[block.id]}
                context={context}
                loaded={!!loadedId && states[i]!.item?.id === loadedId}
                canPlay={!playerBusy}
                canGenerate={known && !noServer && !running}
                speakerListId={speakerListId}
              />
            ))}
          </ol>
          <datalist id={speakerListId}>
            {knownSpeakers(blocks, cast).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <div className="studio-end">
            <button
              type="button"
              className="btn"
              aria-disabled={blocks.length >= MAX_BLOCKS || undefined}
              title={
                blocks.length >= MAX_BLOCKS ? `A script has up to ${MAX_BLOCKS} blocks` : undefined
              }
              onClick={addBlock}
            >
              <Icon name="plus" />
              Add Block
            </button>
            {known && open > 0 && ready.length > 0 && (
              <button
                type="button"
                className="btn"
                aria-disabled={playerBusy || undefined}
                title={playerBusy ? PLAYER_BUSY : openText(changed, open - changed)}
                onClick={playQueue}
              >
                <Icon name="play" />
                {ready.length === 1 ? 'Play the Ready Block' : `Play the ${ready.length} Ready Blocks`}
              </button>
            )}
            {lost && (
              <p className="text-meta">
                History keeps the newest {HISTORY_LIMIT} recordings. Blocks whose recording is gone
                count as not generated.
              </p>
            )}
          </div>
        </div>
      )}

      {blocks.length > 0 && (
        <div className="composer">
          {context && <ScriptSettings context={context} live={live} />}
          <div className="composer-end">
            {note && (
              <span id={noteId} className="text-meta">
                {note}
              </span>
            )}
            {/* One element for both, so it keeps keyboard focus. */}
            <button
              type="button"
              className={`btn composer-action studio-run${running ? '' : ' btn-primary'}`}
              aria-disabled={(running ? stopping : !!noGenerate) || undefined}
              aria-describedby={
                [note && noteId, pushedOut > 0 && limitId].filter(Boolean).join(' ') || undefined
              }
              aria-keyshortcuts={running ? 'Escape Meta+.' : 'Meta+Enter'}
              onClick={running ? stop : start}
            >
              {running ? (
                waiting ? (
                  'Stop'
                ) : (
                  'Stop After This Block'
                )
              ) : (
                <>
                  Generate All <kbd aria-hidden="true">⌘↩</kbd>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {exporting && (
        <ExportSheet
          defaultTitle={scriptTitle(blocks)}
          onClose={closeExport}
          onExport={(format, title) => void runExport(format, title)}
        />
      )}
    </section>
  );
}

function Notice({ text, onDismiss }: { text: string; onDismiss?: () => void }) {
  return (
    <div className="notice notice-danger" role="alert">
      <span className="notice-text">{text}</span>
      {onDismiss && (
        <button
          type="button"
          className="btn btn-icon"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => {
            leaveStrip();
            onDismiss();
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

// --- Empty state ---------------------------------------------------------------

function EmptyScript({
  text,
  setText,
  onAddBlock,
}: {
  text: string;
  setText: (text: string) => void;
  onAddBlock: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  /** What the user said about a name, by the name in lower case. */
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const speakers = useMemo(() => detectSpeakers(text), [text]);
  const isSpeaker = ({ name, phrase }: FoundSpeaker) => choices.get(name.toLowerCase()) ?? !phrase;
  const blank = !text.trim();

  const create = () => {
    if (blank) return;
    const blocks = parseScript(
      text,
      new Set(speakers.filter((s) => !isSpeaker(s)).map((s) => s.name))
    );
    if (blocks.length === 0) {
      setError('This script has names but nothing for them to say. Add text after the colons.');
      return;
    }
    if (blocks.length > MAX_BLOCKS) {
      setError(
        `This script has ${blocks.length} blocks, and Studio takes up to ${MAX_BLOCKS}. Paste it in parts.`
      );
      return;
    }
    flushSync(() => {
      useStudioStore.getState().setScript(blocks);
      setText('');
    });
    focusText(useStudioStore.getState().blocks[0]?.id);
  };

  return (
    <div className="view-body">
      <div className="studio-empty">
        <h3>No script yet</h3>
        <label htmlFor="studio-paste">
          Paste a script. A line that starts with a name and a colon is spoken by that person.
        </label>
        <textarea
          id="studio-paste"
          value={text}
          placeholder={'Anna: Hello.\nBen: Hi Anna, how are you?'}
          aria-describedby={error ? 'studio-paste-error' : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onDragOver={(e) => {
            if (carriesFiles(e)) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!carriesFiles(e)) return;
            e.preventDefault();
            const editor = e.currentTarget;
            void readDroppedText([...e.dataTransfer.files]).then((dropped) => {
              if ('error' in dropped) setError(dropped.error);
              // Creating the script may have been quicker.
              else if (editor.isConnected) {
                const range: [number, number] = [editor.selectionStart, editor.selectionEnd];
                insertText(editor, dropped.text, range, setText);
              }
            });
          }}
        />
        {speakers.length > 0 && (
          <fieldset className="studio-speakers">
            <legend>Speakers found. A name you untick stays in the text.</legend>
            {speakers.map((found) => (
              <Checkbox
                key={found.name.toLowerCase()}
                label={`${found.name} (${found.lines} ${found.lines === 1 ? 'line' : 'lines'})`}
                checked={isSpeaker(found)}
                onChange={(e) => {
                  setChoices(new Map(choices).set(found.name.toLowerCase(), e.target.checked));
                  setError(null);
                }}
              />
            ))}
          </fieldset>
        )}
        {error && (
          <p id="studio-paste-error" className="studio-error" role="alert">
            {error}
          </p>
        )}
        <div className="studio-empty-actions">
          {/* With text in the box, an empty block would throw it away. */}
          {blank && (
            <>
              <span id="studio-create-note" className="text-meta">
                Paste a script first.
              </span>
              <button type="button" className="btn" onClick={onAddBlock}>
                Start with an Empty Block
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-primary"
            aria-disabled={blank || undefined}
            aria-describedby={blank ? 'studio-create-note' : undefined}
            onClick={create}
          >
            Create Script
          </button>
        </div>
      </div>
    </div>
  );
}

// --- Cast ------------------------------------------------------------------------

/** The voice if the running server doesn't have it. */
const missingVoice = (context: StudioContext, live: boolean, voice: VoiceRef | null) =>
  resolveScriptVoice(context.catalog, live, voice).missing;

function ScriptSettings({ context, live }: { context: StudioContext; live: boolean }) {
  const { setDefaultVoice, setSpeed } = useStudioStore.getState();
  const scriptVoice = useStudioStore((s) => s.defaultVoice);
  return (
    <>
      <div className="studio-default-voice" role="group" aria-label="Default voice">
        <span className="field-label" aria-hidden="true">
          Default voice
        </span>
        <VoicePicker
          value={context.defaultVoice}
          missing={missingVoice(context, live, scriptVoice)}
          onChange={setDefaultVoice}
        />
      </div>
      <SpeedSlider value={context.speed} onChange={setSpeed} />
    </>
  );
}

function Cast({
  blocks,
  context,
  live,
}: {
  blocks: StudioBlock[];
  context: StudioContext;
  live: boolean;
}) {
  const { setVoice, renameSpeaker } = useStudioStore.getState();
  const speakers = speakersOf(blocks);
  const listRef = useRef<HTMLUListElement>(null);

  const rename = (from: string, to: string) => {
    renameSpeaker(from, to);
    // A merge takes the row away, and the focus with it. Later: when the field
    // is being left, the focus has not arrived yet.
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      [...(listRef.current?.querySelectorAll<HTMLInputElement>('.studio-cast-name') ?? [])]
        .find((input) => sameSpeaker(input.value, to))
        ?.focus();
    });
  };

  return (
    <details className="studio-cast" open>
      <summary>
        Cast <span className="text-meta">{speakers.length}</span>
      </summary>
      {speakers.length === 0 && <p className="text-meta">Name a speaker to choose a voice.</p>}
      <ul ref={listRef} role="list">
        {speakers.map((name, i) => {
          const chosen = context.cast.some((c) => sameSpeaker(c.name, name));
          const voice = voiceOf(name, context);
          return (
            // By position: a renamed speaker keeps the row, and the focus in it.
            <li key={i} role="group" aria-label={name}>
              <SpeakerName name={name} onRename={(to) => rename(name, to)} />
              <VoicePicker
                value={voice}
                missing={missingVoice(context, live, voice)}
                onChange={(ref) => setVoice(name, ref)}
              />
              {chosen ? (
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label={`Use the default voice for ${name}`}
                  title="Use the default voice"
                  onClick={(e) => {
                    // This button is about to go.
                    e.currentTarget.parentElement
                      ?.querySelector<HTMLElement>('.voice-trigger')
                      ?.focus();
                    setVoice(name, null);
                  }}
                >
                  <Icon name="reset" />
                </button>
              ) : (
                <span className="text-meta">Default voice</span>
              )}
              {speakers.length > 1 && (
                <select
                  className="studio-merge"
                  aria-label={`Merge ${name} into another speaker`}
                  value=""
                  onChange={(e) => rename(name, e.target.value)}
                >
                  <option value="" disabled>
                    Merge into…
                  </option>
                  {speakers
                    .filter((other) => other !== name)
                    .map((other) => (
                      <option key={other} value={other}>
                        {other}
                      </option>
                    ))}
                </select>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** Takes effect on Return or when it is left: a half-typed name could be
 * someone else's. */
function SpeakerName({ name, onRename }: { name: string; onRename: (to: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    setDraft(null);
    const to = draft?.trim();
    if (to && to !== name) onRename(to);
  };
  return (
    <input
      type="text"
      className="studio-cast-name"
      aria-label={`Name of ${name}`}
      title="Rename in every block"
      maxLength={MAX_NAME_CHARS}
      value={draft ?? name}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && !e.metaKey) commit();
        if (e.key === 'Escape' && draft !== null) {
          // It must not stop a run as well.
          e.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}

// --- One block ---------------------------------------------------------------------

interface BlockRowProps {
  block: StudioBlock;
  number: number;
  last: boolean;
  status: Status;
  /** Its recording, also when that is out of date. */
  item?: HistoryItem;
  error?: string;
  context: StudioContext | null;
  /** The player has the recording loaded. */
  loaded: boolean;
  canPlay: boolean;
  canGenerate: boolean;
  speakerListId: string;
}

/** After a split, puts the caret where it was in the whole text. */
function followCaret(ids: string[], whole: string, caret: number) {
  flushSync(() => undefined);
  let from = 0;
  for (const id of ids) {
    const field = document.getElementById(textId(id)) as HTMLTextAreaElement | null;
    if (!field) return;
    const start = whole.indexOf(field.value, from);
    from = start + field.value.length;
    if (caret > from && id !== ids.at(-1)) continue;
    field.focus();
    const at = Math.min(Math.max(0, caret - start), field.value.length);
    field.setSelectionRange(at, at);
    return;
  }
}

/** Memoised: typing in one block must not render five hundred. */
const BlockRow = memo(function BlockRow(props: BlockRowProps) {
  const { block, number, last, item, error, context, loaded, canPlay, canGenerate } = props;
  const { updateBlock, moveBlock, removeBlock, regenerate } = useStudioStore.getState();
  const { id } = block;
  const status = error && props.status !== 'generating' ? 'error' : props.status;
  const label = (action: string) => `${action} block ${number}`;
  const empty = !block.text.trim();
  const generate = item ? 'Regenerate' : 'Generate';

  const move = (by: -1 | 1) => {
    if (by < 0 ? number === 1 : last) return;
    const focused = document.activeElement as HTMLElement | null;
    flushSync(() => moveBlock(id, by));
    // Moving the row in the document takes the focus away.
    focused?.focus();
    focused?.closest('.studio-block')?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // In a text field, ⌥ and an arrow move the caret by a paragraph.
    const wanted = e.ctrlKey && e.metaKey ? !e.altKey : e.altKey && !e.metaKey && !e.ctrlKey;
    if (!wanted || e.shiftKey || (e.altKey && isTextField(e.target))) return;
    // In the settings the arrows belong to the fields.
    if ((e.target as Element).closest('.studio-params-popover')) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    move(e.key === 'ArrowUp' ? -1 : 1);
  };

  const remove = async () => {
    const ok =
      empty ||
      (await confirmDialog({
        message: `Remove block ${number}?`,
        detail: 'You can undo this until you remove something else. A recording stays in History.',
        confirmLabel: 'Remove',
        destructive: true,
      }));
    if (!ok) return;
    const { blocks } = useStudioStore.getState();
    const at = blocks.findIndex((b) => b.id === id);
    flushSync(() => removeBlock(id));
    focusText((blocks[at + 1] ?? blocks[at - 1])?.id);
  };

  return (
    <li
      className="studio-block"
      aria-label={`Block ${number}`}
      aria-current={loaded || undefined}
      data-failed={status === 'error' || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="studio-block-head">
        <input
          type="text"
          className="studio-speaker"
          aria-label={label('Speaker of')}
          placeholder="Speaker"
          list={props.speakerListId}
          maxLength={MAX_NAME_CHARS}
          value={block.speaker}
          onChange={(e) => updateBlock(id, { speaker: e.target.value })}
        />
        {context && <BlockParams block={block} number={number} context={context} />}
        <span className={`studio-status studio-status-${status}`} title={STATUS[status].title}>
          {STATUS[status].label}
        </span>
        <span className="studio-block-actions">
          <button
            type="button"
            className="btn btn-icon"
            aria-label={label('Play')}
            aria-disabled={!item || !canPlay || undefined}
            title={
              !item
                ? 'Not generated yet'
                : !canPlay
                  ? PLAYER_BUSY
                  : status === 'stale'
                    ? 'Play the previous version'
                    : 'Play'
            }
            onClick={() => {
              if (item && canPlay) usePlayerStore.getState().play(item, 'studio');
            }}
          >
            <Icon name="play" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label={label(generate)}
            aria-disabled={!canGenerate || empty || undefined}
            title={generate}
            onClick={() => {
              if (canGenerate && !empty) void regenerate(id);
            }}
          >
            <Icon name="refresh" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label={`${label('Move')} up`}
            aria-disabled={number === 1 || undefined}
            aria-keyshortcuts="Control+Meta+ArrowUp"
            title="Move Up (⌃⌘↑)"
            onClick={() => move(-1)}
          >
            <Icon name="arrow-up" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label={`${label('Move')} down`}
            aria-disabled={last || undefined}
            aria-keyshortcuts="Control+Meta+ArrowDown"
            title="Move Down (⌃⌘↓)"
            onClick={() => move(1)}
          >
            <Icon name="arrow-down" />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-danger"
            aria-label={label('Remove')}
            title="Remove"
            onClick={() => void remove()}
          >
            <Icon name="trash" />
          </button>
        </span>
      </div>
      {/* Above the text, which can be longer than the window. */}
      {status === 'error' && (
        <p className="studio-error" role="alert">
          {error}
        </p>
      )}
      <textarea
        id={textId(id)}
        aria-label={label('Text of')}
        placeholder="What they say"
        // Not for the placeholder, which is English.
        lang={
          context && block.text
            ? langOf(context.catalog, voiceOf(block.speaker, context))
            : undefined
        }
        value={block.text}
        onChange={(e) => {
          // No `maxLength`: it would cut a long paste without a word.
          const { value, selectionStart } = e.target;
          const ids = updateBlock(id, { text: value });
          if (ids.length > 1) followCaret(ids, value, selectionStart);
        }}
      />
      {block.text.length > MAX_BLOCK_CHARS * 0.9 && (
        <p className="text-meta">
          {block.text.length.toLocaleString('en')} of {MAX_BLOCK_CHARS.toLocaleString('en')}{' '}
          characters
        </p>
      )}
    </li>
  );
});

/** The model's settings for this block; nothing for a model without any. */
function BlockParams({
  block,
  number,
  context,
}: {
  block: StudioBlock;
  number: number;
  context: StudioContext;
}) {
  const popoverId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const currentTab = useAppStore((s) => s.currentTab);
  const setParam = useStudioStore((s) => s.setParam);
  const voice = voiceOf(block.speaker, context);
  const { model } = resolveVoice(context.catalog, voice);

  // Its view may be left while it is open.
  useEffect(() => {
    const popover = popoverRef.current;
    if (open) return () => popover?.hidePopover();
  }, [open, currentTab]);

  if (!model?.params.length) return null;
  const values = effectiveParams(model, block.params);
  const changed = Object.values(blockParams(block, voice, context.catalog)).join(', ');

  return (
    <span
      className="studio-params"
      onKeyDown={(e) => {
        // Esc closes the popover; it must not stop a run as well.
        if (open && e.key === 'Escape') e.stopPropagation();
      }}
    >
      <button
        type="button"
        className="btn"
        popoverTarget={popoverId}
        aria-expanded={open}
        aria-label={`Voice settings of block ${number}${changed && `: ${changed}`}`}
        title="Voice settings"
      >
        <Icon name="sliders" />
        {changed}
      </button>
      <div
        ref={popoverRef}
        id={popoverId}
        className="studio-params-popover"
        popover="auto"
        role="dialog"
        aria-label={`Voice settings of block ${number}`}
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        {open &&
          model.params.map((param) => (
            <ParamField
              key={param.id}
              param={param}
              value={values[param.id]!}
              onChange={(value) => setParam(block.id, param.id, value)}
            />
          ))}
      </div>
    </span>
  );
}

// --- Export ------------------------------------------------------------------------

function ExportSheet({
  defaultTitle,
  onClose,
  onExport,
}: {
  defaultTitle: string;
  onClose: () => void;
  onExport: (format: StudioExportFormat, title: string) => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const currentTab = useAppStore((s) => s.currentTab);
  const [title, setTitle] = useState(defaultTitle);
  const [format, setFormat] = useState<StudioExportFormat>('m4a');
  const [gap, setGap] = useState(() => String(useStudioStore.getState().gapMs / 1000));

  // In a hidden view it would be invisible and still block the window.
  useEffect(() => {
    const dialog = dialogRef.current!;
    if (useAppStore.getState().currentTab !== 'studio') return onClose();
    dialog.showModal();
    return () => dialog.close();
  }, [currentTab, onClose]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (gap.trim()) useStudioStore.getState().setGap(Number(gap) * 1000);
    dialogRef.current?.close();
    onExport(format, title.trim() || defaultTitle);
  };

  return (
    <dialog
      ref={dialogRef}
      className="sheet"
      aria-labelledby={`${id}-title`}
      onClose={(e) => {
        // The event comes late: Strict Mode has opened the sheet again by then.
        if (!e.currentTarget.open) onClose();
      }}
    >
      <form noValidate onSubmit={submit}>
        <div className="sheet-header">
          <h2 id={`${id}-title`}>Export Script</h2>
          <p>Joins every block into one audio file.</p>
        </div>
        <div className="sheet-body">
          <label className="field">
            <span className="field-label">Title</span>
            <input
              type="text"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="field studio-export-format">
            <span className="field-label" aria-hidden="true">
              Format
            </span>
            <Segmented label="Format" options={FORMATS} value={format} onChange={setFormat} />
          </div>
          <label className="field studio-export-gap">
            <span className="field-label">Pause between blocks (seconds)</span>
            <input
              type="number"
              min={0}
              max={MAX_GAP_MS / 1000}
              step={0.1}
              value={gap}
              aria-describedby={`${id}-gap-note`}
              onChange={(e) => setGap(e.target.value)}
            />
            <span id={`${id}-gap-note`} className="text-meta">
              Not heard in Play All.
            </span>
          </label>
        </div>
        <div className="sheet-footer">
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Export…
          </button>
        </div>
      </form>
    </dialog>
  );
}
