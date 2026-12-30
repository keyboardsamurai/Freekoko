import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { SettingsView } from './SettingsView';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { stubPopover } from '../test/popover';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import type { AppSettings } from '@shared/types';

// --- electronAPI stub ---------------------------------------------------

type Api = Window['electronAPI'];

function makeApi(overrides: Partial<AppSettings> = {}): Api {
  let current: AppSettings = {
    port: 5002,
    outputDir: '/tmp/freekoko/history',
    defaultVoice: 'kokoro:af_heart',
    defaultSpeed: 1.0,
    launchOnLogin: false,
    autoStartServer: true,
    shortcuts: { speakClipboard: '', speakSelection: '', togglePlayback: '', stop: '' },
    pronunciations: [],
    voiceBlends: [],
    ...overrides,
  };
  const listeners: Array<(s: AppSettings) => void> = [];
  return {
    supervisor: {
      start: vi.fn().mockResolvedValue({ state: 'running', port: current.port }),
      stop: vi.fn().mockResolvedValue({ state: 'idle', port: current.port }),
      restart: vi
        .fn()
        .mockResolvedValue({ state: 'running', port: current.port }),
      status: vi
        .fn()
        .mockResolvedValue({ state: 'running', port: current.port }),
    },
    tts: {
      generate: vi.fn(),
      generateStream: vi.fn(),
      abort: vi.fn(),
      voices: vi.fn().mockResolvedValue([]),
      models: vi.fn().mockResolvedValue([]),
    },
    history: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      delete: vi.fn(),
      saveWav: vi.fn(),
      readWav: vi.fn(),
      clear: vi.fn(),
    },
    settings: {
      get: vi
        .fn()
        .mockImplementation((key: keyof AppSettings) => current[key]) as Api['settings']['get'],
      set: vi.fn().mockImplementation(async (patch: Partial<AppSettings>) => {
        current = { ...current, ...patch };
        listeners.forEach((cb) => cb(current));
        return current;
      }) as Api['settings']['set'],
      getAll: vi.fn().mockImplementation(async () => current) as Api['settings']['getAll'],
      chooseDirectory: vi
        .fn()
        .mockResolvedValue({ ok: true, path: '/Users/me/Desktop/kokoro' }),
      openPath: vi.fn().mockResolvedValue({ ok: true }),
    },
    logs: {
      recent: vi.fn().mockResolvedValue([]),
      clear: vi.fn().mockResolvedValue({ ok: true as const }),
    },
    window: {
      showMain: vi.fn().mockResolvedValue({ ok: true as const }),
    },
    app: {
      getVersion: vi.fn().mockResolvedValue('0.1.0'),
      openUrl: vi.fn().mockResolvedValue({ ok: true }),
      openNotices: vi.fn().mockResolvedValue({ ok: true as const }),
    },
    getPathForFile: () => '',
    onServerStatus: () => () => undefined,
    onLogLine: () => () => undefined,
    onSettingsChanged: (cb) => {
      listeners.push(cb);
      return () => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
    onTtsProgress: () => () => undefined,
    onNavigate: () => () => undefined,
  } satisfies Api;
}

async function show(pane = 'General') {
  render(<SettingsView />);
  // The panes are there before the settings; wait for those.
  await screen.findAllByRole('heading', { level: 3 });
  fireEvent.click(screen.getByRole('radio', { name: pane }));
}
const headings = () =>
  screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const saved = () => vi.mocked(window.electronAPI.settings.set).mock.calls.map(([patch]) => patch);

describe('SettingsView', () => {
  beforeEach(() => {
    stubPopover();
    useCatalogStore.setState({ catalog: fullCatalog });
    useVoiceStore.setState({ defaultVoice: 'kokoro:af_heart' });
    useAppStore.setState({
      currentTab: 'settings',
      pendingSection: null,
      status: { state: 'running', port: 5002 },
    });
    window.electronAPI = makeApi();
  });

  afterEach(() => {
    cleanup();
    // @ts-expect-error — test cleanup
    delete window.electronAPI;
  });

  it('has everyday settings first and the rest in panes', async () => {
    await show();
    expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).labels![0]!.textContent)).toEqual(
      ['General', 'Pronunciation', 'Shortcuts', 'Advanced', 'About']
    );
    expect(headings()).toEqual(['Voice and speed', 'Saving', 'Startup']);
    for (const [pane, expected] of [
      ['Pronunciation', ['Pronunciation']],
      ['Shortcuts', ['Shortcuts']],
      ['Advanced', ['Speech server', 'Other apps and scripts']],
      ['About', ['About']],
    ] as const) {
      fireEvent.click(screen.getByRole('radio', { name: pane }));
      expect(headings()).toEqual(expected);
      await act(async () => {});
    }
  });

  it('opens the port for the section "server", ready to be typed over', async () => {
    await show();
    act(() => useAppStore.getState().setTab('settings', 'server'));
    const port = await screen.findByLabelText<HTMLInputElement>('Port');
    expect(port).toHaveFocus();
    expect(port).toHaveValue(5002);
    expect(useAppStore.getState().pendingSection).toBeNull();
    // A section nobody knows must not stay pending.
    act(() => useAppStore.getState().setTab('settings', 'nothing'));
    expect(useAppStore.getState().pendingSection).toBeNull();
  });

  describe('the port', () => {
    const type = async (value: string) => {
      await show('Advanced');
      const input = screen.getByLabelText<HTMLInputElement>('Port');
      input.focus();
      fireEvent.change(input, { target: { value } });
      return input;
    };

    it.each(['Return', 'leaving'])('is saved by %s', async (how) => {
      const input = await type('5099');
      expect(saved()).toEqual([]);
      if (how === 'Return') fireEvent.keyDown(input, { key: 'Enter' });
      else fireEvent.blur(input);
      await waitFor(() => expect(saved()).toEqual([{ port: 5099 }]));
      expect(input).toHaveValue(5099);
      expect(screen.getByLabelText('Port')).toBe(input);
      // Only now, when it is saved, is there something to restart for.
      expect(await screen.findByText(/The server still uses port 5002/)).toBeInTheDocument();
    });

    it.each([
      ['42', 'Enter a port between 1024 and 65535.'],
      ['70000', 'Enter a port between 1024 and 65535.'],
      ['5000.5', 'Enter a port between 1024 and 65535.'],
      ['', 'Enter a port between 1024 and 65535.'],
      ['6000', 'That port is reserved. Choose another.'],
    ])('goes back from "%s" on leaving, and says why', async (value, reason) => {
      const input = await type(value);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(screen.getByRole('alert')).toHaveTextContent(reason);
      expect(input).toBeInvalid();
      fireEvent.blur(input);
      expect(screen.getByRole('alert')).toHaveTextContent(`Kept 5002. ${reason}`);
      expect(input).toHaveValue(5002);
      expect(input).toBeValid();
      expect(saved()).toEqual([]);
    });

    it('goes back when saving fails', async () => {
      const input = await type('5099');
      vi.mocked(window.electronAPI.settings.set).mockResolvedValue({ error: 'invalid_settings' });
      fireEvent.blur(input);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't save. This value isn't allowed."
      );
      expect(input).toHaveValue(5002);
    });
  });

  it.each([
    ['running', 'Restart Server', 'restart'],
    ['crashed', 'Restart Server', 'restart'],
    ['idle', 'Start Server', 'start'],
    ['port_in_use', 'Start Server', 'start'],
    ['starting', 'Restart Server', null],
  ] as const)('while the server is %s, offers %s', async (state, name, call) => {
    useAppStore.setState({ status: { state, port: 5002 } });
    await show('Advanced');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
    const { start, restart } = window.electronAPI.supervisor;
    expect(start).toHaveBeenCalledTimes(call === 'start' ? 1 : 0);
    expect(restart).toHaveBeenCalledTimes(call === 'restart' ? 1 : 0);
  });

  it('saves a checkbox at once', async () => {
    await show();
    fireEvent.click(screen.getByLabelText('Launch freekoko at login'));
    await waitFor(() => expect(saved()).toEqual([{ launchOnLogin: true }]));
    fireEvent.click(screen.getByRole('radio', { name: 'Advanced' }));
    fireEvent.click(screen.getByLabelText('Start the server when freekoko opens'));
    await waitFor(() => expect(saved()).toContainEqual({ autoStartServer: false }));
  });

  it('chooses the voice with the picker every view has', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: /^Voice Heart/ }));
    fireEvent.click(await screen.findByRole('option', { name: /Alice/ }));
    await waitFor(() => expect(saved()).toEqual([{ defaultVoice: 'kokoro:bf_alice' }]));
  });

  it('saves the speed once it comes to rest, even if the pane is left', async () => {
    await show();
    const slider = screen.getByRole('slider', { name: 'Speed' });
    fireEvent.change(slider, { target: { value: '1.3' } });
    fireEvent.change(slider, { target: { value: '1.4' } });
    expect(slider).toHaveAttribute('aria-valuetext', '1.4×');
    fireEvent.click(screen.getByRole('radio', { name: 'About' }));
    await waitFor(() => expect(saved()).toEqual([{ defaultSpeed: 1.4 }]));
  });

  it('follows a speed changed elsewhere', async () => {
    await show();
    await act(async () => void (await window.electronAPI.settings.set({ defaultSpeed: 1.3 })));
    expect(screen.getByRole('slider')).toHaveValue('1.3');
  });

  it('puts the speed back when saving fails', async () => {
    await show();
    vi.mocked(window.electronAPI.settings.set).mockResolvedValue({ error: 'invalid_settings' });
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1.4' } });
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save.");
    expect(screen.getByRole('slider')).toHaveValue('1');
  });

  it('Change… button invokes chooseDirectory and persists the result', async () => {
    render(<SettingsView />);
    const change = await screen.findByRole('button', { name: /Change…/i });
    fireEvent.click(change);
    await waitFor(() =>
      expect(window.electronAPI.settings.chooseDirectory).toHaveBeenCalled()
    );
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        outputDir: '/Users/me/Desktop/kokoro',
      })
    );
  });

  it('names the folder and shows it in Finder', async () => {
    await show();
    expect(screen.getByText('history')).toHaveAttribute('title', '/tmp/freekoko/history');
    fireEvent.click(screen.getByRole('button', { name: 'Show in Finder' }));
    await waitFor(() =>
      expect(window.electronAPI.settings.openPath).toHaveBeenCalledWith('/tmp/freekoko/history')
    );
  });

  it('puts a checkbox back when saving throws, and clears the alert after a success', async () => {
    vi.mocked(window.electronAPI.settings.set).mockRejectedValueOnce(new Error('EPIPE'));
    render(<SettingsView />);
    const box = await screen.findByLabelText('Launch freekoko at login');
    fireEvent.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't save. Something went wrong. See Logs for details."
    );
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('credits both models and opens the bundled licenses', async () => {
    await show('About');
    const about = (await screen.findByRole('heading', { name: 'About' })).closest('section')!;
    expect(await screen.findByText('freekoko · v0.1.0')).toBeInTheDocument();
    for (const text of [
      'Kokoro for English and Kartoffel-TinyVoca-Nano for German',
      'Sebastian Bodza · CC BY 4.0',
      'dizione, tiny-voca · Apache 2.0',
      'Microsoft · MIT',
      'hexgrad / Kokoro-82M · Apache 2.0',
      'keyboardsamurai / kokoro-voice · MIT',
      'freekoko contributors · MIT',
    ]) {
      expect(about).toHaveTextContent(text);
    }
    expect(screen.getByRole('link', { name: 'Sebastian Bodza' })).toHaveAttribute(
      'href',
      'https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano'
    );

    const licenses = screen.getByRole('button', { name: 'Licenses of Included Software' });
    fireEvent.click(licenses);
    await waitFor(() => expect(window.electronAPI.app.openNotices).toHaveBeenCalledWith());
    vi.mocked(window.electronAPI.app.openNotices).mockResolvedValue({ error: 'open_path_failed' });
    fireEvent.click(licenses);
    expect(await screen.findByRole('alert')).toHaveTextContent('open the licenses');

    fireEvent.click(screen.getByRole('link', { name: 'Report a Problem' }));
    await waitFor(() =>
      expect(window.electronAPI.app.openUrl).toHaveBeenCalledWith(
        'https://github.com/keyboardsamurai/freekoko/issues'
      )
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
