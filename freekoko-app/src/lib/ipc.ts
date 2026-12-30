// Typed wrappers around window.electronAPI. Renderer components should
// import from here rather than reaching through `window.electronAPI`
// directly — this isolates the contextBridge surface in one place.

import type {
  AppSettings,
  HistoryItem,
  IpcError,
  LogEntry,
  ModelInfo,
  ServerStatus,
  TtsGenerateResult,
  TtsProgress,
  TtsProgressEvent,
  TtsRequest,
  VoiceInfo,
} from './types';
import type {
  AppOpenUrlResult,
  AppearanceInfo,
  AudiobookJob,
  AudiobookProgressEvent,
  AudiobookResult,
  AudiobookState,
  CliInstallResult,
  ChooseOptions,
  ConfirmOptions,
  ExportProgressEvent,
  ExportResult,
  HistoryClearResult,
  HistoryDeleteResult,
  HistoryExportFormat,
  HistoryGetResult,
  HistoryReadWavResult,
  HistorySaveWavResult,
  ImportResult,
  IntegrationsInfo,
  MenuCommand,
  MenuState,
  NavigatePayload,
  OkResult,
  PlayerCommand,
  SettingsChooseDirectoryResult,
  SettingsOpenPathResult,
  ShortcutStatus,
  SpeakFailure,
  SpeakRequest,
  StudioExportRequest,
  TtsAbortResult,
  TtsChunkEvent,
  TtsDoneEvent,
  TtsErrorEvent,
  TtsPreviewRequest,
  TtsPreviewResult,
} from '@shared/types';

// The preload script shape (duplicated here intentionally — we cannot
// `import type` from electron/preload.ts because that pulls in Node
// types). Each method below mirrors the precise return type defined in
// preload.ts so renderer code can branch via `isIpcError(res)` without
// blind casts.
interface ElectronAPI {
  supervisor: {
    start: () => Promise<ServerStatus>;
    stop: () => Promise<ServerStatus>;
    restart: () => Promise<ServerStatus>;
    status: () => Promise<ServerStatus>;
    startOnFreePort: () => Promise<ServerStatus | IpcError>;
  };
  tts: {
    generate: (req: TtsRequest) => Promise<TtsGenerateResult | IpcError>;
    generateStream: (
      req: TtsRequest
    ) => Promise<{ requestId: string } | IpcError>;
    abort: (requestId: string) => Promise<TtsAbortResult | IpcError>;
    voices: () => Promise<VoiceInfo[] | IpcError>;
    models: () => Promise<ModelInfo[] | IpcError>;
    preview: (req: TtsPreviewRequest) => Promise<TtsPreviewResult | IpcError>;
  };
  audiobook: {
    chooseFiles: () => Promise<string[] | IpcError>;
    start: (job: AudiobookJob) => Promise<AudiobookResult | IpcError>;
    cancel: () => Promise<OkResult>;
    getState: () => Promise<AudiobookState | null>;
  };
  history: {
    list: (
      arg?: { limit?: number; offset?: number }
    ) => Promise<HistoryItem[] | IpcError>;
    get: (arg: { id: string }) => Promise<HistoryGetResult | IpcError>;
    delete: (arg: { id: string }) => Promise<HistoryDeleteResult | IpcError>;
    saveWav: (
      arg: { id: string; destPath?: string }
    ) => Promise<HistorySaveWavResult | IpcError>;
    readWav: (
      arg: { id: string }
    ) => Promise<HistoryReadWavResult | IpcError>;
    clear: (
      arg?: { confirmed: boolean }
    ) => Promise<HistoryClearResult | IpcError>;
    export: (
      arg: { id: string; format: HistoryExportFormat }
    ) => Promise<ExportResult | IpcError>;
  };
  studio: {
    export: (req: StudioExportRequest) => Promise<ExportResult | IpcError>;
  };
  export: {
    cancel: () => Promise<OkResult | IpcError>;
  };
  document: {
    import: (arg?: { path?: string; keep?: string[] }) => Promise<ImportResult | IpcError>;
  };
  speak: {
    take: () => Promise<SpeakRequest | null | IpcError>;
  };
  shortcuts: {
    status: () => Promise<ShortcutStatus | IpcError>;
    setRecording: (recording: boolean) => Promise<OkResult | IpcError>;
  };
  integrations: {
    info: () => Promise<IntegrationsInfo | IpcError>;
  };
  cli: {
    install: () => Promise<CliInstallResult | IpcError>;
  };
  permissions: {
    accessibility: (
      arg?: { prompt?: boolean }
    ) => Promise<{ trusted: boolean } | IpcError>;
  };
  settings: {
    get: (key: keyof AppSettings) => Promise<AppSettings[keyof AppSettings]>;
    set: (patch: Partial<AppSettings>) => Promise<AppSettings | IpcError>;
    getAll: () => Promise<AppSettings>;
    chooseDirectory: (
      initial?: string
    ) => Promise<SettingsChooseDirectoryResult | IpcError>;
    openPath: (
      target: string
    ) => Promise<SettingsOpenPathResult | IpcError>;
  };
  logs: {
    recent: (limit?: number) => Promise<LogEntry[]>;
    clear: () => Promise<OkResult>;
    reveal: () => Promise<OkResult | IpcError>;
  };
  window: {
    showMain: () => Promise<OkResult>;
  };
  menu: {
    setState: (state: MenuState) => Promise<OkResult>;
  };
  dialog: {
    confirm: (options: ConfirmOptions) => Promise<boolean | IpcError>;
    choose: (options: ChooseOptions) => Promise<number | null | IpcError>;
    chooseCover: () => Promise<{ ok: true; path?: string } | IpcError>;
  };
  app: {
    getVersion: () => Promise<string>;
    openUrl: (url: string) => Promise<AppOpenUrlResult | IpcError>;
    openNotices: () => Promise<OkResult | IpcError>;
  };
  file: {
    reveal: (path: string) => Promise<OkResult | IpcError>;
  };
  getPathForFile: (file: File) => string;
  onServerStatus: (cb: (status: ServerStatus) => void) => () => void;
  onLogLine: (cb: (entry: LogEntry) => void) => () => void;
  onSettingsChanged: (cb: (settings: AppSettings) => void) => () => void;
  onTtsProgress: (
    cb: (progress: TtsProgressEvent | TtsProgress) => void
  ) => () => void;
  onTtsChunk: (cb: (event: TtsChunkEvent) => void) => () => void;
  onTtsDone: (cb: (event: TtsDoneEvent) => void) => () => void;
  onTtsError: (cb: (event: TtsErrorEvent) => void) => () => void;
  onAudiobookProgress: (
    cb: (event: AudiobookProgressEvent) => void
  ) => () => void;
  onNavigate: (cb: (payload: NavigatePayload) => void) => () => void;
  onAppearanceChanged: (
    cb: (appearance: AppearanceInfo) => void
  ) => () => void;
  onSpeak: (cb: () => void) => () => void;
  onPlayerCommand: (cb: (command: PlayerCommand) => void) => () => void;
  onSpeakFailed: (cb: (failure: SpeakFailure) => void) => () => void;
  onExportProgress: (cb: (event: ExportProgressEvent) => void) => () => void;
  onMenuCommand: (cb: (command: MenuCommand) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

function api(): ElectronAPI {
  const w = window as unknown as { electronAPI?: ElectronAPI };
  if (!w.electronAPI) {
    throw new Error(
      'window.electronAPI is not available — preload did not run?'
    );
  }
  return w.electronAPI;
}

/**
 * Discriminator for the canonical IPC failure shape `{ error: string,
 * message?: string }`. Every wrapper below uses this — no wrapper should
 * silently coerce a failure to a default value (empty array, null, etc.)
 * unless explicitly documented as "ignore failures" with a justification.
 */
function isIpcError(v: unknown): v is IpcError {
  return (
    typeof v === 'object' &&
    v !== null &&
    'error' in (v as Record<string, unknown>) &&
    typeof (v as { error: unknown }).error === 'string'
  );
}

/**
 * Minimal runtime boundary guard. TypeScript's preload typings are erased at
 * runtime, so any success-branch shape-check here must be performed on actual
 * values. Returns `true` when `obj` is a non-null object and every key in
 * `keys` is present (own-or-inherited) — no deep inspection of values.
 */
function hasShape(obj: unknown, keys: readonly string[]): obj is Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null) return false;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    if (!(k in rec)) return false;
  }
  return true;
}

/** Non-empty string helper for boundary shape checks. */
function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/**
 * Invoke a channel and check what comes back: a rejected call or a payload
 * that `isValid` refuses becomes an `IpcError`, so callers only ever branch.
 */
async function invokeChecked<T>(
  channel: string,
  call: () => Promise<T | IpcError>,
  isValid: (res: unknown) => boolean
): Promise<T | IpcError> {
  try {
    const res = await call();
    if (isIpcError(res) || isValid(res)) return res;
    return { error: 'unknown_response', message: `Unexpected ${channel} payload.` };
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

const isOk = (res: unknown): boolean => hasShape(res, ['ok']) && res.ok === true;

// --- Supervisor --------------------------------------------------------
export const startServer = () => api().supervisor.start();
export const stopServer = () => api().supervisor.stop();
export const restartServer = () => api().supervisor.restart();
export const serverStatus = () => api().supervisor.status();
export const startOnFreePort = () => api().supervisor.startOnFreePort();

// --- Settings ----------------------------------------------------------
export const getAllSettings = () => api().settings.getAll();
export const setSettings = (patch: Partial<AppSettings>) =>
  api().settings.set(patch);
export const chooseDirectory = (initial?: string) =>
  api().settings.chooseDirectory(initial);
export const openPath = (target: string) => api().settings.openPath(target);

// --- Logs --------------------------------------------------------------
export const recentLogs = (limit = 500) => api().logs.recent(limit);
export const clearLogs = () => api().logs.clear();
/** Show the log file in Finder. */
export async function revealLogs(): Promise<OkResult | IpcError> {
  try {
    return await api().logs.reveal();
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

// --- TTS ---------------------------------------------------------------
/** Returns `TtsGenerateResult` on success or `IpcError` on failure. */
export async function generateTTS(
  req: TtsRequest
): Promise<TtsGenerateResult | IpcError> {
  try {
    const res = await api().tts.generate(req);
    if (isIpcError(res)) return res;
    // Runtime shape guard — TS typings don't hold across the preload
    // boundary. If the main process ever returns a malformed payload we
    // must surface it as an error, not let renderers (e.g. GenerateView,
    // HistoryStore) crash on a missing field.
    if (!hasShape(res, ['ok', 'item', 'wavPath'])) {
      return {
        error: 'unknown_response',
        message: 'tts.generate payload missing expected keys (ok, item, wavPath).',
      };
    }
    if (res.ok !== true) {
      return {
        error: 'unknown_response',
        message: 'tts.generate payload has ok !== true.',
      };
    }
    if (!isNonEmptyString(res.wavPath)) {
      return {
        error: 'unknown_response',
        message: 'tts.generate payload has missing or empty wavPath.',
      };
    }
    if (!hasShape(res.item, ['id', 'createdAt', 'wavFilename'])) {
      return {
        error: 'unknown_response',
        message: 'tts.generate payload has malformed item (missing id/createdAt/wavFilename).',
      };
    }
    return res as TtsGenerateResult;
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Begin a streaming TTS generation. On success, returns a `requestId`
 * used to filter subsequent `tts:chunk` / `tts:done` / `tts:error`
 * events and to abort. On failure (validation error from the main
 * process, IPC error, or malformed response) returns an `IpcError`.
 */
export async function generateTTSStream(
  req: TtsRequest
): Promise<{ requestId: string } | IpcError> {
  try {
    const res = await api().tts.generateStream(req);
    if (isIpcError(res)) return res;
    // Runtime shape guard — see generateTTS() above. Consumers read
    // `res.requestId` to correlate chunk/done/error events and to abort;
    // a missing or empty requestId would desync the renderer.
    if (!hasShape(res, ['requestId']) || !isNonEmptyString(res.requestId)) {
      return {
        error: 'unknown_response',
        message: 'tts.generateStream payload missing or empty requestId.',
      };
    }
    return { requestId: res.requestId };
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Abort an in-flight streaming generation. Resolves once the main process
 * acknowledges the cancellation request — the actual audio cutoff arrives
 * shortly after via a `tts:done` (with `partial: true`, if at least one
 * chunk had arrived) or `tts:error` (code `'aborted'`, if no chunk
 * arrived) event. Returns the abort ack or `IpcError` (e.g., when the
 * request id was empty).
 */
export async function abortTTS(
  requestId: string
): Promise<TtsAbortResult | IpcError> {
  try {
    return await api().tts.abort(requestId);
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Fetch the available voices. Returns the voice list on success or an
 * `IpcError` on failure. Empty list (`[]`) is a legitimate, distinct
 * outcome — it means the sidecar reported zero voices, NOT that the
 * call failed. Callers must surface error states (e.g., banner) instead
 * of treating failure as empty.
 */
export async function listVoices(): Promise<VoiceInfo[] | IpcError> {
  try {
    const res = await api().tts.voices();
    if (isIpcError(res)) return res;
    if (Array.isArray(res)) return res;
    return { error: 'unknown_response', message: 'Voices payload was not an array.' };
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Fetch the sidecar's models, including ones that are not loaded. */
export async function listModels(): Promise<ModelInfo[] | IpcError> {
  try {
    const res = await api().tts.models();
    if (isIpcError(res)) return res;
    if (Array.isArray(res)) return res;
    return { error: 'unknown_response', message: 'Models payload was not an array.' };
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Synthesize the voice's sample sentence; returns WAV bytes, saves nothing. */
export async function previewVoice(
  req: TtsPreviewRequest
): Promise<TtsPreviewResult | IpcError> {
  try {
    const res = await api().tts.preview(req);
    if (isIpcError(res)) return res;
    if (hasShape(res, ['bytes']) && res.bytes instanceof Uint8Array) return res;
    return { error: 'unknown_response', message: 'Preview payload had no WAV bytes.' };
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

// --- Audiobook ---------------------------------------------------------
/** Open a multi-file picker for .txt/.md; returns paths sorted by basename. */
export async function chooseAudiobookFiles(): Promise<string[] | IpcError> {
  try {
    const res = await api().audiobook.chooseFiles();
    if (isIpcError(res)) return res;
    if (Array.isArray(res)) return res;
    return { error: 'unknown_response', message: 'chooseFiles payload was not an array.' };
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

/** Start a batch job. Resolves when the whole batch finishes (or is cancelled). */
export async function startAudiobook(
  job: AudiobookJob
): Promise<AudiobookResult | IpcError> {
  try {
    return await api().audiobook.start(job);
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

export const cancelAudiobook = () => api().audiobook.cancel();

/** Current or most recent job; `null` when none has run since launch. */
export async function getAudiobookState(): Promise<AudiobookState | null | IpcError> {
  try {
    return await api().audiobook.getState();
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

// --- History -----------------------------------------------------------
/**
 * List history entries. Returns the array on success or `IpcError` on
 * failure. Callers MUST distinguish — silently returning `[]` for
 * failures hides sidecar/persistence outages from the user.
 */
export async function listHistory(
  arg: { limit?: number; offset?: number } = {}
): Promise<HistoryItem[] | IpcError> {
  try {
    const res = await api().history.list(arg);
    if (isIpcError(res)) return res;
    if (Array.isArray(res)) return res;
    return { error: 'unknown_response', message: 'History payload was not an array.' };
  } catch (err) {
    return {
      error: 'ipc_failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deleteHistory(id: string): Promise<boolean> {
  try {
    const res = await api().history.delete({ id });
    if (isIpcError(res)) return false;
    return res.ok && res.removed;
  } catch {
    return false;
  }
}

export async function saveHistoryWav(
  id: string,
  destPath?: string
): Promise<{ ok: boolean; savedPath?: string; canceled?: boolean }> {
  try {
    const res = await api().history.saveWav({ id, destPath });
    if (isIpcError(res)) return { ok: false };
    return {
      ok: res.ok,
      savedPath: res.savedPath,
      canceled: res.canceled,
    };
  } catch {
    return { ok: false };
  }
}

export async function clearHistory(
  confirmed = false
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await api().history.clear({ confirmed });
    if (isIpcError(res)) return { ok: false, error: res.error };
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Read raw WAV bytes for a history entry.
 *
 * Returns:
 *  - `Uint8Array` — success.
 *  - `null`       — entry not found OR the channel was unavailable.
 *
 * The main-process handler emits exactly one canonical shape on success
 * (`{ ok: true, bytes: Uint8Array }`) — there are no fallback
 * deserializations here, matching the round-trip test in
 * `src/lib/ipc.roundtrip.test.ts`.
 */
export async function readHistoryWav(id: string): Promise<Uint8Array | null> {
  let apiObj: ElectronAPI;
  try {
    apiObj = api();
  } catch {
    return null;
  }
  try {
    const res = await apiObj.history.readWav({ id });
    if (isIpcError(res)) return null;
    if (res && typeof res === 'object' && 'bytes' in res) {
      const bytes = res.bytes;
      // Electron structured-clone always lands a Buffer/Uint8Array as a
      // Uint8Array view in the renderer.
      if (bytes instanceof Uint8Array) return bytes;
    }
    return null;
  } catch {
    return null;
  }
}

// --- Export ------------------------------------------------------------
/** Export one history item; the main process shows the save dialog. */
export const exportHistoryItem = (id: string, format: HistoryExportFormat) =>
  invokeChecked<ExportResult>(
    'history:export',
    () => api().history.export({ id, format }),
    isOk
  );
/** Join history items into one file; the main process shows the save dialog. */
export const exportStudio = (req: StudioExportRequest) =>
  invokeChecked<ExportResult>('studio:export', () => api().studio.export(req), isOk);
export const cancelExport = () =>
  invokeChecked<OkResult>('export:cancel', () => api().export.cancel(), isOk);

// --- Import ------------------------------------------------------------
/** Split a document into chapters. Without a path, opens a file picker. `keep`
 * are the chapter files still in use, which the clean-up of old imports spares. */
export const importDocument = (path?: string, keep: string[] = []) =>
  invokeChecked<ImportResult>(
    'document:import',
    () => api().document.import({ path, keep }),
    (res) =>
      hasShape(res, ['ok']) &&
      res.ok === true &&
      (res.canceled === true ||
        (hasShape(res.book, ['title', 'chapters']) && Array.isArray(res.book.chapters)))
  );
/** Pick a cover image; `path` is missing when the user cancelled. */
export const chooseCover = () =>
  invokeChecked<{ ok: true; path?: string }>(
    'dialog:choose-cover',
    () => api().dialog.chooseCover(),
    isOk
  );

// --- Speak from anywhere -----------------------------------------------
/** Take the pending speak request, if any. A second call returns `null`. */
export const takeSpeakRequest = () =>
  invokeChecked<SpeakRequest | null>(
    'speak:take',
    () => api().speak.take(),
    (res) => res === null || (hasShape(res, ['text', 'source']) && isNonEmptyString(res.text))
  );
export const getShortcutStatus = () =>
  invokeChecked<ShortcutStatus>(
    'shortcuts:status',
    () => api().shortcuts.status(),
    (res) => hasShape(res, ['speakClipboard', 'speakSelection', 'togglePlayback', 'stop'])
  );
/** `true` switches every global shortcut off until it is called with `false`. */
export const setShortcutRecording = (recording: boolean) =>
  invokeChecked<OkResult>(
    'shortcuts:set-recording',
    () => api().shortcuts.setRecording(recording),
    isOk
  );
export const getIntegrationsInfo = () =>
  invokeChecked<IntegrationsInfo>(
    'integrations:info',
    () => api().integrations.info(),
    (res) =>
      hasShape(res, ['apiBaseUrl', 'cli', 'accessibility']) && hasShape(res.cli, ['installed'])
  );
export const installCli = () =>
  invokeChecked<CliInstallResult>(
    'cli:install',
    () => api().cli.install(),
    (res) => hasShape(res, ['ok', 'path', 'onPath']) && res.ok === true
  );
/** Whether freekoko may read the selection; `prompt` asks macOS for the grant. */
export const checkAccessibility = (prompt = false) =>
  invokeChecked<{ trusted: boolean }>(
    'permissions:accessibility',
    () => api().permissions.accessibility({ prompt }),
    (res) => hasShape(res, ['trusted']) && typeof res.trusted === 'boolean'
  );

// --- Window / App ------------------------------------------------------
export const showMainWindow = () => api().window.showMain();
/**
 * Native confirmation sheet. A failure resolves to `false` on purpose: an
 * `IpcError` is truthy, so `if (await confirmDialog(…))` would go ahead.
 */
export async function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  try {
    return (await api().dialog.confirm(options)) === true;
  } catch {
    return false;
  }
}
/** Native question with several ways to go on: the index of the button pressed.
 * Cancel and a failure are both `null`, which must change nothing. */
export async function chooseDialog(options: ChooseOptions): Promise<number | null> {
  try {
    const res = await api().dialog.choose(options);
    return typeof res === 'number' && res in options.buttons ? res : null;
  } catch {
    return null;
  }
}
export const getAppVersion = () => api().app.getVersion();
export const openUrl = (url: string) => api().app.openUrl(url);
/** Open the bundled NOTICE.md in the user's default app. */
export async function openNotices(): Promise<OkResult | IpcError> {
  try {
    return await api().app.openNotices();
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}
/** Show a saved file in Finder. */
export const revealFile = (path: string) =>
  invokeChecked<OkResult>('file:reveal', () => api().file.reveal(path), isOk);
/** Path of a dropped file; empty when it isn't on disk. */
export const pathForFile = (file: File) => api().getPathForFile(file);

// --- Event subscriptions ----------------------------------------------
export const onServerStatus = (cb: (status: ServerStatus) => void) =>
  api().onServerStatus(cb);
export const onLogLine = (cb: (entry: LogEntry) => void) =>
  api().onLogLine(cb);
export const onSettingsChanged = (cb: (settings: AppSettings) => void) =>
  api().onSettingsChanged(cb);
export const onTtsProgress = (
  cb: (progress: TtsProgressEvent | TtsProgress) => void
) => api().onTtsProgress(cb);
export const onTtsChunk = (cb: (event: TtsChunkEvent) => void) =>
  api().onTtsChunk(cb);
export const onTtsDone = (cb: (event: TtsDoneEvent) => void) =>
  api().onTtsDone(cb);
export const onTtsError = (cb: (event: TtsErrorEvent) => void) =>
  api().onTtsError(cb);
/** A stream failed, with or without audio; `saved` means its recording has what
 * was made before that. Stops by the user are left out. */
export function onStreamFailure(
  cb: (event: TtsErrorEvent & { saved: boolean }) => void
): () => void {
  const offs = [
    onTtsError((evt) => {
      if (evt.code !== 'aborted') cb({ ...evt, saved: false });
    }),
    onTtsDone(({ requestId, error }) => {
      if (error) cb({ requestId, ...error, saved: true });
    }),
  ];
  return () => offs.forEach((off) => off());
}
export const onAudiobookProgress = (
  cb: (event: AudiobookProgressEvent) => void
) => api().onAudiobookProgress(cb);
export const onNavigate = (cb: (payload: NavigatePayload) => void) =>
  api().onNavigate(cb);
export const onAppearanceChanged = (
  cb: (appearance: AppearanceInfo) => void
) => api().onAppearanceChanged(cb);
/** Something is waiting for `takeSpeakRequest()`. */
export const onSpeak = (cb: () => void) => api().onSpeak(cb);
export const onPlayerCommand = (cb: (command: PlayerCommand) => void) =>
  api().onPlayerCommand(cb);
export const onSpeakFailed = (cb: (failure: SpeakFailure) => void) =>
  api().onSpeakFailed(cb);
export const onExportProgress = (cb: (event: ExportProgressEvent) => void) =>
  api().onExportProgress(cb);
export const onMenuCommand = (cb: (command: MenuCommand) => void) => api().onMenuCommand(cb);
/** Failures are ignored: the menu then only keeps what it showed before. */
export const setMenuState = (state: MenuState): void =>
  void api().menu.setState(state).catch(() => undefined);

export { isIpcError };
