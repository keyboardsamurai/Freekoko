import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  type WebContents,
} from 'electron';

import { IPC } from '../shared/types';
import type {
  AppSettings,
  LogEntry,
  MenuCommand,
  MenuState,
  NavigatePayload,
  ServerStatus,
} from '../shared/types';
import { HistoryStore } from './history/HistoryStore';
import { SidecarSupervisor } from './sidecar/SidecarSupervisor';
import { LogCapture, logsViewTransport } from './sidecar/LogCapture';
import { createSettingsStore, SettingsStore } from './store/SettingsStore';
import { TrayMenu } from './tray/TrayMenu';
import {
  finishStreams,
  registerIpcHandlers,
  restartServer,
  stopServer,
  unregisterIpcHandlers,
  startOnFreePort,
} from './ipc/handlers';
import log from './log';
import { ask, closeQuestions } from './question';
import { QuitFlow } from './quit';
import { confirmInterruption } from './runningWork';
import { SpeakFeature } from './speak/SpeakFeature';
import { readSelection } from './speak/speakSelection';
import { URL_SCHEME } from './speak/speakText';
import { appearanceFromAccent } from './appearance';
import { INITIAL_MENU_STATE, buildAppMenu } from './appMenu';
import { buildContextMenu } from './contextMenu';
import { DockIcon } from './dockIcon';
import { createCrashLoopGuard } from './crashLoopGuard';
import { isCompatibleSystem, platformErrorMessage } from './platform';
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  restoreWindowBounds,
} from './windowBounds';

const WINDOW_READY_MS = 5_000;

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
/** A native panel or question is attached to the window. */
let sheetOpen = false;
/** Set while the first close is being explained; aborting closes that message. */
let explaining: AbortController | null = null;
const dockIcon = new DockIcon(app.dock);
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
    if (explaining) return;
    void explainClosing().then((goOn) => {
      if (goOn) closeToMenuBar();
    });
  });

  /** The first time, says that the app goes on without its window. False if the
   * user quit instead: the window then stays for the question that may follow. */
  const explainClosing = async (): Promise<boolean> => {
    if (!settings || settings.getCloseExplained() || !w.isVisible()) return true;
    const { signal } = (explaining = new AbortController());
    try {
      await ask(async () => w, {
        message: 'freekoko keeps running in the menu bar.',
        detail:
          'Speech and conversions go on. To open the window again or to quit, click the freekoko icon at the top of the screen.',
        buttons: ['OK'],
        cancelId: 0,
        signal,
      });
      if (!signal.aborted) settings.setCloseExplained();
    } catch (err) {
      log.error('explaining the menu bar:', err);
    } finally {
      explaining = null;
    }
    return !signal.aborted;
  };
  const closeToMenuBar = (): void => {
    if (isQuitting || w.isDestroyed()) return;
    const hide = (): void => {
      w.hide();
      dockIcon.hide();
    };
    if (w.isFullScreen()) {
      // Hiding a full-screen window leaves an empty black Space behind.
      w.once('leave-full-screen', hide);
      w.setFullScreen(false);
    } else {
      hide();
    }
  };

  w.on('sheet-begin', () => (sheetOpen = true));
  w.on('sheet-end', () => (sheetOpen = false));
  w.webContents.on('context-menu', (_event, params) => {
    const items = buildContextMenu(params, w.webContents);
    if (items.length === 0) return;
    Menu.buildFromTemplate(items).popup({
      window: w,
      // By default at the mouse, which may be elsewhere when a key opened it.
      ...(params.menuSourceType === 'keyboard' && { x: params.x, y: params.y }),
    });
  });
  w.on('closed', () => {
    mainWindow = null;
  });
  return w;
}

/** Resolves once the window is there to be seen, or with null if it is gone. */
export async function showMainWindow(): Promise<BrowserWindow | null> {
  const w = getMainWindow();
  // A page that fails to load must not keep a question from being asked.
  await Promise.race([mainWindowReady, sleep(WINDOW_READY_MS)]);
  if (w.isDestroyed()) return null;
  dockIcon.show();
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
  app.focus({ steal: true });
  return w;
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
  void showMainWindow();
  // The window may just have been created; its renderer can't listen yet.
  void mainWindowLoaded.then(() =>
    broadcastToRenderer(IPC.ON_NAVIGATE, payload)
  );
}

/** Hands a menu command to the page, unless a panel or question covers it. */
function sendMenuCommand(command: MenuCommand): void {
  if (sheetOpen) return;
  void showMainWindow();
  void mainWindowLoaded.then(() => broadcastToRenderer(IPC.ON_MENU_COMMAND, command));
}

let shownMenu = '';
function setMenuState(state: MenuState): void {
  tray?.setPage(state);
  // Replacing the menu closes one that is open; jobs are not in this one.
  const shown = JSON.stringify({ ...state, jobs: [] });
  if (shown === shownMenu) return;
  shownMenu = shown;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildAppMenu(app.getName(), state, {
        navigate,
        command: sendMenuCommand,
        speakClipboard: () => speak?.speakClipboard('tray'),
        togglePlayback: () => speak?.toggle(),
        stopSpeaking: () => speak?.stop(),
        openUrl: (url) =>
          void shell.openExternal(url).catch((err) => log.error('opening the browser:', err)),
      })
    )
  );
}

// -----------------------------------------------------------------------
// App lifecycle
// -----------------------------------------------------------------------
app.whenReady().then(async () => {
  // Menubar-first: the Dock icon comes with the window.
  dockIcon.hide();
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

  // macOS owns the login item: it is read from there and written on a click only.
  settings.loginItem = {
    get: () => app.getLoginItemSettings().openAtLogin,
    set: (openAtLogin) => app.setLoginItemSettings({ openAtLogin }),
  };
  // It may have been changed in System Settings, which the window can't notice.
  let launchOnLogin = settings.get('launchOnLogin');
  app.on('browser-window-focus', () => {
    const all = settings?.getAll();
    if (!all || all.launchOnLogin === launchOnLogin) return;
    launchOnLogin = all.launchOnLogin;
    broadcastToRenderer(IPC.ON_SETTINGS_CHANGED, all);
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

  log.transports.logsView = logsViewTransport(logCapture);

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
    // Whatever kept it from speaking, it is past.
    if (status.state === 'running') tray?.setSpeakFailure(null);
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
    onStop: () => void (supervisor && stopServer({ supervisor, showMainWindow })),
    onRestart: () => void (supervisor && restartServer({ supervisor, showMainWindow })),
    onUseAnotherPort: () => void (supervisor && settings && startOnFreePort({ supervisor, settings })),
    onRetry: () => void supervisor?.start(),
    onShowMain: () => void showMainWindow(),
    onShowJob: (tab) => navigate({ tab }),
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

  // The menu bar; the page reports once it has loaded.
  setMenuState(INITIAL_MENU_STATE);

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
    setMenuState,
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
    void showMainWindow();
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
  if (tray) void showMainWindow();
});

// Menubar-first: do NOT quit when all windows close.
// Electron fires this event and normally quits on all platforms except
// macOS — returning without calling app.quit() keeps the tray alive.
app.on('window-all-closed', () => {
  // Intentionally empty.
});

const quitFlow = new QuitFlow({
  confirm: (signal) => confirmInterruption('quit', showMainWindow, signal),
  onDecided: () => {
    isQuitting = true;
    // The question to stop the server may still be open.
    closeQuestions();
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
app.on('before-quit', (event) => {
  explaining?.abort();
  quitFlow.beforeQuit(event);
});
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
  if (tray) void showMainWindow();
});
