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
  scriptTitle,
  speakersOf,
  voiceOf,
  type StudioBlock,
  type StudioContext,
} from '../lib/studio';
import type { HistoryItem, VoiceRef } from '../lib/types';
import { effectiveParams, resolveVoice } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useHistoryStore } from '../store/useHistoryStore';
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
const textId = (blockId: string) => `studio-text-${blockId}`;
const focusText = (blockId: string | undefined) =>
  document.getElementById(blockId ? textId(blockId) : 'studio-paste')?.focus();

type Status = 'unknown' | 'empty' | 'none' | 'stale' | 'ready' | 'generating';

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
};

export function StudioView() {
  const { blocks, cast, speed, defaultVoice, pronunciations } = useStudioStore();
  const { unsaved, running, stopping, currentBlockId } = useStudioStore();
  const loadHistory = useHistoryStore((s) => s.loadHistory);
  const { progress, errors, runError, generateAll, stop } = useStudioStore();
  const catalog = useCatalogStore((s) => s.catalog);
  const live = useCatalogStore((s) => s.live);
  const history = useHistoryStore((s) => s.items);
  const historyLoaded = useHistoryStore((s) => s.loaded);
  const historyError = useHistoryStore((s) => s.error);
  const active = useAppStore((s) => s.currentTab === 'studio');
  const serverRunning = useAppStore((s) => s.status.state === 'running');
  const playerBusy = usePlayerStore((s) => s.generating);
  const loadedId = usePlayerStore((s) => (s.queue[s.queueIndex] ?? s.item)?.id);
  const [exporting, setExporting] = useState(false);
  /** 0 to 1 while an export runs. */
  const [exported, setExported] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const closeExport = useCallback(() => setExporting(false), []);
  const speakerListId = useId();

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
  const lost = known && blocks.some((b, i) => b.audio && states[i]!.status !== 'empty' && !states[i]!.item);

  const notDone = !known
    ? 'Loading the recordings'
    : spoken === 0
      ? 'Write some text first'
      : open > 0
        ? `${blocksText(open)} not generated yet`
        : undefined;
  const noGenerate = !serverRunning
    ? 'Start the server to generate'
    : !known || spoken === 0
      ? notDone
      : open === 0
        ? 'Every block is up to date'
        : undefined;
  const noPlay = playerBusy ? PLAYER_BUSY : notDone;
  const noExport = exported !== null ? friendlyError('export_busy') : notDone;

  const start = () => {
    if (!running && !noGenerate) void generateAll();
  };
  useRunKeys({ active, running, onStart: start, onStop: stop });

  const playQueue = () => usePlayerStore.getState().playQueue(ready);

  const newScript = async () => {
    const ok = await confirmDialog({
      message: 'Start a new script?',
      detail: 'This removes every block of the current one. Its recordings stay in History.',
      confirmLabel: 'New Script',
      destructive: true,
    });
    if (!ok || useStudioStore.getState().running) return;
    flushSync(() => useStudioStore.getState().setScript([]));
    focusText(undefined);
  };

  const runExport = async (format: StudioExportFormat, title: string) => {
    setExportError(null);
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
    <section className="view studio-view">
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
              title={noExport}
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
              title={noPlay}
              onClick={() => {
                if (!noPlay) playQueue();
              }}
            >
              Play All
            </button>
            {/* One element for both, so it keeps keyboard focus. */}
            <button
              type="button"
              className={`btn studio-run${running ? '' : ' btn-primary'}`}
              aria-disabled={(running ? stopping : !!noGenerate) || undefined}
              aria-keyshortcuts={running ? 'Escape Meta+.' : 'Meta+Enter'}
              title={running ? 'Stops after the current block' : noGenerate}
              onClick={running ? stop : start}
            >
              {running ? (
                'Stop'
              ) : (
                <>
                  Generate All <kbd aria-hidden="true">⌘↩</kbd>
                </>
              )}
            </button>
          </>
        )}
      </Toolbar>
      <ServerNotice />

      {runError && (
        <Notice text={runError} onDismiss={() => useStudioStore.setState({ runError: null })} />
      )}
      {exportError && <Notice text={exportError} onDismiss={() => setExportError(null)} />}
      {unsaved && (
        <Notice text="This script is too large to be saved and will be lost when freekoko quits. Shorten it, or copy the text somewhere safe." />
      )}
      {historyError && !historyLoaded && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">Couldn’t load the recordings. {historyError}</span>
          <button type="button" className="btn" onClick={() => void loadHistory()}>
            Try Again
          </button>
        </div>
      )}

      {running && (
        <div className="studio-strip">
          <span>
            {stopping ? 'Stopping after block' : 'Generating'}{' '}
            {Math.min(progress.done + 1, progress.total)} of {progress.total}
          </span>
          <ProgressBar value={progress.done / progress.total} label="Generation progress" />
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
        <EmptyScript onAddBlock={addBlock} />
      ) : (
        <div className="view-body">
          {context && <Cast blocks={blocks} context={context} live={live} />}
          <ol className="studio-blocks" role="list">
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
                canGenerate={known && serverRunning && !running}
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
                title={playerBusy ? PLAYER_BUSY : `${blocksText(open)} not generated yet`}
                onClick={playQueue}
              >
                <Icon name="play" />
                {ready.length === 1 ? 'Play the Ready Block' : `Play the ${ready.length} Ready Blocks`}
              </button>
            )}
            {lost && (
              <p className="text-meta">
                Recordings live in History, which keeps the latest 500. Blocks whose recording is
                gone count as not generated.
              </p>
            )}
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
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

// --- Empty state ---------------------------------------------------------------

function EmptyScript({ onAddBlock }: { onAddBlock: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Names the user says are none. */
  const [notSpeakers, setNotSpeakers] = useState<ReadonlySet<string>>(new Set());
  const speakers = useMemo(() => detectSpeakers(text), [text]);

  const toggleSpeaker = (name: string, isSpeaker: boolean) => {
    const next = new Set(notSpeakers);
    if (isSpeaker) next.delete(name);
    else next.add(name);
    setNotSpeakers(next);
    setError(null);
  };

  const create = () => {
    const blocks = parseScript(text, notSpeakers);
    if (blocks.length === 0) return;
    if (blocks.length > MAX_BLOCKS) {
      setError(
        `This script has ${blocks.length} blocks, and Studio takes up to ${MAX_BLOCKS}. Paste it in parts.`
      );
      return;
    }
    flushSync(() => useStudioStore.getState().setScript(blocks));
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
        />
        {speakers.length > 0 && (
          <fieldset className="studio-speakers">
            <legend>Speakers found. Untick any that isn’t one.</legend>
            {speakers.map(({ name, lines }) => (
              <Checkbox
                key={name}
                label={`${name} (${lines} ${lines === 1 ? 'line' : 'lines'})`}
                checked={!notSpeakers.has(name)}
                onChange={(e) => toggleSpeaker(name, e.target.checked)}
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
          <button type="button" className="btn" onClick={onAddBlock}>
            Start with an Empty Block
          </button>
          <button
            type="button"
            className="btn btn-primary"
            aria-disabled={!text.trim() || undefined}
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

function Cast({
  blocks,
  context,
  live,
}: {
  blocks: StudioBlock[];
  context: StudioContext;
  live: boolean;
}) {
  const { setVoice, setDefaultVoice, setSpeed } = useStudioStore.getState();
  const scriptVoice = useStudioStore((s) => s.defaultVoice);
  const speakers = speakersOf(blocks);

  /** The voice if the running server doesn't have it. */
  const missing = (voice: VoiceRef | null) =>
    resolveScriptVoice(context.catalog, live, voice).missing;

  return (
    <details className="studio-cast" open>
      <summary>
        Cast <span className="text-meta">{speakers.length}</span>
      </summary>
      <div className="studio-script-settings">
        <SpeedSlider value={context.speed} onChange={setSpeed} />
        <div className="studio-default-voice" role="group" aria-label="Default voice">
          <span className="field-label" aria-hidden="true">
            Default voice
          </span>
          <VoicePicker
            value={context.defaultVoice}
            missing={missing(scriptVoice)}
            onChange={setDefaultVoice}
          />
        </div>
      </div>
      {speakers.length === 0 && <p className="text-meta">Name a speaker to choose a voice.</p>}
      <ul role="list">
        {speakers.map((name) => {
          const chosen = context.cast.some((c) => c.name === name);
          const voice = voiceOf(name, context);
          return (
            <li key={name} role="group" aria-label={name}>
              <span className="studio-cast-name" title={name}>
                {name}
              </span>
              <VoicePicker
                value={voice}
                missing={missing(voice)}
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
            </li>
          );
        })}
      </ul>
    </details>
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
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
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
        detail: "Its text can't be brought back. A recording stays in History.",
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
        {status !== 'error' && (
          <span
            className={`studio-status studio-status-${status}`}
            title={STATUS[status].title}
          >
            {STATUS[status].label}
          </span>
        )}
        <span className="studio-block-actions">
          <button
            type="button"
            className="btn btn-icon"
            aria-label={label('Play')}
            aria-disabled={!item || !canPlay || undefined}
            title={!item ? 'Not generated yet' : canPlay ? 'Play' : PLAYER_BUSY}
            onClick={() => {
              if (item && canPlay) usePlayerStore.getState().play(item);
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
            aria-keyshortcuts="Alt+ArrowUp"
            title="Move up (⌥↑)"
            onClick={() => move(-1)}
          >
            <Icon name="arrow-up" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label={`${label('Move')} down`}
            aria-disabled={last || undefined}
            aria-keyshortcuts="Alt+ArrowDown"
            title="Move down (⌥↓)"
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
      <textarea
        id={textId(id)}
        aria-label={label('Text of')}
        placeholder="What they say"
        maxLength={MAX_BLOCK_CHARS}
        value={block.text}
        onChange={(e) => updateBlock(id, { text: e.target.value })}
      />
      {block.text.length > MAX_BLOCK_CHARS * 0.9 && (
        <p className="text-meta">
          {block.text.length.toLocaleString('en')} of {MAX_BLOCK_CHARS.toLocaleString('en')}{' '}
          characters
        </p>
      )}
      {status === 'error' && (
        <p className="studio-error" role="alert">
          {error}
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
  const [gap, setGap] = useState(() => String(useStudioStore.getState().gapMs));

  // In a hidden view it would be invisible and still block the window.
  useEffect(() => {
    const dialog = dialogRef.current!;
    if (useAppStore.getState().currentTab !== 'studio') return onClose();
    dialog.showModal();
    return () => dialog.close();
  }, [currentTab, onClose]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (gap.trim()) useStudioStore.getState().setGap(Number(gap));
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
            <span className="field-label">Pause between blocks (ms)</span>
            <input
              type="number"
              min={0}
              max={MAX_GAP_MS}
              step={50}
              value={gap}
              onChange={(e) => setGap(e.target.value)}
            />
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
