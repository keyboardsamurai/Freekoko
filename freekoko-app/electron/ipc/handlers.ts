import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import log from 'electron-log';

import type {
  AppSettings,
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
  Segment,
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
import type { HistoryStore } from '../history/HistoryStore';
import { parseVoiceRef } from '../../shared/voiceRef';
import { settingsPatchError } from '../store/SettingsStore';
import {
  DEFAULT_TTS_TIMEOUT_MS,
  fetchModels,
  fetchTTS,
  fetchTTSPlan,
  fetchTTSStream,
  fetchVoices,
} from '../sidecar/SidecarClient';
import { encodeWav } from '../history/wavEncode';
import { assembleFloat32WithSilence, chunkTimings } from '../audio/assembleFloat32WithSilence';
import { chunkSegments } from '../audio/segments';
import { connectionErrorCode, isServerUnavailable, registerAudiobookHandlers } from './audiobook';
import { broadcast, synthesisOptions, wrapError, type HandlerDeps } from './common';
import { registerExportHandlers } from './exportHandlers';
import { registerImportHandlers } from './importHandlers';
import { registerSpeakHandlers } from './speakHandlers';
import { trackWork } from '../runningWork';

const PREVIEW_TEXT = {
  en: 'Hello, this is my voice. I can read anything you type.',
  de: 'Hallo, das ist meine Stimme. Ich lese vor, was du schreibst.',
};

/** The speech streams by `requestId`, each until its recording is saved. */
const streams = new Map<string, { controller: AbortController; finished: Promise<void> }>();

/** Ends every speech stream and waits until what had arrived is saved. */
export async function finishStreams(): Promise<void> {
  const open = [...streams.values()];
  for (const { controller } of open) controller.abort();
  await Promise.all(open.map(({ finished }) => finished));
}

export function registerIpcHandlers(deps: HandlerDeps): void {
  const { supervisor, settings, logCapture, history, showMainWindow } = deps;

  // Fire-and-forget init; add() awaits init() internally too.
  void history.init().catch((err) => {
    log.error('HistoryStore init failed:', err);
  });

  registerAudiobookHandlers(deps);
  registerSpeakHandlers(deps);
  registerExportHandlers(deps);
  registerImportHandlers(deps);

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
      const startedAt = Date.now();
      const signal = AbortSignal.timeout(DEFAULT_TTS_TIMEOUT_MS);
      // Only Studio generates this way, a block at a time.
      const speech = await trackWork('studio', () => receiveSpeech(status.port, req, signal));
      // `speech` may be cut short, and half a block is of no use to Studio.
      signal.throwIfAborted();
      if (speech.failure) throw speech.failure;
      const { item, wavPath } = await saveSpeech(history, req, speech, { startedAt });

      // Emit done progress.
      const doneEvt: TtsProgressEvent = { phase: 'done', itemId: item.id };
      broadcast(IPC.ON_TTS_PROGRESS, doneEvt);

      const payload: TtsGenerateResult = { ok: true, item, wavPath };
      return payload;
    } catch (err) {
      log.error('tts:generate failed', err);
      broadcast(IPC.ON_TTS_PROGRESS, { phase: 'done' } satisfies TtsProgressEvent);
      return speechError(status.port, err);
    }
  });

  // --- Streaming TTS (`/tts/stream`) ---------------------------------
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
    const sender = evt.sender;
    const startedAt = Date.now();
    const port = status.port;

    // Kick off the stream on a background promise. Return immediately
    // so the renderer can wire up its event listeners and start the
    // AudioContext while data is in-flight.
    const finished = trackWork('generation', async () => {
      const safeSend = (channel: string, payload: unknown) => {
        if (!sender || sender.isDestroyed()) return;
        try {
          sender.send(channel, payload);
        } catch {
          /* renderer went away mid-stream */
        }
      };

      const sendError = (code: string, message: string) =>
        safeSend(IPC.ON_TTS_ERROR, { requestId, code, message } satisfies TtsErrorEvent);

      // However the stream ends, audio that arrived is saved and announced with
      // tts:done; a failure travels in that same event, because a tts:error
      // makes the player unload the clip. Without audio there is only tts:error,
      // with the code 'aborted' (silent) for a stop.
      const speech = await receiveSpeech(port, req, controller.signal, (chunk) =>
        safeSend(IPC.ON_TTS_CHUNK, { requestId, ...chunk } satisfies TtsChunkEvent)
      );
      const partial = controller.signal.aborted || speech.failure !== undefined;

      let error: TtsDoneEvent['error'];
      if (speech.failure) {
        // The state right now: `speechError` takes a moment.
        const { state } = supervisor.status();
        const failure: IpcError =
          state === 'running' || state === 'crashed'
            ? await speechError(port, speech.failure)
            : { error: 'server_stopped', message: 'The speech server was stopped.' };
        error = { code: failure.error, message: failure.message ?? failure.error };
        // Only the code: a message may quote the text, which can come from a link.
        log.error(`tts:generate-stream failed: ${error.code}`);
      }

      if (partial && speech.chunks.length === 0) {
        sendError(
          error?.code ?? 'aborted',
          error?.message ?? 'Generation aborted before any audio.'
        );
        return;
      }

      try {
        const saved = await saveSpeech(history, req, speech, { startedAt, partial });
        safeSend(IPC.ON_TTS_DONE, {
          requestId,
          ...saved,
          partial,
          ...(error && { error }),
        } satisfies TtsDoneEvent);
      } catch (err) {
        log.error('tts:generate-stream finalize failed', err);
        sendError('finalize_failed', err instanceof Error ? err.message : String(err));
      }
    }).finally(() => streams.delete(requestId));
    streams.set(requestId, { controller, finished });

    return { requestId };
  });

  ipcMain.handle(
    IPC.TTS_ABORT,
    async (_evt, arg: { requestId: string }): Promise<TtsAbortResult | IpcError> => {
      const id = String(arg?.requestId ?? '');
      if (!id) return { error: 'invalid_request_id' } satisfies IpcError;
      const controller = streams.get(id)?.controller;
      if (!controller || controller.signal.aborted) return { ok: true, alreadyDone: true };
      controller.abort();
      return { ok: true };
    }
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
      const given = typeof arg.text === 'string' ? arg.text.trim() : '';
      try {
        const language = (await fetchVoices(status.port, model)).find(
          (v) => v.id === voice
        )?.language;
        const text =
          given || (/^de\b/i.test(language ?? '') ? PREVIEW_TEXT.de : PREVIEW_TEXT.en);
        const { wavBuffer } = await fetchTTS(status.port, {
          text,
          ...synthesisOptions({ text, model, voice, speed: 1, params: arg.params }, settings),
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
          // Voice blends contain `*` and `+`.
          const voice = hit.item.voice.replace(/[^\w.-]+/g, '_');
          const suggested = path.join(outputDir, `${voice}_${ts}.wav`);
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
  ipcMain.handle(IPC.LOGS_REVEAL, async (): Promise<OkResult | IpcError> => {
    const dir = app.getPath('logs');
    const file = path.join(dir, 'freekoko-sidecar.log');
    // Finder ignores a file that isn't there.
    if (!fs.existsSync(file)) return openLocalPath(dir, IPC.LOGS_REVEAL);
    shell.showItemInFolder(file);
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
      try {
        await shell.openExternal(url);
        return { ok: true };
      } catch (err) {
        log.error('app:open-url failed', err);
        return wrapError(err, 'open_url_failed');
      }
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

/** Once a stream has started, the sidecar reports a failed text by dropping the connection. */
async function speechError(port: number, err: unknown): Promise<IpcError> {
  if (connectionErrorCode(err) && !(await isServerUnavailable(port, err))) {
    return { error: 'synthesis_failed', message: 'Speech generation failed for this text.' };
  }
  return wrapError(err, 'tts_failed');
}

interface ReceivedSpeech {
  chunks: Uint8Array[];
  sampleRate: number;
  /** Empty when the sidecar's plan was unavailable or didn't match the stream. */
  segments: Segment[];
  /** Why the stream ended early, unless it was aborted. */
  failure?: unknown;
}

/**
 * Run one `/tts/stream` request to its end. Resolves with what has arrived,
 * however the stream ends.
 */
async function receiveSpeech(
  port: number,
  req: TtsRequest,
  signal: AbortSignal,
  onChunk?: (chunk: Omit<TtsChunkEvent, 'requestId'>) => void
): Promise<ReceivedSpeech> {
  let plan = await fetchTTSPlan(port, req, signal).catch((err) => {
    if (!signal.aborted) log.warn('tts plan unavailable, no sentence timings:', err);
    return null;
  });
  const received: Uint8Array[] = [];
  const lengths: number[] = [];
  const segments: Segment[] = [];
  let sampleRate = DEFAULT_SAMPLE_RATE;
  let failure: unknown;

  try {
    await fetchTTSStream(
      port,
      req,
      (frame) => {
        const { chunkIndex, totalChunks, pcm } = frame;
        sampleRate = frame.sampleRate || DEFAULT_SAMPLE_RATE;
        received[chunkIndex] = pcm;

        // Times count every earlier chunk, so they end at the first one missing.
        if (plan?.chunks.length !== totalChunks || chunkIndex !== lengths.length) plan = null;
        let chunkSentences: Segment[] | undefined;
        if (plan) {
          lengths.push(pcm.byteLength / 4);
          // ponytail: re-adds all earlier lengths, quadratic in chunks; keep a
          // running start if streams ever reach tens of thousands of them.
          const timing = chunkTimings(lengths, sampleRate)[chunkIndex];
          chunkSentences = chunkSegments(req.text, plan.chunks[chunkIndex], timing);
          segments.push(...chunkSentences);
        }
        onChunk?.({
          chunkIndex,
          totalChunks,
          sampleRate: frame.sampleRate,
          pcm,
          ...(chunkSentences ? { segments: chunkSentences } : {}),
        });
      },
      signal
    );
  } catch (err) {
    if (!signal.aborted) failure = err ?? new Error('stream_failed');
  }

  return {
    // Compacts the array in case an index never arrived.
    chunks: received.filter((c) => c instanceof Uint8Array),
    sampleRate,
    segments,
    ...(failure !== undefined && { failure }),
  };
}

/** Assemble the WAV and file it in the history. */
async function saveSpeech(
  history: HistoryStore,
  req: TtsRequest,
  { chunks, sampleRate, segments }: ReceivedSpeech,
  { startedAt, partial }: { startedAt: number; partial?: boolean }
): Promise<{ item: HistoryItem; wavPath: string }> {
  const float32 = assembleFloat32WithSilence(chunks, sampleRate);
  const item = await history.add({
    text: req.text,
    voice: req.voice,
    speed: req.speed,
    wavBuffer: encodeWav(float32, sampleRate),
    sampleCount: float32.length,
    durationMs: Date.now() - startedAt,
    partial,
    model: req.model,
    sampleRate,
    params: req.params,
    segments,
  });
  return { item, wavPath: path.join(history.dir, item.wavFilename) };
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
