import { describe, expect, it, vi } from 'vitest';

// TrayMenu imports from 'electron' (Menu, Tray, nativeImage). The pure
// template builder we test (`buildTrayTemplate`) only uses types, but the
// module-level imports still have to resolve. Provide a minimal mock.
vi.mock('electron', () => {
  class NativeImage {
    setTemplateImage() {
      /* no-op */
    }
  }
  return {
    Menu: {
      buildFromTemplate: (t: unknown) => t,
    },
    Tray: class {},
    nativeImage: {
      createFromPath: () => new NativeImage(),
      createEmpty: () => new NativeImage(),
    },
  };
});

import type { ServerStatus } from '../types';
import {
  buildTrayTemplate,
  trayTooltip,
  type TrayMenuHandlers,
} from './TrayMenu';

function makeHandlers(): TrayMenuHandlers {
  return {
    onStart: vi.fn(),
    onStop: vi.fn(),
    onRestart: vi.fn(),
    onRetry: vi.fn(),
    onUseAnotherPort: vi.fn(),
    onShowMain: vi.fn(),
    onSpeakClipboard: vi.fn(),
    onTogglePlayback: vi.fn(),
    onStopPlayback: vi.fn(),
    onShowSettings: vi.fn(),
    onShowLogs: vi.fn(),
    onShowAbout: vi.fn(),
    onQuit: vi.fn(),
  };
}

function statuses(): Record<string, ServerStatus> {
  return {
    idle: { state: 'idle', port: 5002 },
    starting: { state: 'starting', port: 5002 },
    running: { state: 'running', port: 5050, pid: 1234 },
    stopping: { state: 'stopping', port: 5002 },
    crashed: {
      state: 'crashed',
      port: 5002,
      errorMessage: 'sidecar crashed 5 times',
    },
    gaveUp: { state: 'crashed', port: 5002, gaveUp: true },
    port_in_use: {
      state: 'port_in_use',
      port: 5002,
      errorMessage: 'Port 5002 is already in use.',
    },
    error: {
      state: 'error',
      port: 5002,
      errorMessage: 'health_probe_timeout',
    },
  };
}

describe('trayTooltip', () => {
  it('says the same as the first line of the menu, without internal text', () => {
    for (const status of Object.values(statuses())) {
      const [header] = buildTrayTemplate(status, makeHandlers());
      expect(trayTooltip(status)).toBe(`freekoko: ${header.label}`);
      expect(trayTooltip(status)).not.toMatch(/sidecar|_/);
    }
  });
});

describe('buildTrayTemplate', () => {
  it.each([
    ['idle', 'Server stopped', ['Start Server']],
    ['starting', 'Server starting…', []],
    ['running', 'Server running on port 5050', ['Stop Server', 'Restart Server']],
    ['stopping', 'Server stopping…', []],
    ['crashed', 'Server quit, restarting…', ['Stop Server']],
    ['gaveUp', 'Server keeps quitting', ['Restart Server']],
    ['port_in_use', 'Port 5002 is used by another app', ['Use Another Port', 'Try Again']],
    ['error', "Server couldn't start", ['Start Server']],
  ])('%s: header and applicable server items only', (state, header, server) => {
    const items = buildTrayTemplate(statuses()[state], makeHandlers());
    expect(items.map((i) => i.label ?? i.type)).toEqual([
      header,
      'separator',
      'Open freekoko',
      ...server,
      'separator',
      'Speak Clipboard',
      'Pause/Resume',
      'Stop Speaking',
      'separator',
      'Logs',
      'Settings…',
      'separator',
      'About freekoko',
      'Quit freekoko',
    ]);
    expect(items[0].enabled).toBe(false);
    expect(items.slice(1).every((i) => i.enabled !== false)).toBe(true);
  });

  it.each([
    ['idle', 'Start Server', 'onStart'],
    ['crashed', 'Stop Server', 'onStop'],
    ['gaveUp', 'Restart Server', 'onRestart'],
    ['running', 'Stop Server', 'onStop'],
    ['running', 'Restart Server', 'onRestart'],
    ['port_in_use', 'Use Another Port', 'onUseAnotherPort'],
    ['port_in_use', 'Try Again', 'onRetry'],
    ['idle', 'Open freekoko', 'onShowMain'],
    ['idle', 'Speak Clipboard', 'onSpeakClipboard'],
    ['idle', 'Pause/Resume', 'onTogglePlayback'],
    ['idle', 'Stop Speaking', 'onStopPlayback'],
    ['idle', 'Logs', 'onShowLogs'],
    ['idle', 'Settings…', 'onShowSettings'],
    ['idle', 'About freekoko', 'onShowAbout'],
    ['idle', 'Quit freekoko', 'onQuit'],
  ] as const)('%s: "%s" calls only %s', (state, label, handler) => {
    const handlers = makeHandlers();
    const item = buildTrayTemplate(statuses()[state], handlers).find(
      (i) => i.label === label
    );
    (item?.click as (() => void) | undefined)?.();
    for (const [name, fn] of Object.entries(handlers)) {
      expect(fn).toHaveBeenCalledTimes(name === handler ? 1 : 0);
    }
  });

  it('shows why speaking failed as a disabled line under the header', () => {
    const items = buildTrayTemplate(statuses().idle, makeHandlers(), 'No text is selected.');
    expect(items[1]).toEqual({
      label: "Couldn't speak: No text is selected.",
      enabled: false,
    });
    expect(items).toHaveLength(buildTrayTemplate(statuses().idle, makeHandlers()).length + 1);
  });

  it('Settings and Quit carry their accelerators', () => {
    const items = buildTrayTemplate(statuses().idle, makeHandlers());
    const accel = (label: string) =>
      items.find((i) => i.label === label)?.accelerator;
    expect(accel('Settings…')).toBe('Command+,');
    expect(accel('Quit freekoko')).toBe('Command+Q');
  });
});
