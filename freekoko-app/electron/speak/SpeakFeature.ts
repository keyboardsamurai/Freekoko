import type { AppSettings, PlayerCommand, SpeakFailure, SpeakRequest } from '../types';
import { Shortcuts, type GlobalShortcutLike } from './Shortcuts';
import { SpeakService, type SpeakServiceDeps } from './SpeakService';
import { parseSpeakUrl } from './speakText';
import type { readSelection } from './speakSelection';

export interface SpeakFeatureDeps
  extends Pick<SpeakServiceDeps, 'supervisor' | 'getWindow'> {
  globalShortcut: GlobalShortcutLike;
  readClipboard: () => string;
  readSelection: () => ReturnType<typeof readSelection>;
  /** Reaches the renderer only if there is one: commands never create a window. */
  sendPlayerCommand: (command: PlayerCommand) => void;
  /** Show the reason, or clear it with null. */
  showFailure: (failure: SpeakFailure | null) => void;
}

/** Everything that speaks without the window: shortcuts, tray and links. */
export class SpeakFeature {
  readonly service: SpeakService;
  readonly shortcuts: Shortcuts;
  /** Reading the selection takes a while, with the clipboard emptied. */
  private reading = false;
  /** Changes when a read that is still running is no longer wanted. */
  private readTicket = 0;

  constructor(private deps: SpeakFeatureDeps) {
    this.service = new SpeakService({
      supervisor: deps.supervisor,
      getWindow: deps.getWindow,
      onFailure: deps.showFailure,
      onTaken: () => deps.showFailure(null),
    });
    this.shortcuts = new Shortcuts(deps.globalShortcut, {
      speakClipboard: () => this.speakClipboard('clipboard'),
      speakSelection: () => void this.speakSelection(),
      togglePlayback: () => this.toggle(),
      stop: () => this.stop(),
    });
  }

  applySettings(settings: Pick<AppSettings, 'shortcuts'>): void {
    this.shortcuts.apply(settings.shortcuts);
  }

  speakClipboard(source: SpeakRequest['source']): void {
    if (this.reading) return;
    void this.service.request({ text: this.deps.readClipboard(), source });
  }

  async speakSelection(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    const ticket = this.readTicket;
    const result = await this.deps.readSelection().finally(() => (this.reading = false));
    if (!result || ticket !== this.readTicket) return;
    if ('failure' in result) this.deps.showFailure(result.failure);
    else await this.service.request({ text: result.text, source: 'selection' });
  }

  toggle(): void {
    this.deps.sendPlayerCommand({ command: 'toggle' });
  }

  stop(): void {
    this.readTicket++;
    this.service.cancel();
    this.deps.sendPlayerCommand({ command: 'stop' });
  }

  handleUrl(url: string): void {
    const command = parseSpeakUrl(url);
    switch (command.kind) {
      case 'speak':
        this.readTicket++;
        return void this.service.request(command.request);
      case 'toggle':
        return this.toggle();
      case 'stop':
        return this.stop();
      case 'invalid':
        return this.deps.showFailure(command.failure);
    }
  }
}
