import { useRef, useState } from 'react';
import {
  DEFAULT_SAMPLE_RATE,
  type ConfirmOptions,
  type HistoryExportFormat,
} from '@shared/types';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import type { HistoryItem as HistoryItemType } from '../lib/types';
import { friendlyError } from '../lib/errors';
import {
  cancelExport,
  confirmDialog,
  exportHistoryItem,
  isIpcError,
  onExportProgress,
  saveHistoryWav,
} from '../lib/ipc';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import {
  firstWords,
  formatAbsoluteTime,
  formatDuration,
  formatRelativeTime,
  formatSpeed,
  truncate,
} from '../lib/format';
import { handleRowKeys } from '../lib/rows';
import { langOf, resolveVoice } from '../lib/voiceCatalog';
import { Icon } from './Icon';
import { ProgressBar } from './ProgressBar';

const SAVE_FORMATS: { id: 'wav' | HistoryExportFormat; label: string; subtitles?: boolean }[] = [
  { id: 'wav', label: 'WAV' },
  { id: 'm4a', label: 'M4A' },
  { id: 'flac', label: 'FLAC' },
  { id: 'srt', label: 'SRT (subtitles)', subtitles: true },
  { id: 'vtt', label: 'VTT (subtitles)', subtitles: true },
];

export interface HistoryItemProps {
  item: HistoryItemType;
  onPlay?: (item: HistoryItemType) => void;
  /** The shared player has this item loaded. */
  loaded?: boolean;
  /** A generation is running and owns the player. */
  playBlocked?: boolean;
  onDeleted?: (id: string) => void;
  /** The row of the list that Tab reaches, with its buttons; see `handleRowKeys`. */
  current?: boolean;
  /** Test-only hook for deterministic "now" in relative time output. */
  now?: Date;
  /** Test seam: override the native sheet. */
  confirmFn?: (options: ConfirmOptions) => boolean | Promise<boolean>;
}

/** The shell says where a file was saved, until the next job begins. */
const setSaved = (savedPath: string | null) => useAppStore.setState({ savedPath });

export function HistoryItem({
  item,
  onPlay,
  loaded,
  playBlocked,
  onDeleted,
  current = true,
  now,
  confirmFn = confirmDialog,
}: HistoryItemProps) {
  const [error, setError] = useState<string | null>(null);
  /** From asking where to save until the export has ended. */
  const exporting = useRef(false);
  /** 0 to 1 once the encoder has reported; before that the save dialog may be open. */
  const [exported, setExported] = useState<number | null>(null);
  const saveRef = useRef<HTMLSelectElement>(null);
  const reuseInGenerate = useAppStore((s) => s.reuseInGenerate);
  const remove = useHistoryStore((s) => s.remove);

  const voiceRef = makeVoiceRef(item.model ?? DEFAULT_MODEL, item.voice);
  const catalog = useCatalogStore((s) => s.catalog);
  const voice = resolveVoice(catalog, voiceRef);
  const tabIndex = current ? 0 : -1;
  const previewText = item.previewText ?? item.text ?? '';
  const start = `“${firstWords(previewText)}”`;
  const playing = usePlayerStore((s) => !!loaded && s.playing);
  const { emotion } = item.params ?? {};
  const audioMs = (item.sampleCount / (item.sampleRate ?? DEFAULT_SAMPLE_RATE)) * 1000;

  const handleSave = async () => {
    setError(null);
    setSaved(null);
    const res = await saveHistoryWav(item.id);
    if (!res.ok) setError("Couldn't save the recording. Check the folder and the free disk space.");
    else if (res.savedPath) setSaved(res.savedPath);
  };

  const handleExport = async (format: HistoryExportFormat) => {
    if (exporting.current) {
      setError(friendlyError('export_busy'));
      return;
    }
    setError(null);
    setSaved(null);
    // Only the exporting row listens, and main runs one export at a time.
    // Subtitles are written at once: nothing to show, nothing to cancel.
    let off: (() => void) | undefined;
    if (format === 'm4a' || format === 'flac') {
      exporting.current = true;
      off = onExportProgress(({ fraction }) => setExported(fraction));
    }
    const res = await exportHistoryItem(item.id, format);
    off?.();
    exporting.current = false;
    setExported(null);
    if (isIpcError(res)) setError(`Couldn't export the recording. ${friendlyError(res.error)}`);
    else {
      setError(null);
      if (res.savedPath) setSaved(res.savedPath);
    }
  };

  const handleCancelExport = async () => {
    // This button is about to go.
    saveRef.current?.focus();
    if (isIpcError(await cancelExport())) setError("Couldn't cancel the export. Try again.");
  };

  const handleDelete = async () => {
    setError(null);
    const { blocks } = useStudioStore.getState();
    const block = blocks.findIndex((b) => b.audio?.itemId === item.id) + 1;
    const ok = await confirmFn({
      message: 'Delete this recording?',
      detail: `${block ? `It is the audio of block ${block} in your Studio script. ` : ''}This can't be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    if (await remove(item.id)) onDeleted?.(item.id);
    else setError("Couldn't delete the recording. Try again.");
  };

  const handlePlay = () => {
    const { controls } = usePlayerStore.getState();
    if (loaded && controls) controls.toggle();
    else if (!playBlocked) onPlay?.(item);
  };
  const playLabel = playing ? 'Pause' : 'Play';

  return (
    <article
      className="history-item"
      data-testid="history-item"
      data-id={item.id}
      aria-current={loaded || undefined}
      aria-label={start}
      data-row
      tabIndex={tabIndex}
      aria-keyshortcuts="ArrowUp ArrowDown Backspace"
      onKeyDown={(e) => handleRowKeys(e, () => void handleDelete())}
    >
      <button
        type="button"
        tabIndex={tabIndex}
        className="btn btn-icon history-item-play"
        onClick={handlePlay}
        aria-disabled={playBlocked || undefined}
        aria-label={`${playLabel} ${start}`}
        title={playBlocked ? 'Stop the current generation first' : playLabel}
        data-testid="history-item-play"
      >
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <p
        className="history-item-preview"
        lang={langOf(catalog, voiceRef)}
        title={item.text ?? previewText}
      >
        “{truncate(previewText, 120)}”
      </p>
      <div className="history-item-meta">
        <span className="history-item-voice-badge">
          {voice.name} · {voice.family}
        </span>
        {' · '}
        {formatSpeed(item.speed)}×{' · '}
        {typeof emotion === 'string' && emotion !== 'neutral' && (
          <>
            {emotion.charAt(0).toUpperCase() + emotion.slice(1)}
            {' · '}
          </>
        )}
        <span
          className="history-item-duration"
          title={`Generated in ${(item.durationMs / 1000).toFixed(1)} s`}
        >
          {formatDuration(audioMs)}
        </span>
        {' · '}
        <span className="history-item-ts" title={formatAbsoluteTime(item.createdAt)}>
          {formatRelativeTime(item.createdAt, now)}
        </span>
        {item.partial && (
          <span
            className="history-item-partial-badge"
            title="This audio was stopped before generation finished"
          >
            Partial
          </span>
        )}
      </div>
      <div className="history-item-actions">
        <button
          type="button"
          tabIndex={tabIndex}
          className="btn"
          onClick={() => {
            if (playBlocked) return;
            const { speed, params } = item;
            reuseInGenerate({ text: item.text ?? previewText, voice: voiceRef, speed, params });
          }}
          aria-label={`Re-use Text ${start}`}
          aria-disabled={playBlocked || undefined}
          title={playBlocked ? 'Stop the current generation first' : undefined}
          data-testid="history-item-reuse"
        >
          Re-use Text
        </button>
        <span className="pull-down">
          <select
            ref={saveRef}
            tabIndex={tabIndex}
            className="btn"
            aria-label={`Save As… ${start}`}
            value=""
            onChange={(e) => {
              const format = e.target.value as (typeof SAVE_FORMATS)[number]['id'];
              void (format === 'wav' ? handleSave() : handleExport(format));
            }}
            data-testid="history-item-save"
          >
            <option value="" hidden>
              Save As…
            </option>
            {SAVE_FORMATS.map(({ id, label, subtitles }) => {
              const untimed = subtitles && !item.segments?.length;
              return (
                <option
                  key={id}
                  value={id}
                  disabled={untimed}
                  title={untimed ? 'No timings for this recording' : undefined}
                >
                  {label}
                </option>
              );
            })}
          </select>
          <Icon name="chevron-down" />
        </span>
        <button
          type="button"
          tabIndex={tabIndex}
          className="btn btn-danger btn-icon"
          onClick={() => void handleDelete()}
          data-testid="history-item-delete"
          aria-label={`Delete ${start}`}
          title="Delete (⌫)"
        >
          <Icon name="trash" />
        </button>
      </div>
      {exported !== null && (
        <div className="history-item-export">
          <span>Exporting…</span>
          <ProgressBar value={exported} label="Export progress" />
          <button type="button" className="btn" onClick={() => void handleCancelExport()}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p className="history-item-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
