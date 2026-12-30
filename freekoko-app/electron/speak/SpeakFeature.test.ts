import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { SpeakFeature, type SpeakFeatureDeps } from './SpeakFeature';

const SHORTCUTS = {
  speakClipboard: 'Control+Alt+S',
  speakSelection: '',
  togglePlayback: 'Control+Alt+P',
  stop: 'Control+Alt+.',
};

/** `taken`: accelerators another app holds. */
function fakeGlobalShortcut(taken: string[] = []) {
  const held = new Map<string, () => void>();
  return {
    held,
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (accelerator === 'bogus') throw new TypeError('conversion failure');
      if (taken.includes(accelerator)) return false;
      held.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string) => void held.delete(accelerator)),
    isRegistered: (accelerator: string) => held.has(accelerator),
  };
}

function setup(taken?: string[]) {
  const globalShortcut = fakeGlobalShortcut(taken);
  const deps = {
    supervisor: Object.assign(new EventEmitter(), {
      status: () => ({ state: 'running', port: 5002 }),
      start: vi.fn(),
    }) as unknown as SpeakFeatureDeps['supervisor'],
    getWindow: vi.fn(() => ({
      webContents: { isCrashed: () => false, reload: vi.fn(), send: vi.fn() },
    })),
    globalShortcut,
    readClipboard: () => 'from the clipboard',
    readSelection: vi.fn<SpeakFeatureDeps['readSelection']>(async () => ({ text: 'selected' })),
    sendPlayerCommand: vi.fn(),
    showFailure: vi.fn(),
  };
  const feature = new SpeakFeature(deps);
  feature.applySettings({ shortcuts: SHORTCUTS });
  return { feature, deps, globalShortcut };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('shortcuts', () => {
  it('registers the set ones and reports each', () => {
    const { feature, globalShortcut } = setup(['Control+Alt+P']);
    expect([...globalShortcut.held.keys()]).toEqual(['Control+Alt+S', 'Control+Alt+.']);
    expect(feature.shortcuts.status()).toEqual({
      speakClipboard: 'ok',
      speakSelection: 'off',
      togglePlayback: 'failed',
      stop: 'ok',
    });
  });

  it('re-registers when a shortcut changes, and only then', () => {
    const { feature, globalShortcut } = setup();
    globalShortcut.register.mockClear();
    feature.applySettings({ shortcuts: { ...SHORTCUTS } });
    expect(globalShortcut.register).not.toHaveBeenCalled();

    feature.applySettings({ shortcuts: { ...SHORTCUTS, speakClipboard: 'F6', stop: 'bogus' } });
    expect([...globalShortcut.held.keys()]).toEqual(['F6', 'Control+Alt+P']);
    expect(feature.shortcuts.status()).toMatchObject({ speakClipboard: 'ok', stop: 'failed' });
  });

  it('lets go of all of them while one is recorded, then takes the new set', () => {
    const { feature, globalShortcut } = setup();
    feature.shortcuts.setRecording(true);
    expect(globalShortcut.held.size).toBe(0);
    expect(feature.shortcuts.status().stop).toBe('ok');
    feature.applySettings({ shortcuts: { ...SHORTCUTS, stop: 'F7' } });
    expect(globalShortcut.held.size).toBe(0);
    feature.shortcuts.setRecording(false);
    expect([...globalShortcut.held.keys()]).toEqual(['Control+Alt+S', 'Control+Alt+P', 'F7']);
  });

  it('runs the action of each', async () => {
    const { feature, deps, globalShortcut } = setup();
    feature.applySettings({ shortcuts: { ...SHORTCUTS, speakSelection: 'F8' } });
    const press = async (accelerator: string) => {
      globalShortcut.held.get(accelerator)?.();
      await settle();
    };

    await press('Control+Alt+S');
    expect(feature.service.take()).toEqual({ text: 'from the clipboard', source: 'clipboard' });
    await press('F8');
    expect(feature.service.take()).toEqual({ text: 'selected', source: 'selection' });
    await press('Control+Alt+P');
    await press('Control+Alt+S');
    await press('Control+Alt+.');
    expect(feature.service.take()).toBeNull();
    expect(deps.sendPlayerCommand.mock.calls).toEqual([
      [{ command: 'toggle' }],
      [{ command: 'stop' }],
    ]);
  });
});

it('shows why the selection could not be read', async () => {
  const { feature, deps } = setup();
  const failure = { code: 'selection_empty', message: 'No text is selected.' };
  deps.readSelection.mockResolvedValueOnce({ failure });
  await feature.speakSelection();
  expect(deps.showFailure).toHaveBeenCalledWith(failure);
  expect(deps.getWindow).not.toHaveBeenCalled();
});

describe('while the selection is being read', () => {
  function reading() {
    const t = setup();
    let finish!: (result: Awaited<ReturnType<SpeakFeatureDeps['readSelection']>>) => void;
    t.deps.readSelection.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const done = t.feature.speakSelection();
    return { ...t, end: (result: Parameters<typeof finish>[0]) => (finish(result), done) };
  }

  it('Stop drops it, with its failure', async () => {
    for (const result of [{ text: 'selected' }, { failure: { code: 'x', message: 'x' } }]) {
      const { feature, deps, end } = reading();
      feature.stop();
      await end(result);
      expect(feature.service.take()).toBeNull();
      expect(deps.showFailure).not.toHaveBeenCalled();
    }
  });

  it('a newer link wins', async () => {
    const { feature, end } = reading();
    feature.handleUrl('freekoko://speak?text=newer');
    await end({ text: 'selected' });
    expect(feature.service.take()).toEqual({ text: 'newer', source: 'url' });
  });

  it('Speak Clipboard, a second read and unrelated links change nothing', async () => {
    const { feature, deps, end } = reading();
    feature.speakClipboard('tray');
    await feature.speakSelection();
    feature.speakClipboard('tray');
    feature.handleUrl('freekoko://toggle');
    await settle();
    expect(deps.readSelection).toHaveBeenCalledTimes(1);
    expect(feature.service.take()).toBeNull();
    await end({ text: 'selected' });
    expect(feature.service.take()).toEqual({ text: 'selected', source: 'selection' });
    feature.speakClipboard('tray');
    await settle();
    expect(feature.service.take()).toEqual({ text: 'from the clipboard', source: 'tray' });
  });
});

it('links speak, pause, stop, or show a failure', async () => {
  const { feature, deps } = setup();
  feature.handleUrl('freekoko://speak?text=hi');
  await settle();
  expect(feature.service.take()).toEqual({ text: 'hi', source: 'url' });
  expect(deps.showFailure).toHaveBeenLastCalledWith(null);
  feature.handleUrl('freekoko://toggle');
  feature.handleUrl('freekoko://stop');
  expect(deps.sendPlayerCommand).toHaveBeenCalledTimes(2);
  feature.handleUrl('freekoko://settings');
  expect(deps.showFailure).toHaveBeenLastCalledWith(
    expect.objectContaining({ code: 'invalid_url' })
  );
});
