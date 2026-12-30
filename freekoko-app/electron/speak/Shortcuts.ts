import type { AppSettings, ShortcutAction, ShortcutStatus } from '../types';

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  isRegistered(accelerator: string): boolean;
}

/** Keeps the system-wide shortcuts in step with the settings. */
export class Shortcuts {
  private wanted: Partial<AppSettings['shortcuts']> = {};
  private registered: string[] = [];
  private recording = false;
  private result: ShortcutStatus = {
    speakClipboard: 'off',
    speakSelection: 'off',
    togglePlayback: 'off',
    stop: 'off',
  };

  constructor(
    private globalShortcut: GlobalShortcutLike,
    private actions: Record<ShortcutAction, () => void>
  ) {}

  /** Call with every settings change; does nothing unless a shortcut changed. */
  apply(shortcuts: AppSettings['shortcuts']): void {
    if (JSON.stringify(shortcuts) === JSON.stringify(this.wanted)) return;
    this.wanted = { ...shortcuts };
    if (!this.recording) this.register();
  }

  /** While the user records a shortcut, the current ones must not fire. */
  setRecording(recording: boolean): void {
    if (recording === this.recording) return;
    this.recording = recording;
    if (recording) this.unregister();
    else this.register();
  }

  /** As of the last registration, so recording does not show as a failure. */
  status(): ShortcutStatus {
    return { ...this.result };
  }

  private register(): void {
    this.unregister();
    for (const action of Object.keys(this.result) as ShortcutAction[]) {
      const accelerator = this.wanted[action];
      if (!accelerator) {
        this.result[action] = 'off';
        continue;
      }
      try {
        this.globalShortcut.register(accelerator, this.actions[action]);
      } catch {
        /* not an accelerator Electron knows */
        this.result[action] = 'failed';
        continue;
      }
      const ok = this.globalShortcut.isRegistered(accelerator);
      this.result[action] = ok ? 'ok' : 'failed';
      if (ok) this.registered.push(accelerator);
    }
  }

  private unregister(): void {
    for (const accelerator of this.registered) this.globalShortcut.unregister(accelerator);
    this.registered = [];
  }
}
