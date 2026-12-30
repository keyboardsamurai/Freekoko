// Shared IPC / domain types. Single source of truth used by main, preload,
// and renderer. Imported via the `@shared/types` path alias.

export type ServerState =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'crashed'
  | 'port_in_use'
  | 'error';

export interface ServerStatus {
  state: ServerState;
  pid?: number;
  port: number;
  errorMessage?: string;
  startedAt?: string;
  uptimeSeconds?: number;
  /** `crashed` for good: no automatic restart will follow. */
  gaveUp?: boolean;
}

export type ParamValue = string | number;

/** One tunable a model accepts in `params`, as described by `GET /models`. */
export interface ModelParam {
  id: string;
  label: string;
  kind: 'enum' | 'number';
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  default: ParamValue;
}

export interface ModelInfo {
  id: string;
  name: string;
  sampleRate: number;
  defaultVoice: string;
  params: ModelParam[];
  loaded: boolean;
}

/** "<modelId>:<voiceId>", for example "kokoro:af_heart" or "kartoffel-nano:m10". */
export type VoiceRef = string;

export interface TtsRequest {
  text: string;
  /** Bare voice id, not a `VoiceRef`. */
  voice: string;
  speed: number;
  /** Missing → "kokoro". */
  model?: string;
  params?: Record<string, ParamValue>;
  /** Filled in by the main process from the settings. */
  pronunciations?: Pronunciation[];
}

export interface TtsResult {
  id: string;
  wavPath: string;
  durationMs: number;
  sampleCount: number;
  voice: string;
  textPreview: string;
}

export interface TtsProgress {
  chunkIndex: number;
  totalChunks: number;
}

export interface VoiceInfo {
  id: string;
  model: string;
  name: string;
  language: string;
  languageName: string;
  gender?: 'Female' | 'Male';
  quality?: 'A' | 'B';
  description?: string;
  recommended?: boolean;
}

export interface HealthResponse {
  status: 'ok' | 'loading';
  /** Refers to the default model (Kokoro). */
  model_loaded: boolean;
  voice_count: number;
  uptime_seconds: number;
  models: { id: string; loaded: boolean; voice_count: number }[];
}

/** UTF-16 offsets into the item's text, `end` exclusive. */
export interface TextRange {
  start: number;
  end: number;
}

/** One spoken sentence. Times are seconds in the saved WAV, gaps included. */
export interface Segment extends TextRange {
  t0: number;
  t1: number;
}

export interface Pronunciation {
  from: string;
  to: string;
}

/** A saved Kokoro voice mix; its `VoiceRef` is `kokoro:${expression}`. */
export interface VoiceBlend {
  name: string;
  /** For example "af_heart*0.6+bf_emma*0.4". */
  expression: string;
}

export type ShortcutAction =
  | 'speakClipboard'
  | 'speakSelection'
  | 'togglePlayback'
  | 'stop';

/** `off`: no shortcut set. `failed`: macOS refused it, usually because it is taken. */
export type ShortcutStatus = Record<ShortcutAction, 'off' | 'ok' | 'failed'>;

export interface AppSettings {
  port: number;
  outputDir: string;
  defaultVoice: VoiceRef;
  defaultSpeed: number;
  launchOnLogin: boolean;
  autoStartServer: boolean;
  /** Electron accelerators; `''` means no shortcut. */
  shortcuts: Record<ShortcutAction, string>;
  pronunciations: Pronunciation[];
  voiceBlends: VoiceBlend[];
}

/** Rate assumed for history items written before `sampleRate` was recorded. */
export const DEFAULT_SAMPLE_RATE = 24000;

export interface HistoryItem {
  /** UUID v4 generated when the entry is persisted. */
  id: string;
  /** ISO-8601 timestamp of creation. */
  createdAt: string;
  /** Full input text that was synthesized. */
  text: string;
  /** Voice ID used for synthesis. */
  voice: string;
  /** Playback speed used (0.5..2.0). */
  speed: number;
  /** Raw WAV sample count (mono, at `sampleRate`). */
  sampleCount: number;
  /** Wall-clock duration the server took to synthesize. */
  durationMs: number;
  /** Filename (not path) of the WAV inside the history dir. */
  wavFilename: string;
  /** First 120 chars of `text`, used for list rendering. */
  previewText: string;
  /**
   * Set to `true` when the WAV was assembled from a streaming generation that
   * was aborted before completion. Missing / `false` → fully-rendered.
   */
  partial?: boolean;
  /** Missing → "kokoro". */
  model?: string;
  /** Missing → `DEFAULT_SAMPLE_RATE`. */
  sampleRate?: number;
  params?: Record<string, ParamValue>;
  /** Missing on items saved before timings existed or when none were available. */
  segments?: Segment[];
}

/** Result of a successful `tts:generate` IPC call. */
export interface TtsGenerateResult {
  ok: true;
  item: HistoryItem;
  wavPath: string;
}

/** Per-chunk progress event pushed on `on:tts-progress`. */
export interface TtsProgressEvent {
  phase: 'start' | 'chunk' | 'done';
  /** Total input length (characters) — set on 'start'. */
  textLength?: number;
  /** Current chunk index (0-based) — set on 'chunk'. */
  chunkIndex?: number;
  /** Total chunk count — set on 'chunk'. */
  totalChunks?: number;
  /** Resulting history item id — set on 'done'. */
  itemId?: string;
}

// --- Streaming TTS events (new `/tts/stream` path) -------------------------

/**
 * Per-chunk frame pushed on `on:tts-chunk`. `pcm` is the raw Float32
 * little-endian byte payload (length is always a multiple of 4 — i.e.
 * `pcm.byteLength / 4` == sample count). The renderer constructs a
 * Float32Array view via `new Float32Array(pcm.buffer, pcm.byteOffset,
 * pcm.byteLength / 4)` for zero-copy playback scheduling.
 */
export interface TtsChunkEvent {
  requestId: string;
  chunkIndex: number;
  totalChunks: number;
  sampleRate: number;
  pcm: Uint8Array;
  /** The sentences of this chunk. */
  segments?: Segment[];
}

/**
 * Emitted on `on:tts-done` when a streaming generation finishes (either
 * because the sidecar reached EOF, or because the stream was stopped or broke
 * after at least one chunk had arrived). `partial: true` indicates the latter.
 */
export interface TtsDoneEvent {
  requestId: string;
  item: HistoryItem;
  wavPath: string;
  partial: boolean;
  /** Set when a failure cut the speech short, not the user: `item` is what was
   * made before it. No `on:tts-error` follows. */
  error?: { code: string; message: string };
}

/**
 * Emitted on `on:tts-error` for fetch errors or for aborts that happened
 * before any chunk arrived (so no history entry is written).
 */
export interface TtsErrorEvent {
  requestId: string;
  code: string;
  message: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  msg: string;
  event?: string;
  message?: string;
  [key: string]: unknown;
}

export interface IpcError {
  error: string;
  message?: string;
  phase?: string;
  /** Name of the file it is about, when the user chose it in a dialog of main. */
  fileName?: string;
}

// --- IPC success-shape types -----------------------------------------------
//
// Failure across every IPC channel uses the canonical `IpcError` shape
// above. Success shapes are channel-specific; the named interfaces below
// are the source of truth for both `electron/preload.ts` and
// `src/lib/ipc.ts` so the renderer can branch via `isIpcError(res)`.

/** `tts:abort` success — the abort RPC always succeeds at the IPC layer. */
export interface TtsAbortResult {
  ok: true;
  /** True when the requestId no longer mapped to a live AbortController. */
  alreadyDone?: boolean;
}

/** `history:get` success. */
export interface HistoryGetResult {
  item: HistoryItem;
  wavPath: string;
}

/** `history:read-wav` success. `bytes` is the raw WAV byte payload. */
export interface HistoryReadWavResult {
  ok: true;
  bytes: Uint8Array;
}

/** `tts:preview` input. */
export interface TtsPreviewRequest {
  voiceRef: VoiceRef;
  /** Missing or blank → the sample sentence in the voice's language. */
  text?: string;
  params?: Record<string, ParamValue>;
}

/** `tts:preview` success. `bytes` is a complete WAV file. */
export interface TtsPreviewResult {
  ok: true;
  bytes: Uint8Array;
}

/** `dialog:confirm` input. */
export interface ConfirmOptions {
  message: string;
  detail?: string;
  confirmLabel: string;
  destructive?: boolean;
}

/** `dialog:choose` input: a question with more than one way to go on. */
export interface ChooseOptions {
  message: string;
  detail?: string;
  /** The first one is the default; Cancel is added. */
  buttons: string[];
}

/** `history:delete` success. `removed` is the in-memory delete result. */
export interface HistoryDeleteResult {
  ok: true;
  removed: boolean;
}

/** `history:save-wav` success. `canceled` is set when the user closed the OS save dialog. */
export interface HistorySaveWavResult {
  ok: true;
  /** Absolute path of the written file. Omitted when `canceled` is true. */
  savedPath?: string;
  /** True when the user dismissed the OS file picker. */
  canceled?: boolean;
}

/** `history:clear` success. */
export interface HistoryClearResult {
  ok: true;
}

/** `settings:choose-directory` success. Mutually exclusive with the cancel/error variants. */
export type SettingsChooseDirectoryResult =
  | { ok: true; path: string }
  | { ok: false; canceled: true };

/** `settings:open-path` success. */
export interface SettingsOpenPathResult {
  ok: true;
}

/** `logs:clear` and `window:show-main` success — bare ack. */
export interface OkResult {
  ok: true;
}

/** `app:open-url` success — bare ack (failure returns `IpcError`). */
export type AppOpenUrlResult = OkResult;

// --- Speak from anywhere ---------------------------------------------------

/** `speak:take` success (`null` when nothing is pending). */
export interface SpeakRequest {
  text: string;
  voice?: VoiceRef;
  speed?: number;
  source: 'clipboard' | 'selection' | 'url' | 'tray';
}

/** Payload for `on:player-command`. */
export interface PlayerCommand {
  command: 'toggle' | 'stop';
}

/** Payload for `on:speak-failed`. */
export interface SpeakFailure {
  code: string;
  message: string;
}

/** `integrations:info` success. */
export interface IntegrationsInfo {
  apiBaseUrl: string;
  cli: { installed: boolean; path?: string };
  /** Whether macOS granted the Accessibility permission. */
  accessibility: boolean;
}

/** `cli:install` success. */
export interface CliInstallResult {
  ok: true;
  path: string;
  /** False when the user still has to add the directory to their PATH. */
  onPath: boolean;
}

// --- Import and export -----------------------------------------------------

export interface ImportedChapter {
  title: string;
  /** Absolute path of the staged text file. */
  path: string;
  chars: number;
}

export interface ImportedBook {
  title: string;
  author?: string;
  chapters: ImportedChapter[];
  /** Sections the document lists but lacks, which were skipped; never empty. A
   * name can be ''. */
  missingSections?: string[];
}

/** `document:import` success. */
export type ImportResult =
  | { ok: true; book: ImportedBook }
  | { ok: true; canceled: true };

export interface BookMeta {
  title: string;
  author?: string;
  /** Absolute path of a JPEG or PNG. */
  cover?: string;
}

export type HistoryExportFormat = 'm4a' | 'flac' | 'srt' | 'vtt';
export type StudioExportFormat = 'wav' | 'm4a' | 'flac';

/** `studio:export` input. */
export interface StudioExportRequest {
  /** History item ids, in play order. */
  itemIds: string[];
  format: StudioExportFormat;
  title: string;
  gapMs: number;
}

/** `history:export` and `studio:export` success. */
export interface ExportResult {
  ok: true;
  savedPath?: string;
  /** True when the user dismissed the OS file picker. */
  canceled?: boolean;
}

/** Payload for `on:export-progress`. */
export interface ExportProgressEvent {
  /** 0 to 1. */
  fraction: number;
}

// --- IPC channel names -----------------------------------------------------

export const IPC = {
  // Supervisor
  SUPERVISOR_START: 'supervisor:start',
  SUPERVISOR_STOP: 'supervisor:stop',
  SUPERVISOR_RESTART: 'supervisor:restart',
  SUPERVISOR_STATUS: 'supervisor:status',
  SUPERVISOR_START_ON_FREE_PORT: 'supervisor:start-on-free-port',

  // TTS
  TTS_GENERATE: 'tts:generate',
  TTS_GENERATE_STREAM: 'tts:generate-stream',
  TTS_ABORT: 'tts:abort',
  TTS_VOICES: 'tts:voices',
  TTS_MODELS: 'tts:models',
  TTS_PREVIEW: 'tts:preview',

  // History
  HISTORY_LIST: 'history:list',
  HISTORY_GET: 'history:get',
  HISTORY_DELETE: 'history:delete',
  HISTORY_SAVE_WAV: 'history:save-wav',
  HISTORY_READ_WAV: 'history:read-wav',
  HISTORY_CLEAR: 'history:clear',
  HISTORY_EXPORT: 'history:export',

  // Studio / export
  STUDIO_EXPORT: 'studio:export',
  EXPORT_CANCEL: 'export:cancel',

  // Document import
  DOCUMENT_IMPORT: 'document:import',
  DIALOG_CHOOSE_COVER: 'dialog:choose-cover',

  // Speak from anywhere
  SPEAK_TAKE: 'speak:take',
  SHORTCUTS_STATUS: 'shortcuts:status',
  SHORTCUTS_SET_RECORDING: 'shortcuts:set-recording',
  INTEGRATIONS_INFO: 'integrations:info',
  CLI_INSTALL: 'cli:install',
  PERMISSIONS_ACCESSIBILITY: 'permissions:accessibility',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_GET_ALL: 'settings:get-all',
  SETTINGS_CHOOSE_DIRECTORY: 'settings:choose-directory',
  SETTINGS_OPEN_PATH: 'settings:open-path',

  // Audiobook (batch text-files → numbered WAVs)
  AUDIOBOOK_CHOOSE_FILES: 'audiobook:choose-files',
  AUDIOBOOK_START: 'audiobook:start',
  AUDIOBOOK_CANCEL: 'audiobook:cancel',
  AUDIOBOOK_GET_STATE: 'audiobook:get-state',

  // Logs
  LOGS_RECENT: 'logs:recent',
  LOGS_CLEAR: 'logs:clear',
  LOGS_REVEAL: 'logs:reveal',

  // Window / App
  WINDOW_SHOW_MAIN: 'window:show-main',
  MENU_SET_STATE: 'menu:set-state',
  APP_GET_VERSION: 'app:get-version',
  APP_OPEN_URL: 'app:open-url',
  APP_OPEN_NOTICES: 'app:open-notices',
  DIALOG_CONFIRM: 'dialog:confirm',
  DIALOG_CHOOSE: 'dialog:choose',
  FILE_REVEAL: 'file:reveal',

  // Events (M → R)
  ON_SERVER_STATUS: 'on:server-status',
  ON_LOG_LINE: 'on:log-line',
  ON_SETTINGS_CHANGED: 'on:settings-changed',
  ON_TTS_PROGRESS: 'on:tts-progress',
  ON_TTS_CHUNK: 'on:tts-chunk',
  ON_TTS_DONE: 'on:tts-done',
  ON_TTS_ERROR: 'on:tts-error',
  ON_AUDIOBOOK_PROGRESS: 'on:audiobook-progress',
  ON_NAVIGATE: 'on:navigate',
  ON_APPEARANCE_CHANGED: 'on:appearance-changed',
  ON_SPEAK: 'on:speak',
  ON_PLAYER_COMMAND: 'on:player-command',
  ON_SPEAK_FAILED: 'on:speak-failed',
  ON_EXPORT_PROGRESS: 'on:export-progress',
  ON_MENU_COMMAND: 'on:menu-command',
} as const;

/** Tabs the renderer knows about; used by the `on:navigate` push event. */
export type NavTab =
  | 'generate'
  | 'studio'
  | 'audiobook'
  | 'history'
  | 'logs'
  | 'settings';

/** One batch job: N text files → N numbered WAVs in `outDir`. */
export interface AudiobookJob {
  /** Absolute paths, already in play order (renderer sorts by basename). */
  files: string[];
  outDir: string;
  voice: string;
  speed: number;
  model?: string;
  params?: Record<string, ParamValue>;
  /** Chapter titles, parallel to `files`. */
  titles?: string[];
  /** Set → the finished files are also bound into one M4B. */
  book?: BookMeta;
  /** The files the user agreed to lose, as named by `AudiobookResult.replaces`. */
  replace?: string[];
}

export type AudiobookFileStatus =
  | 'waiting'
  | 'converting'
  | 'done'
  | 'skipped'
  | 'failed';

export interface AudiobookFileState {
  /** Absolute path of the source text file. */
  path: string;
  status: AudiobookFileStatus;
  /** Set when `failed`. */
  message?: string;
  /** Why the server refused the text, as in `IpcError.error`. */
  code?: string;
  /** Length of the text; 0 if it can't be read. */
  chars?: number;
  /** Length of the audio, set when `done`. */
  durationSeconds?: number;
}

/**
 * The current or most recent job, owned by the main process. A stopped job has
 * `running: false` and its unfinished files back at `waiting`.
 */
export interface AudiobookState {
  running: boolean;
  /** In job order. */
  files: AudiobookFileState[];
  outDir: string;
  voice: string;
  model: string;
  speed: number;
  params?: Record<string, ParamValue>;
  /** 0-based index of the file last worked on. */
  fileIndex: number;
  total: number;
  /** 0-based part last received; both unset unless that file is converting. */
  chunkIndex?: number;
  chunkTotal?: number;
  /** The server quit; the job goes on with this chapter when it is back. */
  waitingForServer?: boolean;
  /** Estimate for the chapters still to be spoken, once a few parts have arrived. */
  secondsLeft?: number;
  /** The job asked for a book; `book` is absent when that was stopped. */
  wantsBook?: boolean;
  /** Set once the files are done, when the job asked for a book. */
  book?: {
    status: 'encoding' | 'done' | 'error';
    path?: string;
    /** Why it failed, as in `IpcError.error`. */
    code?: string;
    message?: string;
  };
}

/**
 * Pushed on `on:audiobook-progress` for every change to the job, including a
 * last one with `state.running: false`. The other fields summarise `state`.
 */
export interface AudiobookProgressEvent {
  fileIndex: number;
  total: number;
  /** `waiting`: the job stopped before this file finished. */
  status: 'waiting' | 'running' | 'done' | 'skipped' | 'error';
  /** Basename of the source file this event refers to. */
  file: string;
  chunkIndex?: number;
  chunkTotal?: number;
  message?: string;
  /** Same object `audiobook:get-state` returns. */
  state: AudiobookState;
}

/** Terminal result of an `audiobook:start` invocation. */
export interface AudiobookResult {
  ok: true;
  cancelled?: boolean;
  /** Files that completed this run (excludes skipped). */
  written: number;
  skipped: number;
  /** Nothing was done: these files in the output folder hold something else and
   * would be replaced. Start again with them as `replace` to go ahead. */
  replaces?: string[];
}

/** Payload for the `on:navigate` event emitted by the main process (tray + app menu). */
export interface NavigatePayload {
  tab: NavTab;
  /** Optional hint for the view to scroll into a named section (e.g. Settings 'about'). */
  section?: string;
}

/** Payload for `on:appearance-changed`: the macOS accent and a text colour for it. */
export interface AppearanceInfo {
  /** `#rrggbb` */
  accent: string;
  onAccent: '#ffffff' | '#000000';
}

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

/** What the page tells the menu bar, so that it offers only what can be done. */
export interface MenuState {
  tab: NavTab;
  /** The view's own work, which ⌘. stops. */
  running: boolean;
  /** There is something for ⌘S: a recording, or in Studio a script. */
  canSave: boolean;
  /** A clip is in the player. */
  clip: boolean;
  playing: boolean;
  textShown: boolean;
  /** Studio runs and audiobooks: running, or over and not seen yet. */
  jobs: MenuJob[];
}

/** A line in the menu bar icon's menu; it opens `tab`. */
export interface MenuJob {
  tab: NavTab;
  text: string;
}

/** Payload of `on:menu-command`: a menu item that acts on the page. */
export type MenuCommand =
  | 'add-files'
  | 'import-book'
  | 'start'
  | 'stop'
  | 'save'
  | 'clear-logs'
  | 'show-text'
  | 'text-bigger'
  | 'text-smaller'
  | 'text-reset';
