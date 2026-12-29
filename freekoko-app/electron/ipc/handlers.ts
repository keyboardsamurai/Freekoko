import path from 'node:path';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import log from 'electron-log';

import type {
  AppSettings,
  AudiobookJob,
  AudiobookProgressEvent,
  AudiobookFileState,
  AudiobookFileStatus,
  AudiobookResult,
  AudiobookState,
  ConfirmOptions,
  HistoryClearResult,
  HistoryDeleteResult,
  HistoryGetResult,
  HistoryItem,
  HistoryReadWavResult,
  HistorySaveWavResult,
  IpcError,
  ModelInfo,
  OkResult,
  SettingsChooseDirectoryResult,
  SettingsOpenPathResult,
  TtsAbortResult,
  TtsChunkEvent,
  TtsDoneEvent,
  TtsErrorEvent,
  TtsGenerateResult,
  TtsPreviewRequest,
  TtsPreviewResult,
  TtsProgressEvent,
  TtsRequest,
  VoiceInfo,
} from '../types';
import { DEFAULT_SAMPLE_RATE, IPC } from '../types';
import { DEFAULT_MODEL, parseVoiceRef } from '../../shared/voiceRef';
import type { SidecarSupervisor } from '../sidecar/SidecarSupervisor';
import { settingsPatchError, type SettingsStore } from '../store/SettingsStore';
import type { LogCapture } from '../sidecar/LogCapture';
import {
  SidecarHttpError,
  fetchHealth,
  fetchModels,
  fetchTTS,
  fetchTTSStream,
  fetchVoices,
} from '../sidecar/SidecarClient';
import { HistoryStore } from '../history/HistoryStore';
import { encodeWav } from '../history/wavEncode';
import { assembleFloat32WithSilence } from '../audio/assembleFloat32WithSilence';

export interface HandlerDeps {
  supervisor: SidecarSupervisor;
  settings: SettingsStore;
  logCapture: LogCapture;
  showMainWindow: () => void;
  /** Optional override — tests inject an in-memory HistoryStore. */
  historyStore?: HistoryStore;
}

/** Broadcast a channel payload to every live renderer window. */
function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    const wc = w.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.send(channel, payload);
      } catch {
        /* ignore — renderer going away */
      }
    }
  }
}

/**
 * Model, voice, speed and params shared by every synthesis request. Without an
 * explicit voice, model and voice both come from the `defaultVoice` setting.
 */
function synthesisOptions(
  arg: Partial<TtsRequest> | undefined,
  settings: SettingsStore
): Pick<TtsRequest, 'model' | 'voice' | 'speed' | 'params'> {
  return {
    ...(arg?.voice == null
      ? parseVoiceRef(settings.get('defaultVoice'))
      : { model: String(arg.model ?? DEFAULT_MODEL), voice: String(arg.voice) }),
    speed: Number(arg?.speed ?? settings.get('defaultSpeed')),
    params: arg?.params,
  };
}

function wrapError(err: unknown, fallback: string): IpcError {
  if (err instanceof SidecarHttpError) {
    return { error: err.code, message: err.message };
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return { error: 'timeout', message: err.message };
    }
    // Node fetch raises a TypeError with cause.code === 'ECONNREFUSED'
    // when the sidecar isn't listening yet.
    const cause = (err as { cause?: { code?: string } }).cause;
    if (cause?.code === 'ECONNREFUSED') {
      return { error: 'sidecar_unreachable', message: err.message };
    }
    return { error: fallback, message: err.message };
  }
  return { error: fallback, message: String(err) };
}

/** Node fetch reports a refused or dropped connection as `cause.code`. */
function connectionErrorCode(err: unknown): string | undefined {
  return (err as { cause?: { code?: string } } | undefined)?.cause?.code;
}

/**
 * Whether a failed synthesis means the server is gone. The sidecar also drops
 * the connection when one text fails mid-stream, so a drop alone proves
 * nothing: only a server that can't be connected to any more is unavailable.
 */
async function isServerUnavailable(port: number, err: unknown): Promise<boolean> {
  const code = connectionErrorCode(err);
  if (!code) return false;
  if (code === 'ECONNREFUSED') return true;
  return fetchHealth(port).then(
    () => false,
    (probeErr) => connectionErrorCode(probeErr) !== undefined
  );
}

const PREVIEW_TEXT = {
  en: 'Hello, this is my voice. I can read anything you type.',
  de: 'Hallo, das ist meine Stimme. Ich lese vor, was du schreibst.',
};

const PROGRESS_STATUS: Record<
  AudiobookFileStatus,
  AudiobookProgressEvent['status']
> = {
  waiting: 'waiting',
  converting: 'running',
  done: 'done',
  skipped: 'skipped',
  failed: 'error',
};

function audiobookOutName(index: number, src: string): string {
  const base = path.basename(src).replace(/\.(txt|md)$/i, '');
  return `${String(index + 1).padStart(3, '0')}_${base}.wav`;
}

/** Events are only ever built from the state, so the two cannot disagree. */
function audiobookProgress(state: AudiobookState): AudiobookProgressEvent {
  const { fileIndex, total, chunkIndex, chunkTotal } = state;
  const file = state.files[fileIndex];
  return {
    fileIndex,
    total,
    status: PROGRESS_STATUS[file.status],
    file: audiobookOutName(fileIndex, file.path),
    chunkIndex,
    chunkTotal,
    message: file.message,
    state,
  };
}

/**
 * Drain a batch of text files sequentially into numbered WAVs in `outDir`.
 * Extracted from the IPC handler so it's unit-testable without ipcMain.
 *
 * Resume: a chapter whose output WAV already exists is skipped, so re-running
 * the same job after a crash/cancel picks up where it left off.
 * A server that goes away, or whose model isn't loaded, ends the job; the
 * unfinished files stay `waiting`.
 * Atomic write: each WAV is written to `<name>.wav.tmp` then renamed, so a
 * crash mid-write never leaves a truncated file the resume check trusts.
 *
 * ponytail: one job at a time, sequential — the sidecar is actor-serial (one
 * GPU), so concurrency would just contend on the same Metal pool.
 */
export async function runAudiobookJob(args: {
  port: number;
  job: AudiobookJob;
  signal: AbortSignal;
  onProgress: (e: AudiobookProgressEvent) => void;
}): Promise<{
  written: number;
  skipped: number;
  cancelled: boolean;
  /** Set when the job stopped because no further file could succeed. */
  error?: IpcError;
}> {
  const { port, job, signal, onProgress } = args;
  const { files, outDir, ...synthesis } = job;
  let written = 0;
  let skipped = 0;
  let error: IpcError | undefined;

  const state: AudiobookState = {
    ...synthesis,
    model: job.model ?? DEFAULT_MODEL,
    running: true,
    files: files.map((p) => ({ path: p, status: 'waiting' })),
    outDir,
    fileIndex: 0,
    total: files.length,
  };
  const update = (
    status: AudiobookFileStatus,
    detail?: Pick<AudiobookFileState, 'message' | 'durationSeconds'>
  ): void => {
    Object.assign(state.files[state.fileIndex], { status }, detail);
    if (status !== 'converting') {
      delete state.chunkIndex;
      delete state.chunkTotal;
    }
    onProgress(audiobookProgress(state));
  };

  for (let i = 0; i < files.length; i++) {
    if (signal.aborted) break;
    state.fileIndex = i;
    const src = files[i];
    const outPath = path.join(outDir, audiobookOutName(i, src));

    if (existsSync(outPath)) {
      skipped++;
      update('skipped');
      continue;
    }
    update('converting');

    let text: string;
    try {
      text = await readFile(src, 'utf8');
    } catch (err) {
      update('failed', {
        message: `read failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    if (!text.trim()) {
      update('failed', { message: 'File is empty.' });
      continue;
    }

    try {
      const result = await fetchTTSStream(
        port,
        { text, ...synthesis },
        (frame) => {
          state.chunkIndex = frame.chunkIndex;
          state.chunkTotal = frame.totalChunks;
          update('converting');
        },
        signal
      );
      if (signal.aborted) break;

      const chunks = result.chunks.filter(
        (c): c is Uint8Array => c instanceof Uint8Array
      );
      const sampleRate = result.sampleRate || DEFAULT_SAMPLE_RATE;
      const float32 = assembleFloat32WithSilence(chunks, sampleRate);
      const wav = encodeWav(float32, sampleRate);
      const tmp = `${outPath}.tmp`;
      await writeFile(tmp, wav);
      await rename(tmp, outPath);
      written++;
      update('done', { durationSeconds: float32.length / sampleRate });
    } catch (err) {
      if (signal.aborted) break;
      log.error('audiobook chapter failed', src, err);
      if (await isServerUnavailable(port, err)) {
        if (signal.aborted) break;
        error = {
          error: 'sidecar_unreachable',
          message:
            'Stopped because the server became unavailable. Start the job again to resume.',
        };
        break;
      }
      const wrapped = wrapError(err, 'chapter_failed');
      if (wrapped.error === 'model_not_loaded') {
        error = {
          error: 'model_not_loaded',
          message:
            "Stopped because this voice isn't available yet. If this doesn't change, check the Logs.",
        };
        break;
      }
      update('failed', { message: wrapped.message ?? wrapped.error });
    }
  }

  state.running = false;
  const last = state.files[state.fileIndex];
  update(
    last.status === 'converting' ? 'waiting' : last.status,
    error && { message: error.message }
  );

  return { written, skipped, cancelled: signal.aborted, error };
}

export function registerIpcHandlers(deps: HandlerDeps): void {
  const { supervisor, settings, logCapture, showMainWindow } = deps;

  // HistoryStore is long-lived, created here so main.ts is untouched.
  const historyBaseDir = path.join(app.getPath('userData'), 'history');
  const history = deps.historyStore ?? new HistoryStore(historyBaseDir);
  // Fire-and-forget init; add() awaits init() internally too.
  void history.init().catch((err) => {
    log.error('HistoryStore init failed:', err);
  });

  // --- Supervisor ------------------------------------------------------
  ipcMain.handle(IPC.SUPERVISOR_START, async () => {
    return supervisor.start();
  });
  ipcMain.handle(IPC.SUPERVISOR_STOP, async () => {
    return supervisor.stop({ graceful: true });
  });
  ipcMain.handle(IPC.SUPERVISOR_RESTART, async () => {
    return supervisor.restart();
  });
  ipcMain.handle(IPC.SUPERVISOR_STATUS, async () => {
    return supervisor.status();
  });

  // --- TTS -------------------------------------------------------------
  ipcMain.handle(IPC.TTS_GENERATE, async (_evt, arg: TtsRequest) => {
    const status = supervisor.status();
    if (status.state !== 'running') {
      return {
        error: 'server_not_running',
        message: `Server is ${status.state}; start it before generating.`,
      } satisfies IpcError;
    }

    const req: TtsRequest = {
      text: String(arg?.text ?? ''),
      ...synthesisOptions(arg, settings),
    };
    if (!req.text.trim()) {
      return { error: 'text_empty', message: 'Text is empty.' } satisfies IpcError;
    }
    if (req.text.length > 8000) {
      return {
        error: 'text_too_long',
        message: 'Text exceeds 8000 characters.',
      } satisfies IpcError;
    }

    // Emit start progress.
    const startEvt: TtsProgressEvent = {
      phase: 'start',
      textLength: req.text.length,
    };
    broadcast(IPC.ON_TTS_PROGRESS, startEvt);

    try {
      const result = await fetchTTS(status.port, req);

      const item: HistoryItem = await history.add({
        text: req.text,
        voice: result.voice || req.voice,
        speed: req.speed,
        wavBuffer: result.wavBuffer,
        sampleCount: result.sampleCount,
        durationMs: result.durationMs,
        model: req.model,
        sampleRate: result.sampleRate,
        params: req.params,
      });

      // Emit done progress.
      const doneEvt: TtsProgressEvent = { phase: 'done', itemId: item.id };
      broadcast(IPC.ON_TTS_PROGRESS, doneEvt);

      const wavPath = path.join(history.dir, item.wavFilename);
      const payload: TtsGenerateResult = { ok: true, item, wavPath };
      return payload;
    } catch (err) {
      log.error('tts:generate failed', err);
      broadcast(IPC.ON_TTS_PROGRESS, { phase: 'done' } satisfies TtsProgressEvent);
      return wrapError(err, 'tts_failed');
    }
  });

  // --- Streaming TTS (`/tts/stream`) ---------------------------------
  // One AbortController per in-flight requestId. Cleared on completion,
  // abort, or error. Map is process-wide because aborts may arrive on a
  // different IPC frame than the originator.
  const streamAborts = new Map<string, AbortController>();

  ipcMain.handle(IPC.TTS_GENERATE_STREAM, async (evt, arg: TtsRequest) => {
    const status = supervisor.status();
    if (status.state !== 'running') {
      return {
        error: 'server_not_running',
        message: `Server is ${status.state}; start it before generating.`,
      } satisfies IpcError;
    }

    const req: TtsRequest = {
      text: String(arg?.text ?? ''),
      ...synthesisOptions(arg, settings),
    };
    if (!req.text.trim()) {
      return { error: 'text_empty', message: 'Text is empty.' } satisfies IpcError;
    }
    // Note: no `text_too_long` cap here — streaming removes the 8k limit.

    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    streamAborts.set(requestId, controller);
    const sender = evt.sender;
    const startedAt = Date.now();
    const port = status.port;

    // Kick off the stream on a background promise. Return immediately
    // so the renderer can wire up its event listeners and start the
    // AudioContext while data is in-flight.
    void (async () => {
      const receivedChunks: Uint8Array[] = [];
      let sampleRate = 0;
      let _totalChunks = 0;
      let firstError: { code: string; message: string } | null = null;

      const safeSend = (channel: string, payload: unknown) => {
        if (!sender || sender.isDestroyed()) return;
        try {
          sender.send(channel, payload);
        } catch {
          /* renderer went away mid-stream */
        }
      };

      try {
        const result = await fetchTTSStream(
          port,
          req,
          (frame) => {
            sampleRate = frame.sampleRate;
            _totalChunks = frame.totalChunks;
            receivedChunks[frame.chunkIndex] = frame.pcm;
            const evtPayload: TtsChunkEvent = {
              requestId,
              chunkIndex: frame.chunkIndex,
              totalChunks: frame.totalChunks,
              sampleRate: frame.sampleRate,
              pcm: frame.pcm,
            };
            safeSend(IPC.ON_TTS_CHUNK, evtPayload);
          },
          controller.signal
        );
        sampleRate = result.sampleRate || sampleRate;
        _totalChunks = result.totalChunks || _totalChunks;
      } catch (err) {
        if (err instanceof SidecarHttpError) {
          firstError = { code: err.code, message: err.message };
        } else if (err instanceof Error) {
          if (err.name === 'AbortError') {
            firstError = { code: 'aborted', message: 'Generation aborted.' };
          } else {
            const cause = (err as { cause?: { code?: string } }).cause;
            if (cause?.code === 'ECONNREFUSED') {
              firstError = {
                code: 'sidecar_unreachable',
                message: err.message,
              };
            } else {
              firstError = { code: 'tts_failed', message: err.message };
            }
          }
        } else {
          firstError = { code: 'tts_failed', message: String(err) };
        }
      } finally {
        streamAborts.delete(requestId);
      }

      // Compact the sparse `receivedChunks` array (in case any indices
      // are missing — they shouldn't be, but defend against it).
      const orderedChunks = receivedChunks.filter(
        (c): c is Uint8Array => c instanceof Uint8Array
      );

      const aborted = controller.signal.aborted;
      const hasAnyChunks = orderedChunks.length > 0;

      // Terminal-state priority:
      //   1. User abort (controller.signal.aborted): if any chunks arrived
      //      persist a partial WAV + fire tts:done{partial:true}; otherwise
      //      fire a silent tts:error{code:'aborted'}. User abort wins over
      //      any accompanying AbortError the fetch surfaces in `firstError`.
      //   2. Real (non-abort) failure: never persist. Fire tts:error with
      //      the original error code, even if some chunks had arrived —
      //      conflating sidecar crashes with intentional aborts hides bugs.
      //   3. Clean completion: persist full WAV + fire tts:done{partial:false}.
      if (aborted) {
        if (!hasAnyChunks) {
          safeSend(IPC.ON_TTS_ERROR, {
            requestId,
            code: 'aborted',
            message: 'Generation aborted before any audio.',
          } satisfies TtsErrorEvent);
          return;
        }
        // else fall through to persist the partial
      } else if (firstError) {
        safeSend(IPC.ON_TTS_ERROR, {
          requestId,
          code: firstError.code,
          message: firstError.message,
        } satisfies TtsErrorEvent);
        return;
      }

      // Clean completion OR user abort after ≥1 chunk.
      try {
        const wavRate = sampleRate || DEFAULT_SAMPLE_RATE;
        const float32 = assembleFloat32WithSilence(orderedChunks, wavRate);
        const wavBuffer = encodeWav(float32, wavRate);
        const item: HistoryItem = await history.add({
          text: req.text,
          voice: req.voice,
          speed: req.speed,
          wavBuffer,
          sampleCount: float32.length,
          durationMs: Date.now() - startedAt,
          partial: aborted,
          model: req.model,
          sampleRate: wavRate,
          params: req.params,
        });
        const wavPath = path.join(history.dir, item.wavFilename);
        const doneEvt: TtsDoneEvent = {
          requestId,
          item,
          wavPath,
          partial: aborted,
        };
        safeSend(IPC.ON_TTS_DONE, doneEvt);
      } catch (err) {
        log.error('tts:generate-stream finalize failed', err);
        const errEvt: TtsErrorEvent = {
          requestId,
          code: 'finalize_failed',
          message: err instanceof Error ? err.message : String(err),
        };
        safeSend(IPC.ON_TTS_ERROR, errEvt);
      }
    })();

    return { requestId };
  });

  ipcMain.handle(
    IPC.TTS_ABORT,
    async (_evt, arg: { requestId: string }): Promise<TtsAbortResult | IpcError> => {
      const id = String(arg?.requestId ?? '');
      if (!id) return { error: 'invalid_request_id' } satisfies IpcError;
      const ctrl = streamAborts.get(id);
      if (ctrl) {
        try {
          ctrl.abort();
        } catch {
          /* already aborted */
        }
        streamAborts.delete(id);
        return { ok: true };
      }
      return { ok: true, alreadyDone: true };
    }
  );

  // --- Audiobook (batch text-files → numbered WAVs) ------------------
  // Single job at a time; the sidecar is actor-serial so there's nothing
  // to gain from running jobs concurrently.
  let audiobookAbort: AbortController | null = null;
  let audiobookState: AudiobookState | null = null;

  ipcMain.handle(
    IPC.AUDIOBOOK_CHOOSE_FILES,
    async (): Promise<string[] | IpcError> => {
      try {
        const res = await dialog.showOpenDialog({
          title: 'Choose text files',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Text', extensions: ['txt', 'md'] }],
        });
        if (res.canceled || !res.filePaths?.length) return [];
        // Sort by basename so 01_*.txt … 12_*.txt play in order regardless
        // of the OS's selection order.
        return [...res.filePaths].sort((a, b) =>
          path.basename(a).localeCompare(path.basename(b))
        );
      } catch (err) {
        log.error('audiobook:choose-files failed', err);
        return wrapError(err, 'choose_files_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.AUDIOBOOK_START,
    async (_evt, arg: AudiobookJob): Promise<AudiobookResult | IpcError> => {
      const status = supervisor.status();
      if (status.state !== 'running') {
        return {
          error: 'server_not_running',
          message: `Server is ${status.state}; start it before generating.`,
        } satisfies IpcError;
      }
      const files = Array.isArray(arg?.files) ? arg.files.map(String) : [];
      const outDir = String(arg?.outDir ?? '');
      if (files.length === 0) {
        return { error: 'no_files', message: 'No text files selected.' } satisfies IpcError;
      }
      if (!outDir) {
        return { error: 'no_output_dir', message: 'No output folder selected.' } satisfies IpcError;
      }
      if (audiobookAbort) {
        return {
          error: 'job_in_progress',
          message: 'An audiobook job is already running.',
        } satisfies IpcError;
      }

      const ctrl = new AbortController();
      audiobookAbort = ctrl;
      try {
        const { written, skipped, cancelled, error } = await runAudiobookJob({
          port: status.port,
          job: { files, outDir, ...synthesisOptions(arg, settings) },
          signal: ctrl.signal,
          onProgress: (e) => {
            audiobookState = e.state;
            broadcast(IPC.ON_AUDIOBOOK_PROGRESS, e);
          },
        });
        if (error) return error;
        return { ok: true, cancelled, written, skipped };
      } finally {
        audiobookAbort = null;
      }
    }
  );

  ipcMain.handle(IPC.AUDIOBOOK_CANCEL, async (): Promise<OkResult> => {
    audiobookAbort?.abort();
    return { ok: true };
  });

  ipcMain.handle(
    IPC.AUDIOBOOK_GET_STATE,
    async (): Promise<AudiobookState | null> => audiobookState
  );

  ipcMain.handle(
    IPC.TTS_VOICES,
    async (): Promise<VoiceInfo[] | IpcError> => {
      const status = supervisor.status();
      if (status.state !== 'running') {
        return {
          error: 'server_not_running',
          message: `Server is ${status.state}.`,
        } satisfies IpcError;
      }
      try {
        const loaded = (await fetchModels(status.port)).filter((m) => m.loaded);
        const perModel = await Promise.all(
          loaded.map((m) => fetchVoices(status.port, m.id))
        );
        return perModel.flat();
      } catch (err) {
        log.error('tts:voices failed', err);
        return wrapError(err, 'sidecar_unreachable');
      }
    }
  );

  ipcMain.handle(
    IPC.TTS_MODELS,
    async (): Promise<ModelInfo[] | IpcError> => {
      const status = supervisor.status();
      if (status.state !== 'running') {
        return {
          error: 'server_not_running',
          message: `Server is ${status.state}.`,
        } satisfies IpcError;
      }
      try {
        return await fetchModels(status.port);
      } catch (err) {
        log.error('tts:models failed', err);
        return wrapError(err, 'sidecar_unreachable');
      }
    }
  );

  // (TTS_HEALTH removed in IPC contract cleanup — no renderer callers.
  // The renderer reads supervisor.status() once at startup and then follows
  // `on:server-status`; see `useSidecarEvents`.)

  ipcMain.handle(
    IPC.TTS_PREVIEW,
    async (
      _evt,
      arg: TtsPreviewRequest
    ): Promise<TtsPreviewResult | IpcError> => {
      const status = supervisor.status();
      if (status.state !== 'running') {
        return {
          error: 'server_not_running',
          message: `Server is ${status.state}.`,
        } satisfies IpcError;
      }
      const { model, voice } = parseVoiceRef(String(arg?.voiceRef ?? ''));
      if (!voice) return { error: 'invalid_voice' } satisfies IpcError;
      try {
        const language = (await fetchVoices(status.port, model)).find(
          (v) => v.id === voice
        )?.language;
        const { wavBuffer } = await fetchTTS(status.port, {
          text: /^de\b/i.test(language ?? '') ? PREVIEW_TEXT.de : PREVIEW_TEXT.en,
          model,
          voice,
          speed: 1,
          params: arg.params,
        });
        return { ok: true, bytes: new Uint8Array(wavBuffer) };
      } catch (err) {
        log.error('tts:preview failed', err);
        return wrapError(err, 'preview_failed');
      }
    }
  );

  // --- History ---------------------------------------------------------
  ipcMain.handle(
    IPC.HISTORY_LIST,
    async (
      _evt,
      arg?: { limit?: number; offset?: number }
    ): Promise<HistoryItem[] | IpcError> => {
      try {
        const limit = Math.max(1, Math.min(arg?.limit ?? 50, 500));
        const offset = Math.max(0, arg?.offset ?? 0);
        return await history.list(limit, offset);
      } catch (err) {
        log.error('history:list failed', err);
        return wrapError(err, 'history_list_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.HISTORY_GET,
    async (_evt, arg: { id: string }): Promise<HistoryGetResult | IpcError> => {
      try {
        const id = String(arg?.id ?? '');
        if (!id) return { error: 'invalid_id' } satisfies IpcError;
        const hit = await history.get(id);
        if (!hit) return { error: 'not_found' } satisfies IpcError;
        return { item: hit.item, wavPath: hit.wavPath };
      } catch (err) {
        log.error('history:get failed', err);
        return wrapError(err, 'history_get_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.HISTORY_READ_WAV,
    async (
      _evt,
      arg: { id: string }
    ): Promise<HistoryReadWavResult | IpcError> => {
      try {
        const id = String(arg?.id ?? '');
        if (!id) return { error: 'invalid_id' } satisfies IpcError;
        const buf = await history.readWav(id);
        if (!buf) return { error: 'not_found' } satisfies IpcError;
        // Electron serializes Buffer as Uint8Array over IPC. We hand the
        // renderer exactly one canonical shape — `{ok:true, bytes}` — so
        // the renderer never has to fall back through alternative
        // deserializations.
        return { ok: true, bytes: new Uint8Array(buf) };
      } catch (err) {
        log.error('history:read-wav failed', err);
        return wrapError(err, 'history_read_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.HISTORY_DELETE,
    async (
      _evt,
      arg: { id: string }
    ): Promise<HistoryDeleteResult | IpcError> => {
      try {
        const id = String(arg?.id ?? '');
        if (!id) return { error: 'invalid_id' } satisfies IpcError;
        const removed = await history.delete(id);
        return { ok: true, removed };
      } catch (err) {
        log.error('history:delete failed', err);
        return wrapError(err, 'history_delete_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.HISTORY_SAVE_WAV,
    async (
      _evt,
      arg: { id: string; destPath?: string }
    ): Promise<HistorySaveWavResult | IpcError> => {
      try {
        const id = String(arg?.id ?? '');
        if (!id) return { error: 'invalid_id' } satisfies IpcError;
        const hit = await history.get(id);
        if (!hit) return { error: 'not_found' } satisfies IpcError;

        let destPath = arg?.destPath ? String(arg.destPath) : '';
        if (!destPath) {
          const outputDir = settings.get('outputDir');
          const ts = hit.item.createdAt.replace(/[:.]/g, '-');
          const suggested = path.join(
            outputDir,
            `${hit.item.voice}_${ts}.wav`
          );
          const saveRes = await dialog.showSaveDialog({
            title: 'Save WAV',
            defaultPath: suggested,
            filters: [{ name: 'WAV audio', extensions: ['wav'] }],
          });
          if (saveRes.canceled || !saveRes.filePath) {
            // User dismissed the picker — not an error, but not a success
            // either. The renderer treats `canceled: true` as a no-op.
            return { ok: true, canceled: true };
          }
          destPath = saveRes.filePath;
        }

        const saved = await history.saveWavAs(id, destPath);
        if (!saved) return { error: 'not_found' } satisfies IpcError;
        return { ok: true, savedPath: saved };
      } catch (err) {
        log.error('history:save-wav failed', err);
        return wrapError(err, 'history_save_failed');
      }
    }
  );

  ipcMain.handle(
    IPC.HISTORY_CLEAR,
    async (
      _evt,
      arg?: { confirmed?: boolean }
    ): Promise<HistoryClearResult | IpcError> => {
      if (!arg?.confirmed) {
        return {
          error: 'confirmation_required',
          message: 'Pass { confirmed: true } to clear history.',
        } satisfies IpcError;
      }
      try {
        await history.clear();
        return { ok: true };
      } catch (err) {
        log.error('history:clear failed', err);
        return wrapError(err, 'history_clear_failed');
      }
    }
  );

  // --- Settings --------------------------------------------------------
  ipcMain.handle(
    IPC.SETTINGS_GET,
    async (_evt, key: keyof AppSettings) => {
      return settings.get(key);
    }
  );
  ipcMain.handle(
    IPC.SETTINGS_SET,
    async (_evt, patch: Partial<AppSettings>): Promise<AppSettings | IpcError> => {
      const invalid = settingsPatchError(patch);
      if (invalid) return { error: 'invalid_settings', message: invalid };
      return settings.setMany(patch);
    }
  );
  ipcMain.handle(IPC.SETTINGS_GET_ALL, async () => {
    return settings.getAll();
  });
  ipcMain.handle(
    IPC.SETTINGS_CHOOSE_DIRECTORY,
    async (
      _evt,
      arg?: { initial?: string }
    ): Promise<SettingsChooseDirectoryResult | IpcError> => {
      try {
        const initial = arg?.initial && typeof arg.initial === 'string' ? arg.initial : undefined;
        const res = await dialog.showOpenDialog({
          title: 'Choose output folder',
          defaultPath: initial,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (res.canceled || !res.filePaths?.[0]) {
          // User dismissed the picker — explicit `canceled: true` so the
          // renderer can distinguish from a real error.
          return { ok: false, canceled: true };
        }
        return { ok: true, path: res.filePaths[0] };
      } catch (err) {
        log.error('settings:choose-directory failed', err);
        return wrapError(err, 'choose_directory_failed');
      }
    }
  );
  ipcMain.handle(
    IPC.SETTINGS_OPEN_PATH,
    async (
      _evt,
      arg?: { target?: string }
    ): Promise<SettingsOpenPathResult | IpcError> => {
      const target = arg?.target && typeof arg.target === 'string' ? arg.target : '';
      if (!target) {
        return { error: 'invalid_path' } satisfies IpcError;
      }
      return openLocalPath(target, IPC.SETTINGS_OPEN_PATH);
    }
  );
  // --- Logs ------------------------------------------------------------
  ipcMain.handle(IPC.LOGS_RECENT, async (_evt, arg?: { limit?: number }) => {
    const limit = Math.max(1, Math.min(arg?.limit ?? 500, 1000));
    return logCapture.recent(limit);
  });
  ipcMain.handle(IPC.LOGS_CLEAR, async (): Promise<OkResult> => {
    logCapture.clear();
    return { ok: true };
  });

  // --- Window / App ----------------------------------------------------
  ipcMain.handle(IPC.WINDOW_SHOW_MAIN, async (): Promise<OkResult> => {
    showMainWindow();
    return { ok: true };
  });
  ipcMain.handle(
    IPC.DIALOG_CONFIRM,
    async (evt, arg: ConfirmOptions): Promise<boolean | IpcError> => {
      try {
        const win = BrowserWindow.fromWebContents(evt.sender);
        if (!win) return { error: 'no_window' } satisfies IpcError;
        const { response } = await dialog.showMessageBox(win, {
          type: arg.destructive ? 'warning' : 'question',
          message: arg.message,
          detail: arg.detail,
          buttons: [arg.confirmLabel, 'Cancel'],
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      } catch (err) {
        log.error('dialog:confirm failed', err);
        return wrapError(err, 'confirm_failed');
      }
    }
  );
  ipcMain.handle(IPC.APP_GET_VERSION, async () => {
    return app.getVersion();
  });
  ipcMain.handle(
    IPC.APP_OPEN_URL,
    async (_evt, arg: { url: string }): Promise<OkResult | IpcError> => {
      const url = arg?.url ?? '';
      if (!/^https?:\/\//i.test(url)) {
        return { error: 'invalid_url' } satisfies IpcError;
      }
      await shell.openExternal(url);
      return { ok: true };
    }
  );
  ipcMain.handle(IPC.APP_OPEN_NOTICES, async (): Promise<OkResult | IpcError> => {
    // In development the bundle is freekoko-app/out/main, three below the repo.
    const dir = app.isPackaged
      ? process.resourcesPath
      : path.join(__dirname, '..', '..', '..');
    return openLocalPath(path.join(dir, 'NOTICE.md'), IPC.APP_OPEN_NOTICES);
  });
}

/** Open a file or folder the way Finder would. */
async function openLocalPath(target: string, channel: string): Promise<OkResult | IpcError> {
  try {
    // shell.openPath returns '' on success, otherwise an error string.
    const msg = await shell.openPath(target);
    if (msg) return { error: 'open_path_failed', message: msg };
    return { ok: true };
  } catch (err) {
    log.error(`${channel} failed`, err);
    return wrapError(err, 'open_path_failed');
  }
}

export function unregisterIpcHandlers(): void {
  const channels = Object.values(IPC).filter((c) => !c.startsWith('on:'));
  for (const ch of channels) {
    try {
      ipcMain.removeHandler(ch);
    } catch {
      /* already gone */
    }
  }
}
