import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import type { LogMessage, Transport } from 'electron-log';

import type { LogEntry, LogLevel } from '../types';
import { SidecarHttpError } from './SidecarClient';

const RING_MAX = 1000;
const VALID_LEVELS: ReadonlySet<LogLevel> = new Set([
  'debug',
  'info',
  'warn',
  'error',
]);

/**
 * "<timestamp> <level> <label>: …", as swift-log prints it. The sidecar's
 * libraries (Hummingbird's "Server started and listening") log to stderr this
 * way, so stderr alone doesn't make a line an error.
 */
const SWIFT_LOG_LINE =
  /^\d{4}-\d\d-\d\dT\S+ (trace|debug|info|notice|warning|error|critical) \S*:/;
const SWIFT_LOG_LEVELS: Record<string, LogLevel> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  notice: 'info',
  warning: 'warn',
  error: 'error',
  critical: 'error',
};

export interface LogCaptureOptions {
  /** Called for every log entry with a sanitized LogEntry. */
  onEntry?: (entry: LogEntry) => void;
  /** Appends raw strings to a rolling file (electron-log typically). */
  fileAppender?: (line: string) => void;
}

/**
 * Parses newline-delimited JSON from a child's stdout/stderr, falling back
 * to a raw wrapper for lines that fail to parse. Maintains a ring buffer
 * of the most recent 1000 entries and forwards entries to listeners.
 */
export class LogCapture extends EventEmitter {
  private ring: LogEntry[] = [];
  private onEntry?: (entry: LogEntry) => void;
  private fileAppender?: (line: string) => void;

  constructor(opts: LogCaptureOptions = {}) {
    super();
    this.onEntry = opts.onEntry;
    this.fileAppender = opts.fileAppender;
  }

  attachStream(stream: Readable, source: 'stdout' | 'stderr' = 'stdout'): void {
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('line', (line) => this.ingestLine(line, source));
    rl.on('close', () => {
      /* stream closed — nothing to do */
    });
  }

  /** A line of the app's own, among the server's. */
  append(level: LogLevel, event: string, msg: string, fields: Record<string, unknown> = {}): void {
    this.push({ ...fields, ts: new Date().toISOString(), level, event, msg });
  }

  /** Public for tests: parses a single raw line and returns the LogEntry. */
  ingestLine(raw: string, source: 'stdout' | 'stderr' = 'stdout'): LogEntry {
    const trimmed = raw.trimEnd();
    let entry: LogEntry;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      entry = this.normalize(parsed, source);
    } catch {
      const swiftLevel = SWIFT_LOG_LEVELS[SWIFT_LOG_LINE.exec(trimmed)?.[1] ?? ''];
      entry = {
        ts: new Date().toISOString(),
        level: swiftLevel ?? (source === 'stderr' ? 'error' : 'info'),
        msg: trimmed,
        event: 'raw',
        message: trimmed,
      };
    }
    this.push(entry);
    return entry;
  }

  private normalize(
    parsed: Record<string, unknown>,
    source: 'stdout' | 'stderr'
  ): LogEntry {
    const ts =
      typeof parsed.ts === 'string' ? parsed.ts : new Date().toISOString();
    const levelRaw = typeof parsed.level === 'string' ? parsed.level : '';
    const level: LogLevel = VALID_LEVELS.has(levelRaw as LogLevel)
      ? (levelRaw as LogLevel)
      : source === 'stderr'
        ? 'error'
        : 'info';
    const msg =
      typeof parsed.msg === 'string'
        ? parsed.msg
        : typeof parsed.message === 'string'
          ? (parsed.message as string)
          : '';
    const entry: LogEntry = { ...parsed, ts, level, msg };
    return entry;
  }

  private push(entry: LogEntry): void {
    this.ring.push(entry);
    if (this.ring.length > RING_MAX) {
      this.ring.splice(0, this.ring.length - RING_MAX);
    }
    if (this.fileAppender) {
      try {
        this.fileAppender(JSON.stringify(entry));
      } catch {
        /* best effort */
      }
    }
    if (this.onEntry) {
      try {
        this.onEntry(entry);
      } catch {
        /* swallow — one bad listener shouldn't break capture */
      }
    }
    this.emit('entry', entry);
  }

  recent(limit = RING_MAX): LogEntry[] {
    if (limit >= this.ring.length) return [...this.ring];
    return this.ring.slice(this.ring.length - limit);
  }

  clear(): void {
    this.ring = [];
  }
}

/** One log argument in a line: an error without its stack, which the file has. */
function argumentText(arg: unknown): string {
  // The server's message may quote the text, which can come from a link.
  if (arg instanceof SidecarHttpError) return arg.code;
  if (arg instanceof Error) {
    const { code } = (arg.cause ?? {}) as { code?: unknown };
    return code ? `${arg.message} (${String(code)})` : arg.message;
  }
  return typeof arg === 'string' ? arg : (JSON.stringify(arg) ?? String(arg));
}

/** An electron-log transport: the main process's warnings and errors go to the Logs view too. */
export function logsViewTransport(logCapture: LogCapture): Transport {
  const write = ({ level, data }: LogMessage): void =>
    logCapture.append(
      level === 'error' ? 'error' : 'warn',
      'app',
      data.map(argumentText).join(' ')
    );
  return Object.assign(write, { level: 'warn' as const, transforms: [] });
}
