export interface QuitDeps {
  /** Asks if work is running; aborting the signal closes the question. */
  confirm: (signal: AbortSignal) => Promise<boolean>;
  /** Quitting is decided: windows may close for real from now on. */
  onDecided: () => void;
  /** Saves and stops what is running. */
  shutDown: () => Promise<void>;
  /** `app.quit()`: comes back through `beforeQuit`. */
  quit: () => void;
  onError: (err: unknown) => void;
}

/** A logout that another app stopped must not silence the question for good. */
const LOGOUT_MS = 60_000;

/** The way from "Quit" to the end of the app. */
export class QuitFlow {
  private state: 'idle' | 'asking' | 'closing' | 'closed' = 'idle';
  private question = new AbortController();
  private silentUntil = 0;

  constructor(private deps: QuitDeps) {}

  /** For `before-quit`. */
  beforeQuit(event: { preventDefault: () => void }): void {
    if (this.state === 'closed') return;
    event.preventDefault();
    const silent = Date.now() < this.silentUntil;
    if (silent && this.state !== 'closing') void this.close();
    else if (this.state === 'idle') void this.ask();
  }

  /** The Mac is logging out or shutting down, which a question would hold up. */
  loggingOut(): void {
    this.silentUntil = Date.now() + LOGOUT_MS;
    this.question.abort();
  }

  /** Quits without a question, for a signal. */
  quitNow(): void {
    this.silentUntil = Infinity;
    this.deps.quit();
  }

  private async ask(): Promise<void> {
    this.state = 'asking';
    this.question = new AbortController();
    let ok = true;
    try {
      ok = await this.deps.confirm(this.question.signal);
    } catch (err) {
      // An app that can't show its question must still be able to quit.
      this.deps.onError(err);
    }
    // A logout or signal may have gone ahead in the meantime.
    if (this.state !== 'asking') return;
    if (ok) await this.close();
    else this.state = 'idle';
  }

  private async close(): Promise<void> {
    this.state = 'closing';
    this.question.abort();
    this.deps.onDecided();
    try {
      await this.deps.shutDown();
    } catch (err) {
      this.deps.onError(err);
    }
    this.state = 'closed';
    setImmediate(() => this.deps.quit());
  }
}
