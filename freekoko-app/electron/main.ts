import os from 'node:os';
import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  globalShortcut,
  nativeTheme,
  powerMonitor,
  screen,
  shell,
  systemPreferences,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import log from 'electron-log';

import { IPC } from '../shared/types';
import type {
  AppSettings,
  LogEntry,
  NavTab,
  NavigatePayload,
  ServerStatus,
} from '../shared/types';
import { HistoryStore } from './history/HistoryStore';
import { SidecarSupervisor } from './sidecar/SidecarSupervisor';
import { LogCapture } from './sidecar/LogCapture';
import { createSettingsStore, SettingsStore } from './store/SettingsStore';
import { TrayMenu } from './tray/TrayMenu';
import { finishStreams, registerIpcHandlers, unregisterIpcHandlers } from './ipc/handlers';
import { QuitFlow } from './quit';
import { confirmInterruption } from './runningWork';
import { SpeakFeature } from './speak/SpeakFeature';
import { readSelection } from './speak/speakSelection';
import { URL_SCHEME } from './speak/speakText';
import { appearanceFromAccent } from './appearance';
import { createCrashLoopGuard } from './crashLoopGuard';
import { isCompatibleSystem, platformErrorMessage } from './platform';
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  restoreWindowBounds,
} from './windowBounds';

app.setName('freekoko');

// A closed stdout/stderr pipe (launching terminal exited, `| head`, etc.)
// must never crash the app: without these handlers a console.log after the
// pipe closes raises EPIPE as an uncaught exception.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

// Enforce single instance — any second launch focuses the main window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// -----------------------------------------------------------------------
// State (initialized in app.whenReady)
// -----------------------------------------------------------------------
let mainWindow: BrowserWindow | null = null;
let mainWindowReady: Promise<void> = Promise.resolve();
let mainWindowLoaded: Promise<void> = Promise.resolve();
let isQuitting = false;
let tray: TrayMenu | null = null;
let supervisor: SidecarSupervisor | null = null;
let settings: SettingsStore | null = null;
let logCapture: LogCapture | null = null;
let speak: SpeakFeature | null = null;
/** `freekoko://` links that arrived during startup; null once it is done. */
let earlyUrls: string[] | null = [];

// macOS delivers the link that launched the app before `ready`.
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleUrl(url);
});

function handleUrl(url: string): void {
  if (earlyUrls) earlyUrls.push(url);
  else speak?.handleUrl(url);
}

// -----------------------------------------------------------------------
// Window factory
// -----------------------------------------------------------------------
export function getMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const w = new BrowserWindow({
    width: 960,
    height: 680,
    ...restoreWindowBounds(
      settings?.getWindowBounds(),
      (b) => screen.getDisplayMatching(b).workArea
    ),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Hotkeys, the tray and links play audio while the window is hidden.
      // Electron's default autoplay policy already allows that without a click.
      backgroundThrottling: false,
    },
  });
  mainWindow = w;
  mainWindowReady = new Promise((resolve) => {
    w.once('ready-to-show', () => resolve());
  });

  w.webContents.on('did-finish-load', sendAppearance);

  // The page that is recording a shortcut may go away before it says it is done.
  const endRecording = (): void => speak?.shortcuts.setRecording(false);
  w.on('hide', endRecording);
  w.webContents.on('did-finish-load', endRecording);
  w.webContents.on('render-process-gone', endRecording);

  // Closing only hides the window, so a dead renderer would stay dead.
  const mayReload = createCrashLoopGuard();
  w.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (isQuitting) return;
    log.error(`renderer gone (reason=${reason}, exitCode=${exitCode})`);
    if (!mayReload()) {
      log.error('renderer keeps crashing; not reloading it again');
      return;
    }
    // Deferred: Chromium is still tearing the old process down here.
    setImmediate(() => {
      if (!isQuitting && !w.isDestroyed()) w.webContents.reload();
    });
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  mainWindowLoaded = (
    devUrl
      ? w.loadURL(devUrl)
      : w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  ).catch((err) => log.error('renderer load failed:', err));

  let saveTimer: NodeJS.Timeout | undefined;
  const saveBounds = (): void => {
    clearTimeout(saveTimer);
    if (!w.isDestroyed()) settings?.setWindowBounds(w.getNormalBounds());
  };
  const scheduleSaveBounds = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 400);
  };
  w.on('resize', scheduleSaveBounds);
  w.on('move', scheduleSaveBounds);

  w.on('close', (event) => {
    saveBounds();
    if (isQuitting) return;
    event.preventDefault();
    if (w.isFullScreen()) {
      // Hiding a full-screen window leaves an empty black Space behind.
      w.once('leave-full-screen', () => w.hide());
      w.setFullScreen(false);
    } else {
      w.hide();
    }
  });
  w.on('closed', () => {
    mainWindow = null;
  });
  return w;
}

export function showMainWindow(): void {
  const w = getMainWindow();
  void mainWindowReady.then(() => {
    if (w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    app.focus({ steal: true });
  });
}

export function broadcastToRenderer(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    const wc: WebContents = w.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.send(channel, payload);
      } catch {
        /* ignore */
      }
    }
  }
}

function sendAppearance(): void {
  broadcastToRenderer(
    IPC.ON_APPEARANCE_CHANGED,
    appearanceFromAccent(systemPreferences.getAccentColor())
  );
}

// -----------------------------------------------------------------------
// Platform guard
// -----------------------------------------------------------------------
function ensurePlatformSupported(): boolean {
  const result = isCompatibleSystem(
    process.platform,
    process.arch,
    os.release()
  );
  if (result.ok) return true;
  const msg = platformErrorMessage(result);
  dialog.showErrorBox(msg.title, msg.detail);
  return false;
}

/**
 * Navigate the main window to a given tab (and optional section).
 * Broadcasts `on:navigate` — App.tsx listens via preload `onNavigate`.
 */
function navigate(payload: NavigatePayload): void {
  showMainWindow();
  // The window may just have been created; its renderer can't listen yet.
  void mainWindowLoaded.then(() =>
    broadcastToRenderer(IPC.ON_NAVIGATE, payload)
  );
}

const VIEWS: { label: string; tab: NavTab }[] = [
  { label: 'Generate', tab: 'generate' },
  { label: 'Studio', tab: 'studio' },
  { label: 'Audiobook', tab: 'audiobook' },
  { label: 'History', tab: 'history' },
  { label: 'Logs', tab: 'logs' },
  { label: 'Settings', tab: 'settings' },
];

/**
 * Build the app-level menu. Keeps it minimal:
 *   - freekoko  → About / Settings… / Hide / Quit
 *   - Edit      → Undo/Redo/standard text editing (needed for TextArea)
 *   - View      → the six views, Cmd+1 to Cmd+6
 *   - Window    → Minimize / Zoom / Close (hides)
 * The tray remains the primary control surface per ARCHITECTURE §3.8.
 */
function buildAppMenu(): Menu {
  const appName = app.getName() || 'freekoko';
  const template: MenuItemConstructorOptions[] = [
    {
      label: appName,
      submenu: [
        {
          label: `About ${appName}`,
          click: () => navigate({ tab: 'settings', section: 'about' }),
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'Command+,',
          click: () => navigate({ tab: 'settings' }),
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: VIEWS.map(({ label, tab }, i) => ({
        label,
        accelerator: `Command+${i + 1}`,
        click: () => navigate({ tab }),
      })),
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// -----------------------------------------------------------------------
// App lifecycle
// -----------------------------------------------------------------------
app.whenReady().then(async () => {
  // Hide from Dock — menubar-first.
  app.dock?.hide();
  nativeTheme.themeSource = 'system';
  nativeTheme.on('updated', sendAppearance);
  systemPreferences.subscribeNotification(
    'AppleColorPreferencesChangedNotification',
    sendAppearance
  );

  if (!ensurePlatformSupported()) {
    app.quit();
    return;
  }

  // Electron-log: rolling log files in app.getPath('logs').
  const logsDir = app.getPath('logs');
  log.transports.file.resolvePathFn = () =>
    path.join(logsDir, 'freekoko-main.log');
  log.transports.file.maxSize = 5 * 1024 * 1024; // 5MB
  log.initialize?.({ preload: true });

  // Settings
  settings = await createSettingsStore(app.getPath('userData'));
  settings.on('changed', (newSettings: AppSettings) => {
    broadcastToRenderer(IPC.ON_SETTINGS_CHANGED, newSettings);
  });

  // Launch-at-login wiring. Apply persisted value on startup so that
  // if the user toggled it off via System Settings, we re-sync; likewise,
  // forward subsequent changes.
  try {
    app.setLoginItemSettings({
      openAtLogin: !!settings.get('launchOnLogin'),
      path: process.execPath,
    });
  } catch (err) {
    log.warn('setLoginItemSettings (initial) failed:', err);
  }
  settings.on('changed', (s: AppSettings) => {
    try {
      app.setLoginItemSettings({
        openAtLogin: !!s.launchOnLogin,
        path: process.execPath,
      });
    } catch (err) {
      log.warn('setLoginItemSettings failed:', err);
    }
  });

  // Sidecar log capture
  const sidecarLogFile = path.join(logsDir, 'freekoko-sidecar.log');
  const sidecarLog = log.create?.({ logId: 'sidecar' }) ?? log;
  try {
    sidecarLog.transports.file.resolvePathFn = () => sidecarLogFile;
    sidecarLog.transports.file.maxSize = 5 * 1024 * 1024;
  } catch {
    /* electron-log API differences between versions; best-effort */
  }
  logCapture = new LogCapture({
    onEntry: (entry: LogEntry) => {
      broadcastToRenderer(IPC.ON_LOG_LINE, entry);
    },
    fileAppender: (line: string) => {
      try {
        sidecarLog.info(line);
      } catch {
        /* ignore */
      }
    },
  });

  // Supervisor
  supervisor = new SidecarSupervisor({
    port: settings.get('port'),
    isPackaged: app.isPackaged,
    rootDir: __dirname,
    resourcesPath: process.resourcesPath,
    logCapture,
    binary: process.env.FREEKOKO_SIDECAR_BIN || undefined,
  });
  supervisor.on('status', (status: ServerStatus) => {
    broadcastToRenderer(IPC.ON_SERVER_STATUS, status);
    tray?.render(status);
  });

  // Settings → supervisor port sync; applies on the next start.
  settings.on('changed', (newSettings: AppSettings) => {
    supervisor?.setPort(newSettings.port);
  });

  // Tray
  const trayResourcesDir = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', '..', 'resources', 'tray');
  tray = new TrayMenu(trayResourcesDir, {
    onStart: () => void supervisor?.start(),
    onStop: () => void supervisor?.stop({ graceful: true }),
    onRestart: () => void supervisor?.restart(),
    onRetry: () => void supervisor?.start(),
    onShowMain: showMainWindow,
    onSpeakClipboard: () => speak?.speakClipboard('tray'),
    onTogglePlayback: () => speak?.toggle(),
    onStopPlayback: () => speak?.stop(),
    onShowSettings: () => navigate({ tab: 'settings' }),
    onShowLogs: () => navigate({ tab: 'logs' }),
    onShowAbout: () => navigate({ tab: 'settings', section: 'about' }),
    onQuit: () => app.quit(),
  });
  tray.init();
  tray.render(supervisor.status());

  // App-level menu (macOS only — lives above the screen).
  Menu.setApplicationMenu(buildAppMenu());

  // Speaking without the window: shortcuts, tray and links
  speak = new SpeakFeature({
    supervisor,
    getWindow: getMainWindow,
    globalShortcut,
    readClipboard: () => clipboard.readText(),
    readSelection: () =>
      readSelection({
        clipboard,
        isTrusted: (prompt) => systemPreferences.isTrustedAccessibilityClient(prompt),
      }),
    sendPlayerCommand: (command) => broadcastToRenderer(IPC.ON_PLAYER_COMMAND, command),
    showFailure: (failure) => {
      tray?.setSpeakFailure(failure?.message ?? null);
      if (!failure) return;
      log.warn(`speak failed: ${failure.code}`);
      shell.beep();
      broadcastToRenderer(IPC.ON_SPEAK_FAILED, failure);
    },
  });

  // IPC
  registerIpcHandlers({
    supervisor,
    settings,
    logCapture,
    history: new HistoryStore(path.join(app.getPath('userData'), 'history')),
    showMainWindow,
    getMainWindow,
    speak,
    cliSource: path.join(
      app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources'),
      'cli',
      'freekoko'
    ),
  });

  speak.applySettings(settings.getAll());
  settings.on('changed', (s: AppSettings) => speak?.applySettings(s));

  // In development this would hand the links to the bare Electron binary.
  if (app.isPackaged) app.setAsDefaultProtocolClient(URL_SCHEME);

  // Auto-start server?
  if (settings.get('autoStartServer')) {
    supervisor.start().catch((err) => {
      log.error('auto-start failed:', err);
    });
  }

  const urls = earlyUrls ?? [];
  earlyUrls = null;
  urls.forEach(handleUrl);

  // Launched to speak a link: stay in the background, as when already running.
  if (urls.length > 0) return;

  if (
    process.env.FREEKOKO_SCREENSHOT_MODE === '1' ||
    !app.getLoginItemSettings().wasOpenedAtLogin
  ) {
    showMainWindow();
  }
});

// Second-instance: speak the link it was given, else focus existing window.
app.on('second-instance', (_event, argv) => {
  // How links arrive in development, where macOS doesn't know the scheme.
  const url = argv.find((arg) => arg.toLowerCase().startsWith(`${URL_SCHEME}://`));
  if (url) {
    handleUrl(url);
    return;
  }
  // Same gate as `activate`: a launch during startup is ignored.
  if (tray) showMainWindow();
});

// Menubar-first: do NOT quit when all windows close.
// Electron fires this event and normally quits on all platforms except
// macOS — returning without calling app.quit() keeps the tray alive.
app.on('window-all-closed', () => {
  // Intentionally empty.
});

const quitFlow = new QuitFlow({
  confirm: (signal) => confirmInterruption('quit', signal),
  onDecided: () => {
    isQuitting = true;
    speak?.service.cancel();
  },
  shutDown: async () => {
    try {
      // Before the server goes: what has been generated so far is saved.
      await finishStreams();
    } finally {
      await supervisor?.stop({ graceful: true });
      unregisterIpcHandlers();
    }
  },
  quit: () => app.quit(),
  onError: (err) => log.error('quitting:', err),
});
app.on('before-quit', (event) => quitFlow.beforeQuit(event));
void app.whenReady().then(() => {
  powerMonitor.on('shutdown', () => quitFlow.loggingOut());
  // `kill` and Ctrl-C quit like the menu does, so the sidecar is stopped, but
  // nobody may be there to answer a question. Not before `ready`: Chromium then
  // replaces these handlers with its own, which quit with the question.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => quitFlow.quitNow());
  }
});

app.on('activate', () => {
  // The tray exists once startup has loaded what the window needs.
  if (tray) showMainWindow();
});
