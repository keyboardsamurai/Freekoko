import { describe, expect, it } from 'vitest';
import { LogCapture, logsViewTransport } from './LogCapture';
import { SidecarHttpError } from './SidecarClient';

describe('LogCapture', () => {
  it('takes lines of the app, in the file and for the listeners too', () => {
    const file: string[] = [];
    const seen: unknown[] = [];
    const lc = new LogCapture({ fileAppender: (l) => file.push(l), onEntry: (e) => seen.push(e) });
    lc.append('error', 'server_quit', 'The speech server quit.', { code: 1 });
    expect(lc.recent()).toMatchObject([
      { level: 'error', event: 'server_quit', msg: 'The speech server quit.', code: 1 },
    ]);
    expect(seen).toEqual(lc.recent());
    expect(JSON.parse(file[0])).toEqual(lc.recent()[0]);
  });

  it("shows the main process's errors in one line, without quoting a text", () => {
    const lc = new LogCapture();
    const log = (level: 'error' | 'warn', ...data: unknown[]) =>
      logsViewTransport(lc)({ level, data, date: new Date() });
    log('error', 'history:export failed', Object.assign(new Error("ENOSPC: … open '/My PIN.srt'"), { code: 'ENOSPC', syscall: 'open' }));
    log('error', 'tts:voices failed', new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));
    log('warn', 'plan', new SidecarHttpError('No "secret text"', { code: 'voice_not_found', status: 404 }));
    log('error', { a: 1 }, undefined);
    expect(lc.recent().map(({ level, msg }) => [level, msg])).toEqual([
      ['error', 'history:export failed open ENOSPC'],
      ['error', 'tts:voices failed ECONNREFUSED'],
      ['warn', 'plan voice_not_found'],
      ['error', '{"a":1} undefined'],
    ]);
    expect(logsViewTransport(lc).level).toBe('warn');
  });

  it('parses well-formed JSON log lines', () => {
    const lc = new LogCapture();
    const entry = lc.ingestLine(
      '{"ts":"2026-04-14T10:23:41.123Z","level":"info","msg":"server_started","port":5002}'
    );
    expect(entry.level).toBe('info');
    expect(entry.msg).toBe('server_started');
    expect(entry.port).toBe(5002);
    expect(entry.ts).toBe('2026-04-14T10:23:41.123Z');
  });

  it('wraps non-JSON lines as raw info entries', () => {
    const lc = new LogCapture();
    const entry = lc.ingestLine('this is a raw stack trace line');
    expect(entry.level).toBe('info');
    expect(entry.event).toBe('raw');
    expect(entry.msg).toBe('this is a raw stack trace line');
  });

  it('promotes stderr raw lines to error level', () => {
    const lc = new LogCapture();
    const entry = lc.ingestLine('segfault!', 'stderr');
    expect(entry.level).toBe('error');
    expect(entry.event).toBe('raw');
  });

  it.each([
    ['info', 'info'],
    ['notice', 'info'],
    ['warning', 'warn'],
    ['critical', 'error'],
  ])('takes the level of a swift-log %s line on stderr', (level, expected) => {
    const line = `2026-12-29T16:08:00+0100 ${level} Hummingbird: [HummingbirdCore] Server started and listening on 127.0.0.1:5002`;
    expect(new LogCapture().ingestLine(line, 'stderr')).toMatchObject({
      level: expected,
      event: 'raw',
      msg: line,
    });
  });

  it('caps the ring buffer at 1000 entries', () => {
    const lc = new LogCapture();
    for (let i = 0; i < 1500; i++) {
      lc.ingestLine(`{"ts":"x","level":"info","msg":"m${i}"}`);
    }
    const recent = lc.recent();
    expect(recent.length).toBe(1000);
    expect(recent[0]?.msg).toBe('m500');
    expect(recent[recent.length - 1]?.msg).toBe('m1499');
  });

  it('recent(limit) returns the tail slice', () => {
    const lc = new LogCapture();
    for (let i = 0; i < 5; i++) {
      lc.ingestLine(`{"ts":"x","level":"info","msg":"m${i}"}`);
    }
    const last3 = lc.recent(3);
    expect(last3.map((e) => e.msg)).toEqual(['m2', 'm3', 'm4']);
  });

  it('normalizes unknown log levels to info', () => {
    const lc = new LogCapture();
    const entry = lc.ingestLine('{"ts":"x","level":"NOPE","msg":"m"}');
    expect(entry.level).toBe('info');
  });

  it('invokes onEntry callback with each parsed entry', () => {
    const seen: string[] = [];
    const lc = new LogCapture({ onEntry: (e) => seen.push(e.msg) });
    lc.ingestLine('{"ts":"x","level":"info","msg":"one"}');
    lc.ingestLine('{"ts":"x","level":"info","msg":"two"}');
    expect(seen).toEqual(['one', 'two']);
  });
});
