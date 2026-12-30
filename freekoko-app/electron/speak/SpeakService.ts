import type { ServerState, SpeakFailure, SpeakRequest } from '../types';
import { IPC } from '../types';
import type { SidecarSupervisor } from '../sidecar/SidecarSupervisor';
import { MAX_LOCAL_TEXT, MAX_URL_TEXT, cleanText } from './speakText';

const SERVER_TIMEOUT_MS = 90_000;
/** A renderer that has not asked by then has failed to load. */
const TAKE_TIMEOUT_MS = 30_000;

/** The part of `BrowserWindow` this needs. */
export interface SpeakWindow {
  webContents: {
    isCrashed(): boolean;
    reload(): void;
    send(channel: string): void;
  };
}

export interface SpeakServiceDeps {
  supervisor: Pick<SidecarSupervisor, 'status' | 'start' | 'gaveUp' | 'on' | 'off'>;
  /** Creates the window, hidden, when there is none. */
  getWindow: () => SpeakWindow;
  onFailure: (failure: SpeakFailure) => void;
  /** The renderer has picked a request up. */
  onTaken: () => void;
}

/**
 * Gets text from outside the window to the renderer, which owns the only
 * player. The renderer pulls the request with `speak:take`, on `on:speak` and
 * once on mount, so a page that is still loading can't miss it.
 */
export class SpeakService {
  private pending: SpeakRequest | null = null;
  /** Identifies the newest request; older ones still waiting give up. */
  private ticket = 0;
  private takeTimer: NodeJS.Timeout | undefined;
  private stopWaiting: (() => void) | undefined;

  constructor(private deps: SpeakServiceDeps) {}

  async request(req: SpeakRequest): Promise<void> {
    const cleaned = cleanText(req.text, req.source === 'url' ? MAX_URL_TEXT : MAX_LOCAL_TEXT);
    if ('failure' in cleaned) return this.deps.onFailure(cleaned.failure);

    this.cancel();
    const ticket = this.ticket;
    const failure = await this.ensureServer(ticket);
    if (ticket !== this.ticket) return;
    if (failure) return this.deps.onFailure(failure);

    this.pending = { ...req, text: cleaned.text };
    this.takeTimer = setTimeout(() => {
      this.cancel();
      this.deps.onFailure({
        code: 'window_unavailable',
        message: 'The freekoko window did not respond.',
      });
    }, TAKE_TIMEOUT_MS);
    this.takeTimer.unref?.();

    const { webContents } = this.deps.getWindow();
    // A reloaded page asks on mount.
    if (webContents.isCrashed()) webContents.reload();
    else webContents.send(IPC.ON_SPEAK);
  }

  take(): SpeakRequest | null {
    const request = this.pending;
    if (request) {
      this.clearPending();
      this.deps.onTaken();
    }
    return request;
  }

  /** Drops the request that is waiting for the server or the renderer. */
  cancel(): void {
    this.ticket++;
    this.stopWaiting?.();
    this.clearPending();
  }

  private clearPending(): void {
    clearTimeout(this.takeTimer);
    this.pending = null;
  }

  /** Resolves once the server runs or `cancel` is called (null), or with the reason it doesn't. */
  private async ensureServer(ticket: number): Promise<SpeakFailure | null> {
    const { supervisor } = this.deps;
    if (['idle', 'crashed', 'error'].includes(supervisor.status().state)) {
      try {
        await supervisor.start();
      } catch {
        /* the state says so */
      }
    }
    if (ticket !== this.ticket) return null;
    return new Promise((resolve) => {
      const finish = (failure: SpeakFailure | null): void => {
        clearTimeout(timer);
        this.stopWaiting = undefined;
        supervisor.off('status', check);
        resolve(failure);
      };
      const check = (): void => {
        const { state, port } = supervisor.status();
        if (state === 'running') finish(null);
        // `crashed` is not final while the supervisor still restarts it.
        else if (state === 'crashed' ? supervisor.gaveUp : state !== 'starting') {
          finish(serverFailure(state, port));
        }
      };
      const timer = setTimeout(
        () =>
          finish({
            code: 'server_timeout',
            message: 'The speech server took too long to start.',
          }),
        SERVER_TIMEOUT_MS
      );
      timer.unref?.();
      this.stopWaiting = () => finish(null);
      supervisor.on('status', check);
      check();
    });
  }
}

function serverFailure(state: ServerState, port: number): SpeakFailure {
  return {
    code: state === 'port_in_use' ? 'port_in_use' : 'server_not_running',
    message:
      state === 'port_in_use'
        ? `Port ${port} is in use by another app.`
        : state === 'error'
          ? "The speech server couldn't start."
          : state === 'crashed'
            ? 'The speech server keeps crashing. See Logs.'
            : 'The speech server is stopping.',
  };
}
