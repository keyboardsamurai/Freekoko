import type { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  cancelEncode,
  isEncoding,
  runEncode,
  type EncodeManifest,
  type EncodeOptions,
} from './encodeRunner';
import { FakeEncoder } from './fakeEncoder.testutil';

const manifest: EncodeManifest = {
  output: '/out/book.m4b',
  format: 'm4b',
  inputs: [{ path: '/in/1.wav', title: 'Eins' }],
};
const result = {
  ok: true,
  output: '/out/book.m4b',
  durationMs: 10,
  bytes: 20,
  chapters: [{ title: 'Grüße\u2028🎧', startMs: 0 }],
};

function start(options: Partial<EncodeOptions> = {}) {
  const child = new FakeEncoder();
  const spawner = vi.fn(() => child);
  const done = runEncode(manifest, {
    binary: '/bin/sidecar',
    spawner: spawner as unknown as typeof spawn,
    ...options,
  });
  done.catch(() => {}); // asserted later
  return { child, spawner, done };
}

afterEach(() => {
  vi.useRealTimers();
  expect(isEncoding()).toBe(false);
});

describe('runEncode', () => {
  it('sends the manifest and parses output split at any byte', async () => {
    const onProgress = vi.fn();
    const { child, spawner, done } = start({ onProgress });
    expect(spawner).toHaveBeenCalledWith('/bin/sidecar', ['encode'], expect.anything());
    expect(child.manifest()).toEqual(manifest);

    const output =
      'noise\n\nnull\n{"event":"progress","done":1,"total":2}\n{"half\n' +
      '{"event":"progress","done":2,"total":2}\n' +
      JSON.stringify(result); // no final newline
    for (const byte of Buffer.from(output)) child.stdout.write(Buffer.from([byte]));
    await child.exit(0);

    await expect(done).resolves.toEqual(result);
    expect(onProgress.mock.calls).toEqual([[{ done: 1, total: 2 }], [{ done: 2, total: 2 }]]);
  });

  it.each([1, 2])('rejects with the error the child reports (exit %i)', async (code) => {
    const { child, done } = start();
    child.stdout.write('{"error":"input_not_found","message":"No /in/1.wav"}\n');
    await child.exit(code);
    await expect(done).rejects.toMatchObject({
      name: 'EncodeError',
      code: 'input_not_found',
      message: 'No /in/1.wav',
    });
  });

  it('rejects with encode_failed when the child ends without a result', async () => {
    const crashed = start();
    crashed.child.stderr.write('Fatal error: boom\n');
    await crashed.child.exit(null, 'SIGTRAP');
    await expect(crashed.done).rejects.toMatchObject({
      code: 'encode_failed',
      message: 'Fatal error: boom',
    });

    const silent = start();
    await silent.child.exit(0);
    await expect(silent.done).rejects.toMatchObject({ code: 'encode_failed' });
  });

  it('rejects with encode_failed when the binary cannot be started', async () => {
    const { child, done } = start();
    child.pid = undefined;
    child.emit('error', new Error('spawn ENOENT'));
    await expect(done).rejects.toMatchObject({ code: 'encode_failed', message: 'spawn ENOENT' });

    await expect(
      start({
        spawner: (() => {
          throw new Error('bad binary');
        }) as unknown as typeof spawn,
      }).done
    ).rejects.toMatchObject({ code: 'encode_failed', message: 'bad binary' });
  });

  it('survives a broken stdin pipe', async () => {
    const { child, done } = start();
    child.stdin.emit('error', new Error('EPIPE'));
    child.stdout.write('{"error":"invalid_manifest"}\n');
    await child.exit(2);
    await expect(done).rejects.toMatchObject({ code: 'invalid_manifest' });
  });

  it('terminates the child on abort, waits for it, and leaves no listener', async () => {
    const exitListeners = process.listenerCount('exit');
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const { child, done } = start({ signal: controller.signal });

    controller.abort();
    expect(child.signals).toEqual(['SIGTERM']);
    expect(isEncoding()).toBe(true);

    await child.exit(null, 'SIGTERM');
    await expect(done).rejects.toMatchObject({ code: 'export_canceled' });
    expect(removed).toHaveBeenCalled();
    expect(process.listenerCount('exit')).toBe(exitListeners);
  });

  it('kills a child that ignores SIGTERM', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { child, done } = start();
    cancelEncode();
    cancelEncode();
    vi.advanceTimersByTime(5000);
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
    await child.exit(null, 'SIGKILL');
    await expect(done).rejects.toMatchObject({ code: 'export_canceled' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports success when the file was finished before the cancel', async () => {
    const { child, done } = start();
    child.stdout.write(`${JSON.stringify(result)}\n`);
    cancelEncode();
    await child.exit(0);
    await expect(done).resolves.toEqual(result);
  });

  it('does not start when already aborted', async () => {
    const { spawner, done } = start({ signal: AbortSignal.abort() });
    await expect(done).rejects.toMatchObject({ code: 'export_canceled' });
    expect(spawner).not.toHaveBeenCalled();
  });

  it('refuses a second encode while one runs', async () => {
    const first = start();
    const second = start();
    await expect(second.done).rejects.toMatchObject({ code: 'export_busy' });
    expect(second.spawner).not.toHaveBeenCalled();
    expect(isEncoding()).toBe(true);

    first.child.stdout.write(JSON.stringify(result));
    await first.child.exit(0);
    await first.done;
  });

  it('waits for the running encode when asked to', async () => {
    const first = start();
    const second = start({ wait: true });
    const abort = new AbortController();
    const third = start({ wait: true, signal: abort.signal });
    abort.abort();
    await expect(third.done).rejects.toMatchObject({ code: 'export_canceled' });
    expect(second.spawner).not.toHaveBeenCalled();

    first.child.stdout.write(JSON.stringify(result));
    await first.child.exit(0);
    await vi.waitFor(() => expect(second.spawner).toHaveBeenCalled());
    second.child.stdout.write(JSON.stringify(result));
    await second.child.exit(0);
    await expect(second.done).resolves.toEqual(result);
    expect(third.spawner).not.toHaveBeenCalled();
  });
});
