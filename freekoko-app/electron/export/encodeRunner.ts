import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';

/** Input of the sidecar's `encode` subcommand, sent as JSON on its stdin. */
export interface EncodeManifest {
  /** Absolute path of the file to write. */
  output: string;
  format: 'm4b' | 'm4a' | 'flac' | 'wav';
  /** AAC bits per second; missing → 64000. */
  bitrate?: number;
  /** Silence between inputs, 0 to 5000; missing → 0. */
  gapMs?: number;
  /** `title`, `author` and `cover` only reach m4a and m4b files. */
  title?: string;
  author?: string;
  /** Absolute path of a JPEG or PNG. */
  cover?: string;
  /** WAV files in play order, all with one sample rate. */
  inputs: {
    path: string;
    /** In an m4b, starts a chapter at this input. */
    title?: string;
  }[];
}

/** The final line of a successful `encode` run. */
export interface EncodeResult {
  ok: true;
  output: string;
  durationMs: number;
  bytes: number;
  chapters: { title: string; startMs: number }[];
}

export interface EncodeOptions {
  /** The sidecar binary: `supervisor.resolveBinary()`. */
  binary: string;
  onProgress?: (progress: { done: number; total: number }) => void;
  signal?: AbortSignal;
  /** Wait for a running encode to end instead of rejecting with `export_busy`. */
  wait?: boolean;
  /** Injected spawn (tests). */
  spawner?: typeof spawn;
}

/**
 * Rejection of `runEncode`. `code` is the subcommand's `error` value, or
 * `export_busy`, `export_canceled`, or `encode_failed` when the child could not
 * run or ended without a result.
 */
export class EncodeError extends Error {
  constructor(
    readonly code: string,
    message: string = code
  ) {
    super(message);
    this.name = 'EncodeError';
  }
}

/** How long a canceled child gets to clean up before it is killed. */
const KILL_AFTER_MS = 5000;
const STDERR_TAIL_CHARS = 2000;

/** Cancels the running encode. Set exactly while one runs: this is the app-wide guard. */
let cancelRunning: (() => void) | null = null;
/** Emits `idle` when the running encode has ended. */
const guard = new EventEmitter();

export function isEncoding(): boolean {
  return cancelRunning !== null;
}

/** Cancels the running encode, whoever started it. No-op when there is none. */
export function cancelEncode(): void {
  cancelRunning?.();
}

/**
 * Runs the sidecar's `encode` subcommand. Only one runs at a time across the
 * app; a second call rejects with `export_busy`, or waits with `wait`. Settles once the child is gone,
 * so its partial file is cleaned up by then. A cancel that arrives after the
 * file was finished resolves normally.
 */
export async function runEncode(
  manifest: EncodeManifest,
  { binary, onProgress, signal, wait, spawner = spawn }: EncodeOptions
): Promise<EncodeResult> {
  // No `await` between the end of this loop and setting `cancelRunning`.
  while (wait && cancelRunning && !signal?.aborted) {
    await once(guard, 'idle', { signal }).catch(() => {}); // aborted
  }
  if (signal?.aborted) throw canceledError();
  if (cancelRunning) throw new EncodeError('export_busy', 'Another export is still running.');

  let child: ReturnType<typeof spawn>;
  try {
    child = spawner(binary, ['encode'], { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    throw new EncodeError('encode_failed', (err as Error).message);
  }

  let canceled = false;
  let killTimer: NodeJS.Timeout | undefined;
  const cancel = () => {
    if (canceled) return;
    canceled = true;
    child.kill('SIGTERM');
    killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
  };
  const killOnExit = () => void child.kill('SIGTERM');

  cancelRunning = cancel;
  signal?.addEventListener('abort', cancel, { once: true });
  process.once('exit', killOnExit);

  try {
    return await new Promise<EncodeResult>((resolve, reject) => {
      let result: EncodeResult | undefined;
      let failure: EncodeError | undefined;
      let stderr = '';

      const onLine = (line: string) => {
        const msg = parseObject(line);
        if (!msg) return;
        if (msg.ok === true) {
          result = msg as unknown as EncodeResult;
        } else if (typeof msg.error === 'string') {
          failure = new EncodeError(
            msg.error,
            typeof msg.message === 'string' ? msg.message : undefined
          );
        } else if (
          msg.event === 'progress' &&
          typeof msg.done === 'number' &&
          typeof msg.total === 'number'
        ) {
          onProgress?.({ done: msg.done, total: msg.total });
        }
      };

      // Not `readline`: it also splits at U+2028, which JSON strings may contain.
      let pending = '';
      child.stdout?.setEncoding('utf8').on('data', (text: string) => {
        const lines = (pending + text).split('\n');
        pending = lines.pop() ?? '';
        lines.forEach(onLine);
      });
      child.stderr?.setEncoding('utf8').on('data', (text: string) => {
        stderr = (stderr + text).slice(-STDERR_TAIL_CHARS);
      });

      child.on('error', (err) => {
        // Also emitted when a signal can't be delivered; that child still closes.
        if (child.pid === undefined) reject(new EncodeError('encode_failed', err.message));
      });
      child.on('close', (code, killedBy) => {
        onLine(pending);
        if (result) resolve(result);
        else if (canceled) reject(canceledError());
        else {
          reject(
            failure ??
              new EncodeError(
                'encode_failed',
                stderr.trim() || `The encoder ended without a result (${killedBy ?? code}).`
              )
          );
        }
      });

      // A child that exits before reading everything breaks the pipe; `close` reports why.
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify(manifest));
    });
  } finally {
    clearTimeout(killTimer);
    signal?.removeEventListener('abort', cancel);
    process.off('exit', killOnExit);
    cancelRunning = null;
    guard.emit('idle');
  }
}

function canceledError(): EncodeError {
  return new EncodeError('export_canceled', 'The export was canceled.');
}

function parseObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
