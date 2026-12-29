import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';

import { Icon, type IconName } from '../components/Icon';
import { ParamFields } from '../components/ParamField';
import { ProgressBar } from '../components/ProgressBar';
import { ServerNotice } from '../components/ServerNotice';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { VoicePicker } from '../components/VoicePicker';
import { useSharedSpeed } from '../hooks/useDefaultsChanged';
import { useRunKeys } from '../hooks/useRunKeys';
import { useDefaultVoice, useVoiceParams } from '../hooks/useVoices';
import {
  addFiles,
  baseName,
  fileStatusText,
  isTextFile,
  jobOutcome,
  jobProgress,
  jobProgressText,
  moveFile,
  partProgress,
} from '../lib/audiobook';
import { friendlyError } from '../lib/errors';
import {
  cancelAudiobook,
  chooseAudiobookFiles,
  chooseDirectory,
  getAllSettings,
  isIpcError,
  openPath,
  pathForFile,
  startAudiobook,
} from '../lib/ipc';
import type {
  AppSettings,
  AudiobookFileState,
  AudiobookFileStatus,
  AudiobookJob,
  AudiobookState,
  IpcError,
  VoiceRef,
} from '../lib/types';
import { makeVoiceRef, parseVoiceRef } from '@shared/voiceRef';
import { useAppStore } from '../store/useAppStore';
import { useVoiceStore } from '../store/useVoiceStore';

const STATUS_ICON: Record<AudiobookFileStatus, IconName> = {
  waiting: 'clock',
  converting: 'waveform',
  done: 'check',
  skipped: 'skip',
  failed: 'warning',
};

interface FileList {
  files: string[];
  outDir: string;
}

const EMPTY_LIST: FileList = { files: [], outDir: '' };

const listOf = (job: AudiobookState | null): FileList | null =>
  job && { files: job.files.map((f) => f.path), outDir: job.outDir };

export function AudiobookView() {
  const serverRunning = useAppStore((s) => s.status.state === 'running');
  const active = useAppStore((s) => s.currentTab === 'audiobook');
  const job = useAppStore((s) => s.audiobook);

  /** `VoiceRef`; split into model + voice id when the job starts. */
  const { ref: voice, missing, select } = useDefaultVoice();
  const { params } = useVoiceParams(voice);
  const [speed, setSpeed] = useState(1.0);

  /** The list as edited here. Until then, and while a job runs, it is the job's. */
  const [draft, setDraft] = useState<FileList | null>(null);
  /** Convert was pressed; the job may not have reported yet. */
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const listRef = useRef<HTMLOListElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  const running = pending || !!job?.running;
  const jobList = listOf(job);
  const { files, outDir } = (job?.running ? jobList : (draft ?? jobList)) ?? EMPTY_LIST;

  // Outputs are numbered, so a file's status holds only at its place in the job.
  const states = files.map((path, i): AudiobookFileState => {
    const known = job?.outDir === outDir ? job.files[i] : undefined;
    return known?.path === path ? known : { path, status: 'waiting' };
  });
  const outcome =
    job && !running && job.files.length === files.length && states.every((s, i) => s === job.files[i])
      ? jobOutcome(job)
      : null;

  // A running job shows its own voice, which may not be the current default.
  const shownVoice = job?.running ? makeVoiceRef(job.model, job.voice) : voice;
  const { model: shownModel } = useVoiceParams(shownVoice);

  useEffect(() => {
    let alive = true;
    getAllSettings()
      .then((s) => {
        if (alive) setSpeed(s.defaultSpeed);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const reportUnsaved = useCallback((saved: AppSettings | IpcError, what: string) => {
    if (isIpcError(saved)) {
      setError(`Couldn't save this ${what} as the default. ${friendlyError(saved.error)}`);
    }
  }, []);

  const changeSpeed = useSharedSpeed(
    setSpeed,
    useCallback((saved) => reportUnsaved(saved, 'speed'), [reportUnsaved])
  );

  async function pickVoice(ref: VoiceRef) {
    reportUnsaved(await select(ref), 'voice');
  }

  const setFiles = (next: string[]) => setDraft({ files: next, outDir });

  /** Changes the list as it is now, not as it was when a chooser opened. */
  const editList = (change: (list: FileList) => FileList) =>
    setDraft((now) => change(now ?? listOf(useAppStore.getState().audiobook) ?? EMPTY_LIST));

  async function handleChooseFiles() {
    if (running) return;
    const res = await chooseAudiobookFiles();
    if (isIpcError(res)) {
      setError(`Couldn't add the files. ${friendlyError(res.error)}`);
    } else if (res.length) {
      setError(null);
      flushSync(() => editList((l) => ({ ...l, files: addFiles(l.files, res) })));
      // The empty state takes its button with it.
      if (!chooseRef.current?.contains(document.activeElement)) chooseRef.current?.focus();
    }
  }

  function handleDrop(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDragging(false);
    if (running) return;
    const dropped = [...e.dataTransfer.files];
    const texts = dropped.filter((f) => isTextFile(f.name));
    setError(texts.length < dropped.length ? 'Only text files can be added.' : null);
    const paths = texts.map(pathForFile).filter(Boolean);
    if (paths.length) setFiles(addFiles(files, paths));
  }

  function move(index: number, by: -1 | 1) {
    const next = moveFile(files, index, by);
    if (running || next === files) return;
    const focused = document.activeElement as HTMLElement | null;
    flushSync(() => setFiles(next));
    // Moving a row in the DOM drops its focus, and at either end the pressed
    // button is now disabled.
    focused?.focus();
    if (document.activeElement !== focused) focused?.closest('li')?.focus();
  }

  function remove(index: number) {
    const next = files.filter((_, i) => i !== index);
    flushSync(() => setFiles(next));
    const row = listRef.current?.children[Math.min(index, next.length - 1)] as
      | HTMLElement
      | undefined;
    (row ?? chooseRef.current)?.focus();
  }

  function handleRowKey(e: ReactKeyboardEvent, index: number) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(index, e.key === 'ArrowUp' ? -1 : 1);
  }

  async function handleChooseFolder() {
    const res = await chooseDirectory(outDir || undefined);
    if (isIpcError(res)) {
      setError(`Couldn't choose a folder. ${friendlyError(res.error)}`);
    } else if (res.ok) {
      editList((l) => ({ ...l, outDir: res.path }));
    }
  }

  async function handleShow() {
    if (isIpcError(await openPath(outDir))) setError("Couldn't open the output folder.");
  }

  async function run(request: AudiobookJob & { model: string }) {
    if (!serverRunning || running) return;
    setError(null);
    setDraft({ files: request.files, outDir: request.outDir });
    setPending(true);
    const res = await startAudiobook(request);
    setPending(false);
    // When the server or the model isn't there, the job's own last event says so.
    if (isIpcError(res) && !['sidecar_unreachable', 'model_not_loaded'].includes(res.error)) {
      setError(`Couldn't convert the files. ${friendlyError(res.error, request.model)}`);
    }
  }

  const missingFolder = files.length > 0 && !outDir;
  const canStart = serverRunning && files.length > 0 && !!outDir && !!voice && !running;

  function handleStart() {
    if (!canStart) return;
    useVoiceStore.getState().markUsed(voice);
    void run({ files, outDir, ...parseVoiceRef(voice), speed, params });
  }

  function handleRetry() {
    if (!job) return;
    // This button is about to go.
    actionRef.current?.focus();
    // The same job, whatever voice is picked by now. Finished files are skipped.
    void run({
      files,
      outDir,
      model: job.model,
      voice: job.voice,
      speed: job.speed,
      params: job.params,
    });
  }

  function handleStop() {
    cancelAudiobook().catch(() => setError("Couldn't stop the conversion. Try again."));
  }

  useRunKeys({ active, running, onStart: handleStart, onStop: handleStop });

  const chooseFiles = useRef(handleChooseFiles);
  useEffect(() => {
    chooseFiles.current = handleChooseFiles;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'o' || !e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!e.repeat) void chooseFiles.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  let disabledReason: string | undefined;
  if (!running) {
    if (!serverRunning) disabledReason = 'Start the server to convert';
    else if (!files.length) disabledReason = 'Add text files to convert';
    else if (missingFolder) disabledReason = 'Choose an output folder to continue.';
  }

  return (
    <section
      className="view audiobook-view"
      data-dragging={dragging && !running ? '' : undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = running ? 'none' : 'copy';
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <Toolbar title="Audiobook" />
      <ServerNotice />

      {error && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">{error}</span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setError(null);
              // The notice takes the focused button with it.
              actionRef.current?.focus();
            }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      {files.length === 0 ? (
        <div className="audiobook-body">
          <div className="empty-state drop-zone">
            <h3>Drop text files here</h3>
            <p>
              Each file becomes one audio file, in list order. Files already converted are skipped.
            </p>
            <button
              ref={chooseRef}
              type="button"
              className="btn"
              aria-keyshortcuts="Meta+O"
              onClick={handleChooseFiles}
            >
              Choose Text Files… <kbd aria-hidden="true">⌘O</kbd>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="audiobook-body">
            <div className="file-row file-head" aria-hidden="true">
              <span>#</span>
              <span>File</span>
              <span>Status</span>
            </div>
            <ol ref={listRef} className="file-list" role="list" aria-label="Files">
              {states.map((file, i) => {
                const name = baseName(file.path);
                const converting = file.status === 'converting' && job;
                return (
                  <li
                    key={file.path}
                    className="file-row"
                    tabIndex={0}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    onKeyDown={(e) => handleRowKey(e, i)}
                  >
                    <span className="file-number">{i + 1}</span>
                    <span className="file-name" title={file.path}>
                      {name}
                    </span>
                    <span className={`file-status file-status-${file.status}`}>
                      <Icon name={STATUS_ICON[file.status]} />
                      <span>{fileStatusText(file, job)}</span>
                      {converting && <ProgressBar value={partProgress(converting)} />}
                    </span>
                    <span className="file-actions">
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Move Up ${name}`}
                        title="Move Up"
                        disabled={running || i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <Icon name="arrow-up" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Move Down ${name}`}
                        title="Move Down"
                        disabled={running || i === files.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <Icon name="arrow-down" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Remove ${name}`}
                        title="Remove"
                        disabled={running}
                        onClick={() => remove(i)}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="audiobook-sources">
            <button
              ref={chooseRef}
              type="button"
              className="btn"
              aria-keyshortcuts="Meta+O"
              disabled={running}
              onClick={handleChooseFiles}
            >
              Add Files…
            </button>
            <span className="audiobook-output" title={outDir || undefined}>
              {outDir ? `Output: ${outDir}` : 'No output folder'}
            </span>
            <button type="button" className="btn" disabled={running} onClick={handleChooseFolder}>
              Choose…
            </button>
          </div>
        </>
      )}

      {job?.running && (
        <div className="audiobook-job">
          <span>{jobProgressText(job)}</span>
          <ProgressBar value={jobProgress(job)} label="Overall progress" />
        </div>
      )}
      {outcome && (
        <div className="audiobook-job">
          <span className="audiobook-outcome">{outcome.text}</span>
          {outcome.action === 'show' && (
            <button type="button" className="btn" onClick={handleShow}>
              Show in Finder
            </button>
          )}
          {outcome.action === 'retry' && (
            <button
              type="button"
              className="btn"
              aria-disabled={!serverRunning}
              title={serverRunning ? undefined : 'Start the server to convert'}
              onClick={handleRetry}
            >
              Retry Failed
            </button>
          )}
        </div>
      )}

      <div className="composer">
        <VoicePicker
          value={shownVoice}
          missing={missing}
          onChange={pickVoice}
          disabled={running}
        />
        <SpeedSlider
          value={job?.running ? job.speed : speed}
          onChange={changeSpeed}
          disabled={running}
        />
        <ParamFields
          model={shownModel}
          params={job?.running ? { ...params, ...job.params } : params}
          disabled={running}
        />

        <div className="composer-end">
          {missingFolder && !running && (
            <span className="text-meta">Choose an output folder to continue.</span>
          )}
          {/* One element for both, so it keeps keyboard focus. */}
          <button
            ref={actionRef}
            type="button"
            className={`btn composer-action${running ? '' : ' btn-primary'}`}
            aria-disabled={!running && !canStart}
            aria-keyshortcuts={running ? 'Escape Meta+.' : 'Meta+Enter'}
            title={disabledReason}
            onClick={running ? handleStop : handleStart}
          >
            {running ? (
              'Stop'
            ) : (
              <>
                Convert <kbd aria-hidden="true">⌘↩</kbd>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
