import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { ShellStatus } from '../components/ShellStatus';
import { useAudiobookSync } from '../hooks/useAudiobookSync';
import type {
  AudiobookFileState,
  AudiobookProgressEvent,
  AudiobookState,
  IpcError,
} from '../lib/types';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { stubPopover } from '../test/popover';
import { AudiobookView } from './AudiobookView';

const start = vi.fn();
const cancel = vi.fn();
const getState = vi.fn();
const chooseFiles = vi.fn();
const openPath = vi.fn();
const setSettings = vi.fn();
let emit: (state: AudiobookState) => void;
let finish: (result: unknown) => void;

beforeEach(() => {
  stubPopover();
  vi.resetAllMocks();
  start.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  cancel.mockResolvedValue({ ok: true });
  getState.mockResolvedValue(null);
  openPath.mockResolvedValue({ ok: true });
  useAppStore.setState({
    status: { state: 'running', port: 5002 },
    currentTab: 'audiobook',
    audiobook: null,
  });
  useCatalogStore.setState({ catalog: fullCatalog, live: true, error: null });
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    defaultVoice: 'kartoffel-nano:m10',
    params: { 'kartoffel-nano': { strength: 0.5 } },
  });
  window.electronAPI = {
    audiobook: { chooseFiles, start, cancel, getState },
    settings: {
      set: setSettings,
      getAll: async () => ({ defaultSpeed: 1.2 }),
      chooseDirectory: async () => ({ ok: true, path: '/out' }),
      openPath,
    },
    getPathForFile: (file: File) => `/drop/${file.name}`,
    onSettingsChanged: () => () => undefined,
    onAudiobookProgress: (cb: (e: AudiobookProgressEvent) => void) => {
      emit = (state) => act(() => cb({ state } as AudiobookProgressEvent));
      return () => undefined;
    },
  } as unknown as Window['electronAPI'];
});

afterEach(cleanup);

/** The view with the parts of the shell it relies on. */
function Shell() {
  useAudiobookSync();
  return (
    <>
      <AudiobookView />
      <ShellStatus />
    </>
  );
}

const show = async () => {
  render(<Shell />);
  await act(async () => undefined);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => act(async () => button(name).click());
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init }));
const add = async (...files: string[]) => {
  chooseFiles.mockResolvedValueOnce(files);
  await click(/^(Choose Text|Add) Files/);
};
const rows = () => within(screen.getByRole('list', { name: 'Files' })).getAllByRole('listitem');
const names = () => rows().map((r) => r.querySelector('.file-name')!.textContent);
const statuses = () => rows().map((r) => r.querySelector('.file-status')!.textContent);
const drop = (...files: string[]) =>
  act(async () => {
    fireEvent.drop(document.querySelector('.audiobook-view')!, {
      dataTransfer: { types: ['Files'], files: files.map((n) => new File(['x'], n)) },
    });
  });

function job(files: Partial<AudiobookFileState>[], more: Partial<AudiobookState> = {}) {
  return {
    running: true,
    files: files.map((f, i) => ({ path: `/a/${i + 1}.txt`, status: 'waiting', ...f })),
    outDir: '/out',
    voice: 'af_heart',
    model: 'kokoro',
    speed: 0.8,
    params: {},
    fileIndex: 0,
    total: files.length,
    ...more,
  } as AudiobookState;
}

describe('the file list', () => {
  it('starts as a drop zone, and ⌘O chooses files', async () => {
    await show();
    expect(screen.getByRole('heading', { name: 'Drop text files here' })).toBeInTheDocument();
    chooseFiles.mockResolvedValueOnce(['/a/1.txt']);
    await press('o', { metaKey: true });
    expect(names()).toEqual(['1.txt']);
    act(() => useAppStore.setState({ currentTab: 'history' }));
    await press('o', { metaKey: true });
    expect(chooseFiles).toHaveBeenCalledTimes(1);
  });

  it('sorts naturally, drops duplicates and keeps an order made by hand', async () => {
    await show();
    await add('/a/10.txt', '/a/2.txt');
    await add('/a/1.txt', '/a/2.txt');
    expect(names()).toEqual(['1.txt', '2.txt', '10.txt']);
    await click('Move Up 10.txt');
    await add('/a/0.txt');
    expect(names()).toEqual(['1.txt', '10.txt', '2.txt', '0.txt']);
  });

  it('takes dropped text files and ignores others with a notice', async () => {
    await show();
    await drop('b.MD', 'cover.png', 'a.txt');
    expect(names()).toEqual(['a.txt', 'b.MD']);
    expect(screen.getByRole('alert')).toHaveTextContent('Only text files can be added.');
    await drop('c.txt');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps files dropped while a chooser is open', async () => {
    await show();
    let choose!: (files: string[]) => void;
    chooseFiles.mockReturnValueOnce(new Promise((resolve) => (choose = resolve)));
    await click(/^Choose Text Files/);
    await drop('1.txt');
    await act(async () => choose(['/a/2.txt']));
    expect(names()).toEqual(['1.txt', '2.txt']);

    let chooseDir!: (result: unknown) => void;
    window.electronAPI.settings.chooseDirectory = () =>
      new Promise((resolve) => (chooseDir = resolve as typeof chooseDir));
    await click('Choose…');
    await drop('3.txt');
    await act(async () => chooseDir({ ok: true, path: '/out' }));
    expect(names()).toEqual(['1.txt', '2.txt', '3.txt']);
    expect(screen.getByText('Output: /out')).toBeInTheDocument();
  });

  it('moves and removes by button, keeping focus in the list', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt', '/a/3.txt');
    expect(button('Move Up 1.txt')).toBeDisabled();
    expect(button('Move Down 3.txt')).toBeDisabled();
    button('Move Down 2.txt').focus();
    await click('Move Down 2.txt');
    expect(names()).toEqual(['1.txt', '3.txt', '2.txt']);
    expect(rows()[2]).toHaveFocus();
    await click('Remove 2.txt');
    expect(rows()[1]).toHaveFocus();
    await click('Remove 1.txt');
    await click('Remove 3.txt');
    expect(button(/Choose Text Files/)).toHaveFocus();
  });

  it('moves the focused row with ⌥↑ and ⌥↓', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    act(() => rows()[1].focus());
    await press('ArrowUp', { altKey: true });
    expect(names()).toEqual(['2.txt', '1.txt']);
    expect(rows()[0]).toHaveFocus();
    await press('ArrowUp', { altKey: true });
    await press('ArrowDown');
    expect(names()).toEqual(['2.txt', '1.txt']);
    await press('ArrowDown', { altKey: true });
    expect(names()).toEqual(['1.txt', '2.txt']);
  });

  it('cannot be changed while a job runs', async () => {
    getState.mockResolvedValue(job([{ status: 'converting' }, {}]));
    await show();
    for (const name of [/^Move/, /^Remove/, /^Add Files/, /^Choose…/]) {
      for (const b of screen.getAllByRole('button', { name })) expect(b).toBeDisabled();
    }
    act(() => rows()[1].focus());
    await press('ArrowUp', { altKey: true });
    await press('o', { metaKey: true });
    await drop('new.txt');
    expect(names()).toEqual(['1.txt', '2.txt']);
    expect(chooseFiles).not.toHaveBeenCalled();
  });
});

describe('starting and stopping', () => {
  it('needs a file, a folder and the server', async () => {
    await show();
    const hint = () => screen.queryByText('Choose an output folder to continue.');
    const convert = () => button(/^Convert/);
    expect(convert()).toHaveAttribute('aria-disabled', 'true');
    expect(hint()).toBeNull();
    await add('/a/1.txt');
    expect(hint()).toBeInTheDocument();
    await click(/^Convert/);
    await press('Enter', { metaKey: true });
    expect(start).not.toHaveBeenCalled();
    await click('Choose…');
    expect(hint()).toBeNull();
    expect(screen.getByText('Output: /out')).toBeInTheDocument();
    expect(convert()).toHaveAttribute('aria-disabled', 'false');
    act(() => useAppStore.setState({ status: { state: 'idle', port: 5002 } }));
    expect(convert()).toHaveAttribute('aria-disabled', 'true');
  });

  it('sends the voice, model and parameters, then becomes Stop', async () => {
    await show();
    await add('/a/1.txt');
    await click('Choose…');
    await press('Enter', { metaKey: true });
    expect(start).toHaveBeenCalledWith({
      files: ['/a/1.txt'],
      outDir: '/out',
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1.2,
      params: { emotion: 'neutral', strength: 0.5 },
    });
    expect(useVoiceStore.getState().recents).toEqual(['kartoffel-nano:m10']);
    await press('Enter', { metaKey: true });
    expect(start).toHaveBeenCalledTimes(1);

    await click('Stop');
    await press('Escape');
    await press('.', { metaKey: true });
    expect(cancel).toHaveBeenCalledTimes(3);
    emit(job([{}], { running: false }));
    await act(async () => finish({ ok: true, cancelled: true, written: 0, skipped: 0 }));
    expect(button(/^Convert/)).toBeInTheDocument();
    expect(document.querySelector('.audiobook-job')).toHaveTextContent('Stopped. 0 of 1 converted.');
    await press('Escape');
    expect(cancel).toHaveBeenCalledTimes(3);
  });

  it('says why a job could not start, without the raw message', async () => {
    await show();
    await add('/a/1.txt');
    await click('Choose…');
    await click(/^Convert/);
    await act(async () => finish({ error: 'ipc_failed', message: 'EPIPE' } satisfies IpcError));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Couldn't convert the files\. Something went wrong\. See Logs for details\.$/
    );
  });
});

describe('job state', () => {
  it('shows a running job after a reload, with its own voice', async () => {
    getState.mockResolvedValue(
      job(
        [
          { status: 'done', durationSeconds: 252.4 },
          { status: 'skipped' },
          { status: 'failed', message: 'File is empty.' },
          { status: 'converting' },
          {},
        ],
        { fileIndex: 3, chunkIndex: 2, chunkTotal: 4 }
      )
    );
    await show();
    expect(statuses()).toEqual([
      'Done · 4:12',
      'Skipped · already converted',
      'Failed: File is empty.',
      'Converting · part 3 of 4',
      'Waiting',
    ]);
    expect(screen.getByText('Chapter 4 of 5 · part 3 of 4')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Overall progress' })).toHaveAttribute(
      'aria-valuenow',
      '75'
    );
    expect(button('Stop')).toBeInTheDocument();
    expect(button(/Heart/)).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Speed' })).toHaveValue('0.8');
  });

  it.each([
    ["read failed: ENOENT: no such file, open '/a'", "The file couldn't be read."],
    ["ENOSPC: no space left on device, write", "The audio file couldn't be saved."],
    ['terminated', 'The speech server stopped responding.'],
    ['Engine error: The operation failed.', 'Something went wrong. See Logs for details.'],
    ['Text exceeds 100000 character limit.', 'Text exceeds 100000 character limit.'],
  ])('words the failure "%s"', async (message, expected) => {
    getState.mockResolvedValue(job([{ status: 'failed', message }], { running: false }));
    await show();
    expect(statuses()).toEqual([`Failed: ${expected}`]);
  });

  it('announces each chapter and the end, and offers the folder', async () => {
    await show();
    const said = () => screen.getByRole('status').textContent;
    emit(job([{ status: 'converting' }, {}]));
    emit(job([{ status: 'done', durationSeconds: 1 }, { status: 'converting' }], { fileIndex: 1 }));
    expect(said()).toBe('Chapter 1 of 2 converted');
    emit(
      job([{ status: 'done', durationSeconds: 1 }, { status: 'skipped' }], {
        fileIndex: 1,
        running: false,
      })
    );
    expect(said()).toBe('2 files converted');
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent('2 files converted');
    openPath.mockResolvedValueOnce({ error: 'open_path_failed', message: 'x' });
    await click('Show in Finder');
    expect(openPath).toHaveBeenCalledWith('/out');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open the output folder.");
  });

  it('retries a partly failed job as it was', async () => {
    getState.mockResolvedValue(
      job([{ status: 'done' }, { status: 'failed', message: 'File is empty.' }], {
        running: false,
        fileIndex: 1,
      })
    );
    await show();
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent(
      '1 of 2 converted. 1 failed.'
    );
    await click('Retry Failed');
    expect(start).toHaveBeenCalledWith({
      files: ['/a/1.txt', '/a/2.txt'],
      outDir: '/out',
      model: 'kokoro',
      voice: 'af_heart',
      speed: 0.8,
      params: {},
    });
  });

  it.each([
    [
      'sidecar_unreachable',
      'Stopped because the server became unavailable. Start the job again to resume.',
    ],
    [
      'model_not_loaded',
      "Stopped because this voice isn't available yet. If this doesn't change, check the Logs.",
    ],
  ])('says once why a job stopped (%s)', async (error, message) => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Choose…');
    await click(/^Convert/);
    emit(job([{ status: 'done' }, { message }], { running: false, fileIndex: 1 }));
    await act(async () => finish({ error, message }));
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent(
      `${message} 1 of 2 converted.`
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('forgets statuses and the summary where the list no longer matches the job', async () => {
    getState.mockResolvedValue(
      job([{ status: 'done' }, { status: 'done' }, { status: 'done' }], { running: false })
    );
    await show();
    expect(screen.getByText('3 files converted', { selector: '.audiobook-outcome' })).toBeVisible();
    await click('Move Up 3.txt');
    expect(statuses()).toEqual(['Done · 0:00', 'Waiting', 'Waiting']);
    expect(document.querySelector('.audiobook-outcome')).toBeNull();
  });
});

it('leaves a server failure to the notice strip, except where there is none', async () => {
  await show();
  const crashed = { state: 'crashed', port: 5002 } as const;
  act(() => useAppStore.setState({ status: crashed }));
  expect(screen.getByRole('alert')).toHaveTextContent('The speech server quit unexpectedly.');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  act(() => useAppStore.setState({ status: { state: 'running', port: 5002 }, currentTab: 'logs' }));
  act(() => useAppStore.setState({ status: crashed }));
  expect(screen.getByRole('status')).toHaveTextContent('The speech server quit unexpectedly.');
});

it('saves a changed speed as the default, and reports a failure', async () => {
  setSettings.mockResolvedValue({ error: 'invalid_settings', message: 'Bad speed.' });
  await show();
  fireEvent.change(screen.getByRole('slider', { name: 'Speed' }), { target: { value: '1.5' } });
  expect(setSettings).not.toHaveBeenCalled();
  expect(
    await screen.findByText("Couldn't save this speed as the default. This value isn't allowed.")
  ).toBeInTheDocument();
  expect(setSettings.mock.calls).toEqual([[{ defaultSpeed: 1.5 }]]);
});
