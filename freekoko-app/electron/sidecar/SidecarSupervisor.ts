import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

import type { ServerState, ServerStatus } from '../types';
import { fetchHealth } from './SidecarClient';
import { LogCapture } from './LogCapture';
import { probePort } from './port';

const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_INITIAL_INTERVAL_MS = 250;
const HEALTH_MAX_INTERVAL_MS = 2_000;
const STOP_GRACE_MS = 5_000;
const BACKOFFS = [500, 1000, 2000, 5000, 10_000] as const;
const RESTART_WINDOW_MS = 60_000;
const MAX_RESTARTS = 5;
const WATCH_INTERVAL_MS = 5_000;
/** Sooner once a connection was refused. */
const WATCH_RETRY_MS = 1_000;
const MAX_REFUSALS = 3;
/** Servers ended for refusing connections, none of which ran for RESTART_WINDOW_MS. */
const MAX_UNREACHABLE = 3;
/**
 * The line the server ends with when its port is taken, as ArgumentParser
 * prints the error: "Error: bind(…): Address already in use) (errno: 48)".
 */
const BIND_FAILURE = /^Error: bind\(.*\(errno: 48\)$/;

const hasExited = ({ exitCode, signalCode }: ChildProcess): boolean =>
  exitCode != null || signalCode != null;

export interface SupervisorOptions {
  /** Absolute path to the sidecar binary. If not supplied, resolved at start(). */
  binary?: string;
  /** Absolute path to the kokoro resources dir. If not supplied, resolved at start(). */
  resourcesDir?: string;
  /** TCP port for the sidecar HTTP server. Default 5002. */
  port?: number;
  /** Access to packaged flag (Electron `app.isPackaged`) — injected for testability. */
  isPackaged?: boolean;
  /** Override root dir for dev binary resolution (normally __dirname of main). */
  rootDir?: string;
  /** process.resourcesPath at runtime (only used when isPackaged). */
  resourcesPath?: string;
  /** Injected spawn (tests). Must match node:child_process spawn signature. */
  spawner?: typeof spawn;
  /** Log forwarding hook. */
  onLogEntry?: LogCapture['emit'] extends (...args: unknown[]) => unknown
    ? (entry: ReturnType<LogCapture['recent']>[number]) => void
    : never;
  /** LogCapture instance shared with the IPC logs:* handlers. */
  logCapture?: LogCapture;
}

export interface StopOptions {
  graceful?: boolean;
}

/**
 * Manages the lifecycle of the Swift freekoko-sidecar binary:
 * spawn, health polling, restart-with-backoff, graceful shutdown,
 * orphan cleanup on Electron exit.
 */
export class SidecarSupervisor extends EventEmitter {
  private state: ServerState = 'idle';
  /** What the sidecar was last started on, so what requests must use. */
  private port: number;
  /** What the next start() uses. */
  private configuredPort: number;
  private child: ChildProcess | null = null;
  private intentionalStop = false;
  private restartTimes: number[] = [];
  /** Counted apart: these restarts are too slow for the window of `restartTimes`. */
  private unreachable = 0;
  private stableTimer: NodeJS.Timeout | undefined;
  /** Counts `stop` calls, so that `restart` notices a later one. */
  private stops = 0;
  private startedAt: Date | null = null;
  private errorMessage: string | undefined;
  private healthPollTimer: NodeJS.Timeout | null = null;
  /** Resolver for the poll loop's current sleep — invoked on cancel so the
   *  awaiting async frame settles instead of being stranded forever. */
  private healthPollWake: (() => void) | null = null;
  private running = false;
  private restartTimer: NodeJS.Timeout | undefined;
  /** `crashed` for good: no restart is scheduled. */
  gaveUp = false;

  readonly logCapture: LogCapture;
  private spawner: typeof spawn;
  private binaryOverride?: string;
  private resourcesOverride?: string;
  private isPackaged: boolean;
  private rootDir: string;
  private resourcesPath: string;

  constructor(opts: SupervisorOptions = {}) {
    super();
    this.port = this.configuredPort = opts.port ?? 5002;
    this.binaryOverride = opts.binary;
    this.resourcesOverride = opts.resourcesDir;
    this.isPackaged = opts.isPackaged ?? false;
    this.rootDir = opts.rootDir ?? process.cwd();
    this.resourcesPath = opts.resourcesPath ?? '';
    this.spawner = opts.spawner ?? spawn;
    this.logCapture = opts.logCapture ?? new LogCapture();

    // Orphan-kill: if the Electron main process dies without running
    // before-quit (e.g. kill -9), make a best-effort SIGKILL at exit.
    process.on('exit', () => {
      if (this.child && this.child.pid && !this.child.killed) {
        try {
          process.kill(this.child.pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    });
  }

  // --- Public API --------------------------------------------------------

  /**
   * Takes effect on the next start, which is now if only the port was in the
   * way: nothing is running that this would interrupt.
   */
  setPort(port: number): void {
    this.configuredPort = port;
    if (this.state === 'port_in_use' && port !== this.port) void this.start();
  }

  status(): ServerStatus {
    const uptimeSeconds = this.startedAt
      ? Math.max(0, Math.round((Date.now() - this.startedAt.getTime()) / 1000))
      : undefined;
    return {
      state: this.state,
      pid: this.child?.pid,
      port: this.port,
      errorMessage: this.errorMessage,
      startedAt: this.startedAt?.toISOString(),
      uptimeSeconds,
      gaveUp: this.gaveUp,
    };
  }

  async start(): Promise<ServerStatus> {
    if (this.state === 'starting' || this.state === 'running') {
      return this.status();
    }
    clearTimeout(this.restartTimer);
    this.intentionalStop = false;
    this.gaveUp = false;
    this.errorMessage = undefined;
    this.port = this.configuredPort;
    this.setState('starting');

    const binary = this.resolveBinary();
    const resourcesDir = this.resolveResourcesDir();

    if (!fs.existsSync(binary)) {
      this.fail('binary_not_found', `The speech server's program is missing: ${binary}`);
      return this.status();
    }
    // Resources dir is a soft warning: sidecar will emit its own error if missing,
    // and we want supervisor to still reach 'error' via health-probe timeout.

    const args = [
      '--port',
      String(this.port),
      '--resources-dir',
      resourcesDir,
      '--models-dir',
      this.resolveModelsDir(),
      '--log-json',
      // A killed app can't stop its child; the child has to notice.
      '--exit-with-parent',
    ];

    let child: ChildProcess;
    try {
      child = this.spawner(binary, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.fail('spawn_failed', (err as Error).message);
      return this.status();
    }
    this.child = child;
    this.startedAt = new Date();

    // Pipe stdout/stderr into LogCapture.
    if (child.stdout) this.logCapture.attachStream(child.stdout, 'stdout');
    if (child.stderr) this.logCapture.attachStream(child.stderr, 'stderr');

    // A child can only lose the port while it starts (R9). Later lines are about
    // requests, and what a client sends must never stop the server.
    let wasRunning = false;
    const portConflictListener = (entry: { event?: string; msg?: string }) => {
      if (wasRunning || (this.child ?? child) !== child) return;
      // The line can arrive after the exit it explains.
      if (this.state !== 'starting' && this.state !== 'crashed') return;
      if (entry.event === 'raw' && BIND_FAILURE.test(entry.msg ?? '')) this.portInUse();
    };
    this.logCapture.on('entry', portConflictListener);

    // Not on 'exit': the last lines, which say why it quit, can arrive after it.
    child.once('close', () => {
      this.logCapture.off('entry', portConflictListener);
    });

    child.on('exit', (code, signal) => {
      // A start may have replaced a child that took its time to go.
      if (this.child !== child) return;
      wasRunning = this.running;
      this.running = false;
      this.child = null;
      clearTimeout(this.stableTimer);
      const stopping = this.intentionalStop;
      this.cancelHealthPollSleep();
      // Terminal diagnostic states are sticky across child exit —
      // do not clobber them with 'idle'.
      if (
        this.state === 'port_in_use' ||
        this.state === 'crashed' ||
        this.state === 'error'
      ) {
        this.startedAt = null;
        return;
      }
      if (stopping) {
        this.setState('idle');
        this.startedAt = null;
        return;
      }
      this.errorMessage = `sidecar exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
      this.logCapture.append('error', 'server_quit', 'The speech server quit unexpectedly.', {
        code,
        signal,
      });
      this.scheduleRestart();
    });

    child.on('error', (err) => {
      // Only a child that never ran has no pid, and then no 'exit' follows.
      if (child.pid !== undefined || this.child !== child) return;
      this.child = null;
      this.startedAt = null;
      this.cancelHealthPollSleep();
      this.fail('spawn_failed', err.message);
    });

    // Best-effort: let child survive if Electron main process is merely backgrounded.
    // We still track its pid and process.on('exit') kills it on clean exit.
    try {
      child.unref();
    } catch {
      /* ignore */
    }

    this.pollHealthUntilReady().catch(() => {
      /* errors already captured via state transitions */
    });

    return this.status();
  }

  async stop({ graceful = true }: StopOptions = {}): Promise<ServerStatus> {
    this.stops++;
    clearTimeout(this.restartTimer);
    if (!this.child) {
      this.setState('idle');
      return this.status();
    }
    this.intentionalStop = true;
    this.setState('stopping');
    this.cancelHealthPollSleep();
    const child = this.child;
    if (!graceful) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      return this.status();
    }
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    await this.waitForExit(child, STOP_GRACE_MS);
    // `child.killed` only says that a signal was sent.
    if (!hasExited(child)) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      await this.waitForExit(child, 2_000);
    }
    return this.status();
  }

  async restart(): Promise<ServerStatus> {
    const stopped = this.stop({ graceful: true });
    const { stops } = this;
    await stopped;
    // Someone who asked for a stop in the meantime has the last word.
    return stops === this.stops ? this.start() : this.status();
  }

  // --- Internals ---------------------------------------------------------

  private setState(next: ServerState): void {
    if (this.state === next) return;
    this.state = next;
    if (next === 'running') {
      // Clean slate for restart backoff after a stable run (see scheduleRestart).
    }
    const payload = this.status();
    this.emit('status', payload);
  }

  /** Path of the sidecar binary; its subcommands are spawned from here too. */
  resolveBinary(): string {
    if (this.binaryOverride) return this.binaryOverride;
    if (this.isPackaged) {
      return path.join(this.resourcesPath, 'sidecar', 'freekoko-sidecar');
    }
    // Dev: rootDir is the main process __dirname (freekoko-app/out/main).
    // Walk up three levels to the repo root.
    // Prefer the xcodebuild output (ships the mlx-swift_Cmlx.bundle with metallib
    // alongside the binary, which MLX needs at runtime) over the swift-build output.
    const repoRoot = path.resolve(this.rootDir, '..', '..', '..');
    const xcodeBinary = path.join(
      repoRoot,
      'freekoko-sidecar',
      '.build',
      'xcode',
      'Build',
      'Products',
      'Debug',
      'freekoko-sidecar'
    );
    if (fs.existsSync(xcodeBinary)) return xcodeBinary;
    return path.join(
      repoRoot,
      'freekoko-sidecar',
      '.build',
      'debug',
      'freekoko-sidecar'
    );
  }

  private resolveResourcesDir(): string {
    if (this.resourcesOverride) return this.resourcesOverride;
    if (this.isPackaged) {
      return path.join(this.resourcesPath, 'kokoro');
    }
    return path.resolve(this.rootDir, '..', '..', '..', 'upstream-kokoro', 'Resources');
  }

  /** Holds one subdirectory per non-Kokoro model. */
  private resolveModelsDir(): string {
    if (this.isPackaged) return path.join(this.resourcesPath, 'models');
    return path.resolve(this.rootDir, '..', '..', '..', 'models');
  }

  private async pollHealthUntilReady(): Promise<void> {
    const startTs = Date.now();
    let interval = HEALTH_INITIAL_INTERVAL_MS;
    while (this.state === 'starting') {
      const elapsed = Date.now() - startTs;
      if (elapsed > HEALTH_TIMEOUT_MS) {
        if (this.state === 'starting') {
          this.fail('health_probe_timeout', 'The speech server did not get ready in time.');
          this.hardStop();
        }
        return;
      }
      try {
        const health = await fetchHealth(this.port, 1_000);
        if (this.state !== 'starting') return;
        // Up for longer than our child: another sidecar holds the port, and
        // ours is about to fail to bind. The second allows for rounding.
        const childAge = (Date.now() - (this.startedAt?.getTime() ?? 0)) / 1000;
        if (health?.uptime_seconds > childAge + 1) {
          this.portInUse();
          return;
        }
        if (health?.status === 'ok' && health.model_loaded) {
          this.running = true;
          // Reset restart counter after 60s of stable running.
          this.stableTimer = setTimeout(() => {
            this.restartTimes = [];
            this.unreachable = 0;
          }, RESTART_WINDOW_MS);
          this.stableTimer.unref?.();
          this.setState('running');
          if (this.child) this.watchPort(this.child);
          return;
        }
        // Loading or not-ok: keep polling.
      } catch (err) {
        // Connection refused is expected while the child is booting.
        // If response parsing or unexpected HTTP status, log for the port-conflict detector.
        const msg = (err as Error).message ?? '';
        if (msg.includes('unexpected_status')) {
          // Someone else is listening on this port — treat as conflict.
          this.portInUse();
          return;
        }
      }
      await new Promise<void>((res) => {
        this.healthPollWake = res;
        this.healthPollTimer = setTimeout(res, interval);
        this.healthPollTimer.unref?.();
      });
      this.healthPollWake = null;
      interval = Math.min(Math.round(interval * 1.5), HEALTH_MAX_INTERVAL_MS);
    }
  }

  /** Ends the start for good: restarting can't free the port. */
  private portInUse(): void {
    this.errorMessage = `Port ${this.port} is already in use.`;
    this.logCapture.append('error', 'port_in_use', this.errorMessage);
    this.setState('port_in_use');
    this.hardStop();
  }

  /** Ends the start: `code` is for the interface, `detail` for Logs. */
  private fail(code: string, detail: string): void {
    this.errorMessage = code;
    this.logCapture.append('error', code, detail);
    this.setState('error');
  }

  /**
   * The server can lose its listener and live on while a connection is open.
   * Refused connections show that, so it is ended and restarted like after a
   * crash. A slow answer proves nothing and is ignored.
   */
  private watchPort(child: ChildProcess, refusals = 0): void {
    setTimeout(
      () => {
        const watching = () => this.child === child && this.state === 'running';
        if (!watching()) return;
        void probePort(this.port).then((answer) => {
          if (!watching()) return;
          if (answer !== 'refused') return this.watchPort(child);
          if (refusals + 1 < MAX_REFUSALS) return this.watchPort(child, refusals + 1);
          this.logCapture.append(
            'error',
            'server_unreachable',
            `The speech server no longer accepts connections on port ${this.port}. Ending it.`
          );
          this.unreachable++;
          child.kill('SIGKILL');
        });
      },
      refusals ? WATCH_RETRY_MS : WATCH_INTERVAL_MS
    ).unref?.();
  }

  private scheduleRestart(): void {
    const now = Date.now();
    // Drop restart timestamps older than the window.
    this.restartTimes = this.restartTimes.filter(
      (ts) => now - ts < RESTART_WINDOW_MS
    );
    const unreachable = this.unreachable >= MAX_UNREACHABLE;
    if (unreachable || this.restartTimes.length >= MAX_RESTARTS) {
      this.errorMessage = unreachable
        ? `sidecar refused connections ${MAX_UNREACHABLE} times; giving up`
        : `sidecar crashed ${MAX_RESTARTS} times in ${Math.round(
            RESTART_WINDOW_MS / 1000
          )}s; giving up`;
      // A start by the user is a new beginning.
      this.unreachable = 0;
      this.gaveUp = true;
      this.logCapture.append(
        'error',
        'server_gave_up',
        'The speech server keeps quitting, so it is not restarted again.'
      );
      this.setState('crashed');
      return;
    }
    const delay = BACKOFFS[Math.min(this.restartTimes.length, BACKOFFS.length - 1)];
    this.restartTimes.push(now);
    this.setState('crashed');
    this.restartTimer = setTimeout(() => {
      if (this.intentionalStop) return;
      this.start().catch(() => {
        /* state already reflected */
      });
    }, delay);
    this.restartTimer.unref?.();
  }

  /**
   * Cancel the poll loop's pending sleep. Resolving the wake (not just
   * clearing the timer) lets the awaiting frame in pollHealthUntilReady()
   * run, re-check `state`, and exit — clearTimeout alone would strand that
   * promise forever.
   */
  private cancelHealthPollSleep(): void {
    if (this.healthPollTimer) {
      clearTimeout(this.healthPollTimer);
      this.healthPollTimer = null;
    }
    this.healthPollWake?.();
    this.healthPollWake = null;
  }

  private hardStop(): void {
    this.intentionalStop = true;
    const child = this.child;
    if (!child) return;
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    setTimeout(() => {
      if (!hasExited(child)) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }, STOP_GRACE_MS).unref?.();
  }

  private waitForExit(child: ChildProcess, ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (hasExited(child)) return resolve();
      const done = () => {
        cleanup();
        resolve();
      };
      const t = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      const cleanup = () => {
        clearTimeout(t);
        child.off('exit', done);
      };
      child.once('exit', done);
    });
  }
}
