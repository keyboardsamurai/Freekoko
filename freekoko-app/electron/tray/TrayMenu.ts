import path from 'node:path';
import fs from 'node:fs';
import {
  Menu,
  Tray,
  nativeImage,
  type MenuItemConstructorOptions,
} from 'electron';

import type { MenuState, NavTab, ServerState, ServerStatus } from '../types';

/** What the menu needs to know about the page. */
export type TrayPage = Pick<MenuState, 'clip' | 'jobs'>;

export interface TrayMenuHandlers {
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onRetry: () => void;
  onUseAnotherPort: () => void;
  onShowMain: () => void;
  onShowJob: (tab: NavTab) => void;
  onSpeakClipboard: () => void;
  onTogglePlayback: () => void;
  onStopPlayback: () => void;
  onShowSettings: () => void;
  onShowLogs: () => void;
  onShowAbout: () => void;
  onQuit: () => void;
}

function headerLabel({ state, port, gaveUp }: ServerStatus): string {
  const labels: Record<ServerState, string> = {
    idle: 'Server stopped',
    starting: 'Server starting…',
    running: `Server running on port ${port}`,
    stopping: 'Server stopping…',
    crashed: gaveUp ? 'Server keeps quitting' : 'Server quit, restarting…',
    port_in_use: `Port ${port} is used by another app`,
    error: "Server couldn't start",
  };
  return labels[state];
}

export const trayTooltip = (status: ServerStatus): string => `freekoko: ${headerLabel(status)}`;

function serverItems(
  { state, gaveUp }: ServerStatus,
  handlers: TrayMenuHandlers
): MenuItemConstructorOptions[] {
  const stop = { label: 'Stop Server', click: () => handlers.onStop() };
  const restart = { label: 'Restart Server', click: () => handlers.onRestart() };
  switch (state) {
    case 'idle':
    case 'error':
      return [{ label: 'Start Server', click: () => handlers.onStart() }];
    case 'crashed':
      return [gaveUp ? restart : stop];
    case 'running':
      return [stop, restart];
    case 'port_in_use':
      return [
        { label: 'Use Another Port', click: () => handlers.onUseAnotherPort() },
        { label: 'Try Again', click: () => handlers.onRetry() },
      ];
    default:
      return [];
  }
}

/**
 * Pure function that computes the tray context menu template for a given
 * status. Exposed so unit tests can verify it without a real Tray.
 * `speakFailure` says why the last request to speak something failed.
 */
export function buildTrayTemplate(
  status: ServerStatus,
  handlers: TrayMenuHandlers,
  speakFailure?: string | null,
  { clip, jobs }: TrayPage = { clip: false, jobs: [] }
): MenuItemConstructorOptions[] {
  // Speech can also be waiting for the server to come up; Stop cancels that.
  const waiting = status.state === 'starting' || (status.state === 'crashed' && !status.gaveUp);
  return [
    { label: headerLabel(status), enabled: false },
    ...(speakFailure
      ? [{ label: `Couldn't speak: ${speakFailure}`, enabled: false }]
      : []),
    ...jobs.map(({ tab, text }) => ({ label: text, click: () => handlers.onShowJob(tab) })),
    { type: 'separator' },
    { label: 'Open freekoko', click: () => handlers.onShowMain() },
    ...serverItems(status, handlers),
    { type: 'separator' },
    { label: 'Speak Clipboard', click: () => handlers.onSpeakClipboard() },
    { label: 'Pause/Resume', enabled: clip, click: () => handlers.onTogglePlayback() },
    { label: 'Stop Speaking', enabled: clip || waiting, click: () => handlers.onStopPlayback() },
    { type: 'separator' },
    { label: 'Logs', click: () => handlers.onShowLogs() },
    {
      label: 'Settings…',
      accelerator: 'Command+,',
      click: () => handlers.onShowSettings(),
    },
    { type: 'separator' },
    { label: 'About freekoko', click: () => handlers.onShowAbout() },
    {
      label: 'Quit freekoko',
      accelerator: 'Command+Q',
      click: () => handlers.onQuit(),
    },
  ];
}

export class TrayMenu {
  private tray: Tray | null = null;
  private lastStatus: ServerStatus | null = null;
  private speakFailure: string | null = null;
  private page: TrayPage | undefined;
  private resourcesDir: string;
  private handlers: TrayMenuHandlers;

  constructor(resourcesDir: string, handlers: TrayMenuHandlers) {
    this.resourcesDir = resourcesDir;
    this.handlers = handlers;
  }

  init(): void {
    const image = this.iconFor('idle');
    const tray = new Tray(image);
    // Menubar-only — never show the main window on single click.
    this.tray = tray;
    this.render({ state: 'idle', port: 5002 });
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  render(status: ServerStatus): void {
    if (!this.tray) return;
    this.lastStatus = status;
    this.tray.setImage(this.iconFor(status.state));
    this.tray.setToolTip(trayTooltip(status));
    const template = buildTrayTemplate(status, this.handlers, this.speakFailure, this.page);
    const menu = Menu.buildFromTemplate(template);
    this.tray.setContextMenu(menu);
  }

  /** Shows why speaking failed, or clears the line with null. */
  setSpeakFailure(message: string | null): void {
    if (message === this.speakFailure) return;
    this.speakFailure = message;
    if (this.lastStatus) this.render(this.lastStatus);
  }

  setPage({ clip, jobs }: TrayPage): void {
    const page = { clip, jobs };
    if (JSON.stringify(page) === JSON.stringify(this.page)) return;
    this.page = page;
    if (this.lastStatus) this.render(this.lastStatus);
  }

  // --- Build helpers -----------------------------------------------------

  private iconFor(state: ServerState): Electron.NativeImage {
    // Only three PNGs shipped today: idle / running / error.
    // starting borrows the idle glyph; stopping borrows running.
    const map: Record<ServerState, string> = {
      idle: 'tray-idle.png',
      starting: 'tray-idle.png',
      running: 'tray-running.png',
      stopping: 'tray-running.png',
      crashed: 'tray-error.png',
      port_in_use: 'tray-error.png',
      error: 'tray-error.png',
    };
    const file = map[state] ?? 'tray-idle.png';
    const p = path.join(this.resourcesDir, file);
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        // Template image so macOS inverts it correctly for dark/light menubar.
        img.setTemplateImage(true);
        return img;
      }
    } catch {
      /* fall through */
    }
    return nativeImage.createEmpty();
  }
}
