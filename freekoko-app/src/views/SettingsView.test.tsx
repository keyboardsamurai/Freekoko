import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { SettingsView } from './SettingsView';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useCatalogStore } from '../store/useCatalogStore';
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

describe('SettingsView', () => {
  beforeEach(() => {
  useCatalogStore.setState({ catalog: fullCatalog });
    window.electronAPI = makeApi();
  });

  afterEach(() => {
    cleanup();
    // @ts-expect-error — test cleanup
    delete window.electronAPI;
  });

  it('renders all four sections + About', async () => {
    render(<SettingsView />);
    // Wait for hydrate
    await waitFor(() =>
      expect(screen.getByLabelText(/HTTP port/i)).toBeInTheDocument()
    );
    expect(
      screen.getByRole('heading', { level: 3, name: /Server/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 3,
        name: /Generation defaults/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: /Storage/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: /System/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: /About/i })
    ).toBeInTheDocument();
  });

  it('hydrates the port input with current settings', async () => {
    render(<SettingsView />);
    await waitFor(() =>
      expect(screen.getByLabelText(/HTTP port/i)).toHaveValue(5002)
    );
  });

  it('save-on-blur persists a valid port change via IPC', async () => {
    render(<SettingsView />);
    const input = await screen.findByLabelText(/HTTP port/i);
    fireEvent.change(input, { target: { value: '5099' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        port: 5099,
      })
    );
  });

  it('rejects out-of-range port values with an inline error', async () => {
    render(<SettingsView />);
    const input = await screen.findByLabelText(/HTTP port/i);
    fireEvent.change(input, { target: { value: '42' } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /between 1024 and 65535/i
    );
    expect(window.electronAPI.settings.set).not.toHaveBeenCalledWith(
      expect.objectContaining({ port: 42 })
    );
  });

  it('rejects a port that fetch refuses to connect to', async () => {
    render(<SettingsView />);
    const input = await screen.findByLabelText(/HTTP port/i);
    fireEvent.change(input, { target: { value: '6000' } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That port is reserved. Choose another.'
    );
    expect(window.electronAPI.settings.set).not.toHaveBeenCalled();
  });

  it('shows the restart warning when the draft port differs from the running port', async () => {
    render(<SettingsView />);
    const input = await screen.findByLabelText(/HTTP port/i);
    fireEvent.change(input, { target: { value: '5050' } });
    // Draft differs from running (5002 from hydrate), warning should appear.
    expect(
      await screen.findByText(/Port change takes effect on next server restart/i)
    ).toBeInTheDocument();
    const restart = screen.getByRole('button', { name: /Restart Server Now/i });
    fireEvent.click(restart);
    await waitFor(() =>
      expect(window.electronAPI.supervisor.restart).toHaveBeenCalled()
    );
  });

  it('checkbox toggles persist immediately (save-on-change)', async () => {
    render(<SettingsView />);
    const launchAtLogin = await screen.findByLabelText(/Launch freekoko at login/i);
    fireEvent.click(launchAtLogin);
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        launchOnLogin: true,
      })
    );

    const autoStart = screen.getByLabelText(
      /Automatically start the server when freekoko launches/i
    );
    fireEvent.click(autoStart);
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        autoStartServer: false,
      })
    );
  });

  it('voice select change is saved immediately', async () => {
    render(<SettingsView />);
    const select = await screen.findByLabelText(/Default voice/i);
    expect(select.querySelector('option[value="kokoro:bf_alice"]')).not.toBeNull();
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual([
      'British English · Kokoro',
      'American English · Kokoro',
      'German · Kartoffel TinyVoca Nano',
    ]);
    fireEvent.change(select, { target: { value: 'kokoro:bf_alice' } });
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        defaultVoice: 'kokoro:bf_alice',
      })
    );
  });

  it('offers no voices before a server has ever run', async () => {
    useCatalogStore.setState({ catalog: { models: [], voices: [] } });
    render(<SettingsView />);
    const select = await screen.findByLabelText(/Default voice/i);
    const options = select.querySelectorAll('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toBeDisabled();
    expect(options[0]).toHaveTextContent('Start the server to load voices');
  });

  it('speed input change is saved immediately', async () => {
    render(<SettingsView />);
    const speed = await screen.findByLabelText(/Default speed/i);
    fireEvent.change(speed, { target: { value: '1.4' } });
    await waitFor(() =>
      expect(window.electronAPI.settings.set).toHaveBeenCalledWith({
        defaultSpeed: 1.4,
      })
    );
  });

  it('clears the speed error when the speed is changed elsewhere', async () => {
    render(<SettingsView />);
    const speed = await screen.findByLabelText(/Default speed/i);
    fireEvent.change(speed, { target: { value: '9' } });
    fireEvent.blur(speed);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await act(async () => void (await window.electronAPI.settings.set({ defaultSpeed: 1.3 })));
    expect(speed).toHaveValue(1.3);
    expect(speed).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('Open Folder button calls openPath with the current output dir', async () => {
    render(<SettingsView />);
    const open = await screen.findByRole('button', { name: /Open Folder/i });
    fireEvent.click(open);
    await waitFor(() =>
      expect(window.electronAPI.settings.openPath).toHaveBeenCalledWith(
        '/tmp/freekoko/history'
      )
    );
  });

  it.each(['42', '70000', '5000.5', ''])('says which ports are allowed for "%s"', async (value) => {
    render(<SettingsView />);
    const input = await screen.findByLabelText('HTTP port');
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a port between 1024 and 65535.');
    expect(window.electronAPI.settings.set).not.toHaveBeenCalled();
  });

  it.each(['0.4', '2.1', ''])('never sends the speed "%s"', async (value) => {
    render(<SettingsView />);
    const input = await screen.findByLabelText('Default speed');
    fireEvent.change(input, { target: { value } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a speed between 0.5 and 2.0.');
    expect(window.electronAPI.settings.set).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP port', '5099', 5002],
    ['Default speed', '1.4', 1],
    ['Default voice', 'kokoro:bf_alice', 'kokoro:af_heart'],
  ])('puts %s back and says why when saving fails', async (label, value, before) => {
    vi.mocked(window.electronAPI.settings.set).mockResolvedValue({
      error: 'invalid_settings',
      message: 'Invalid value for x.',
    });
    render(<SettingsView />);
    const input = await screen.findByLabelText(label);
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't save. This value isn't allowed."
    );
    expect(input).toHaveValue(before);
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
    render(<SettingsView />);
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

    const licenses = screen.getByRole('button', { name: 'Licenses' });
    fireEvent.click(licenses);
    await waitFor(() => expect(window.electronAPI.app.openNotices).toHaveBeenCalledWith());
    vi.mocked(window.electronAPI.app.openNotices).mockResolvedValue({ error: 'open_path_failed' });
    fireEvent.click(licenses);
    expect(await screen.findByRole('alert')).toHaveTextContent('open the licenses');
  });
});
