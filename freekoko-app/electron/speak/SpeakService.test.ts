import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServerState, SpeakRequest } from '../types';
import { SpeakService, type SpeakServiceDeps } from './SpeakService';

class FakeSupervisor extends EventEmitter {
  /** Where start() leads; null → it does nothing. */
  onStart: ServerState | null = 'starting';
  gaveUp = false;
  constructor(public state: ServerState) {
    super();
  }
  status = () => ({ state: this.state, port: 5002 });
  start = vi.fn(async () => {
    if (this.onStart) this.go(this.onStart);
    return this.status();
  });
  go(state: ServerState) {
    this.state = state;
    this.emit('status', this.status());
  }
}

const req = (text: string, source: SpeakRequest['source'] = 'clipboard'): SpeakRequest => ({
  text,
  source,
});
const flush = () => vi.advanceTimersByTimeAsync(0);

function setup(state: ServerState) {
  const supervisor = new FakeSupervisor(state);
  const webContents = { isCrashed: vi.fn(() => false), reload: vi.fn(), send: vi.fn() };
  const getWindow = vi.fn(() => ({ webContents }));
  const onFailure = vi.fn();
  const onTaken = vi.fn();
  const service = new SpeakService({
    supervisor: supervisor as unknown as SpeakServiceDeps['supervisor'],
    getWindow,
    onFailure,
    onTaken,
  });
  return { supervisor, webContents, getWindow, onFailure, onTaken, service };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('SpeakService', () => {
  it('running: pings the window without the text, and hands the request out once', async () => {
    const t = setup('running');
    await t.service.request(req(' Hello '));
    expect(t.supervisor.start).not.toHaveBeenCalled();
    expect(t.webContents.send.mock.calls).toEqual([['on:speak']]);
    expect(t.service.take()).toEqual(req('Hello'));
    expect(t.service.take()).toBeNull();
    expect(t.onTaken).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.onFailure).not.toHaveBeenCalled();
  });

  it('passes a 50,000 character clipboard on whole', async () => {
    const t = setup('running');
    await t.service.request(req('x'.repeat(50_000)));
    expect(t.service.take()?.text).toHaveLength(50_000);
  });

  it.each(['idle', 'crashed', 'error'] as const)('%s: starts the server and waits', async (state) => {
    const t = setup(state);
    void t.service.request(req('a'));
    await flush();
    expect(t.supervisor.start).toHaveBeenCalledTimes(1);
    expect(t.getWindow).not.toHaveBeenCalled();
    t.supervisor.go('crashed'); // the supervisor retries by itself
    t.supervisor.go('starting');
    t.supervisor.go('running');
    await flush();
    expect(t.webContents.send).toHaveBeenCalledTimes(1);
    expect(t.supervisor.listenerCount('status')).toBe(0);
  });

  it('starting: only waits', async () => {
    const t = setup('starting');
    void t.service.request(req('a'));
    t.supervisor.go('running');
    await flush();
    expect(t.supervisor.start).not.toHaveBeenCalled();
    expect(t.service.take()).toEqual(req('a'));
  });

  it.each([
    ['port_in_use', 'port_in_use'],
    ['stopping', 'server_not_running'],
  ] as const)('%s: fails at once', async (state, code) => {
    const t = setup(state);
    await t.service.request(req('a'));
    expect(t.onFailure).toHaveBeenCalledWith(expect.objectContaining({ code }));
    expect(t.supervisor.start).not.toHaveBeenCalled();
    expect(t.getWindow).not.toHaveBeenCalled();
  });

  it('fails when the server cannot start, or not within 90 s', async () => {
    const broken = setup('idle');
    broken.supervisor.onStart = 'error';
    await broken.service.request(req('a'));
    expect(broken.onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'server_not_running' })
    );

    const slow = setup('starting');
    void slow.service.request(req('a'));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(slow.onFailure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(slow.onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'server_timeout' }));
    expect(slow.supervisor.listenerCount('status')).toBe(0);
  });

  it('fails as soon as the supervisor gives up restarting', async () => {
    const t = setup('crashed');
    t.supervisor.gaveUp = true;
    t.supervisor.start.mockImplementationOnce(async () => {
      t.supervisor.gaveUp = false;
      t.supervisor.go('starting');
      return t.supervisor.status();
    });
    void t.service.request(req('a'));
    await flush();
    expect(t.supervisor.start).toHaveBeenCalledTimes(1);
    expect(t.onFailure).not.toHaveBeenCalled();
    t.supervisor.gaveUp = true;
    t.supervisor.go('crashed');
    await flush();
    expect(t.onFailure).toHaveBeenCalledWith({
      code: 'server_not_running',
      message: 'The speech server keeps quitting. See Logs.',
    });
    expect(t.supervisor.listenerCount('status')).toBe(0);
  });

  it('keeps only the latest request, also while waiting for the server', async () => {
    const t = setup('starting');
    void t.service.request(req('first'));
    void t.service.request(req('second'));
    await flush();
    expect(t.supervisor.listenerCount('status')).toBe(1);
    t.supervisor.go('running');
    await flush();
    expect(t.webContents.send).toHaveBeenCalledTimes(1);
    await t.service.request(req('third'));
    expect(t.service.take()).toEqual(req('third'));
    expect(t.service.take()).toBeNull();
  });

  it('cancel drops a waiting request silently', async () => {
    const t = setup('idle');
    void t.service.request(req('a'));
    t.service.cancel();
    await flush();
    t.supervisor.go('running');
    await flush();
    expect(t.getWindow).not.toHaveBeenCalled();
    expect(t.onFailure).not.toHaveBeenCalled();
    expect(t.supervisor.listenerCount('status')).toBe(0);
  });

  it('reloads a crashed renderer, which then asks by itself', async () => {
    const t = setup('running');
    t.webContents.isCrashed.mockReturnValue(true);
    await t.service.request(req('a'));
    expect(t.webContents.reload).toHaveBeenCalledTimes(1);
    expect(t.webContents.send).not.toHaveBeenCalled();
    expect(t.service.take()).toEqual(req('a'));
  });

  it('gives up on a renderer that never asks', async () => {
    const t = setup('running');
    await t.service.request(req('a'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'window_unavailable' })
    );
    expect(t.service.take()).toBeNull();
  });

  it('checks the text before anything else, with a lower cap for links', async () => {
    const t = setup('idle');
    await t.service.request(req(' \n'));
    await t.service.request(req('a'.repeat(8001), 'url'));
    await t.service.request(req('a'.repeat(200_001)));
    expect(t.onFailure.mock.calls.map(([f]) => f.code)).toEqual([
      'text_empty',
      'text_too_long',
      'text_too_long',
    ]);
    expect(t.supervisor.start).not.toHaveBeenCalled();
  });
});
