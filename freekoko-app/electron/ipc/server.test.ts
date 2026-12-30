import os from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handle: vi.fn(),
  confirm: vi.fn(),
  findFreePort: vi.fn(),
  fetchTTS: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: h.handle, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
  dialog: {},
  shell: {},
}));
vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../runningWork', () => ({ confirmInterruption: h.confirm, trackWork: vi.fn() }));
vi.mock('../sidecar/port', () => ({ findFreePort: h.findFreePort }));
vi.mock('../sidecar/SidecarClient', async (original) => ({
  ...(await original<typeof import('../sidecar/SidecarClient')>()),
  fetchTTS: h.fetchTTS,
}));

import { SidecarHttpError } from '../sidecar/SidecarClient';
import { IPC, type AppSettings, type ServerState } from '../types';
import type { HandlerDeps } from './common';
import { registerIpcHandlers } from './handlers';

const server = { state: 'running' as ServerState, port: 5002 };
const supervisor = {
  status: vi.fn(() => ({ ...server })),
  start: vi.fn(async () => ({ state: 'starting', port: 5004 })),
  stop: vi.fn(async () => ({ state: 'idle', port: 5002 })),
  restart: vi.fn(async () => ({ state: 'starting', port: 5002 })),
  setPort: vi.fn(),
};
const settings = {
  get: vi.fn(),
  set: vi.fn(),
  setMany: vi.fn((patch: Partial<AppSettings>) => patch),
};

const showMainWindow = vi.fn();

const call = (channel: string, arg?: unknown) =>
  h.handle.mock.calls.find(([c]) => c === channel)![1]({}, arg);

beforeEach(() => {
  vi.clearAllMocks();
  server.state = 'running';
  settings.set.mockReset();
  registerIpcHandlers({
    supervisor,
    settings,
    logCapture: {},
    showMainWindow,
    history: { init: async () => {} },
  } as unknown as HandlerDeps);
});

describe.each([
  [IPC.SUPERVISOR_STOP, 'stop'],
  [IPC.SUPERVISOR_RESTART, 'restart'],
] as const)('%s', (channel, action) => {
  it('asks first', async () => {
    h.confirm.mockResolvedValue(true);
    await call(channel);
    expect(h.confirm).toHaveBeenCalledWith(action, showMainWindow);
    expect(supervisor[action]).toHaveBeenCalledTimes(1);
  });

  it('leaves the server alone after Cancel', async () => {
    h.confirm.mockResolvedValue(false);
    expect(await call(channel)).toEqual({ state: 'running', port: 5002 });
    expect(supervisor[action]).not.toHaveBeenCalled();
  });

  it('leaves the server alone when it cannot ask', async () => {
    h.confirm.mockRejectedValue(new Error('no window to ask on'));
    expect(await call(channel)).toEqual({ state: 'running', port: 5002 });
    expect(supervisor[action]).not.toHaveBeenCalled();
  });
});

describe('supervisor:start-on-free-port', () => {
  beforeEach(() => {
    server.state = 'port_in_use';
    h.findFreePort.mockResolvedValue(5004);
  });

  it('saves a free port and starts on it', async () => {
    expect(await call(IPC.SUPERVISOR_START_ON_FREE_PORT)).toMatchObject({ state: 'starting' });
    expect(h.findFreePort).toHaveBeenCalledWith(5002);
    expect(settings.set).toHaveBeenCalledWith('port', 5004);
    expect(supervisor.setPort).toHaveBeenCalledWith(5004);
    expect(supervisor.start).toHaveBeenCalledTimes(1);
  });

  it('changes nothing for a server that has its port', async () => {
    server.state = 'running';
    expect(await call(IPC.SUPERVISOR_START_ON_FREE_PORT)).toMatchObject({ state: 'running' });
    expect(settings.set).not.toHaveBeenCalled();
    expect(supervisor.start).not.toHaveBeenCalled();
  });

  it('reports when there is no port or it cannot be saved', async () => {
    settings.set.mockImplementation(() => {
      throw new Error('ENOSPC');
    });
    expect(await call(IPC.SUPERVISOR_START_ON_FREE_PORT)).toMatchObject({
      error: 'settings_save_failed',
    });
    h.findFreePort.mockResolvedValue(null);
    expect(await call(IPC.SUPERVISOR_START_ON_FREE_PORT)).toEqual({ error: 'no_free_port' });
    expect(supervisor.start).not.toHaveBeenCalled();
  });
});

it('says so when macOS refuses the login item', async () => {
  settings.setMany.mockReturnValueOnce({ launchOnLogin: false });
  expect(await call(IPC.SETTINGS_SET, { launchOnLogin: true })).toEqual({
    error: 'login_item_blocked',
  });
  expect(await call(IPC.SETTINGS_SET, { launchOnLogin: false })).toEqual({ launchOnLogin: false });
});

it("passes the server's busy answer on", async () => {
  settings.get.mockReturnValue(undefined);
  h.fetchTTS.mockRejectedValue(new SidecarHttpError('Busy.', { code: 'server_busy', status: 429 }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  expect(await call(IPC.TTS_PREVIEW, { voiceRef: 'kokoro:af_heart' })).toMatchObject({
    error: 'server_busy',
  });
  vi.unstubAllGlobals();
});
