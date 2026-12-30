import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { ShellStatus } from '../components/ShellStatus';
import { useAudiobookSync } from '../hooks/useAudiobookSync';
import type {
  AppSettings,
  AudiobookFileState,
  AudiobookProgressEvent,
  AudiobookState,
  IpcError,
} from '../lib/types';
import { friendlyError } from '../lib/errors';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useAppStore } from '../store/useAppStore';
import { useAudiobookStore } from '../store/useAudiobookStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { stubPopover } from '../test/popover';
import { AudiobookView } from './AudiobookView';

const start = vi.fn();
const cancel = vi.fn();
const getState = vi.fn();
const chooseFiles = vi.fn();
const openPath = vi.fn();
const importDoc = vi.fn();
const chooseCover = vi.fn();
const setSettings = vi.fn();
const confirm = vi.fn();
const choose = vi.fn();
const chooseDirectory = vi.fn();
const reveal = vi.fn();
let settingsChanged: (s: Partial<AppSettings>) => void;
let emit: (state: AudiobookState) => void;
let finish: (result: unknown) => void;

beforeEach(() => {
  stubPopover();
  vi.resetAllMocks();
  start.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  cancel.mockResolvedValue({ ok: true });
  getState.mockResolvedValue(null);
  openPath.mockResolvedValue({ ok: true });
  reveal.mockResolvedValue({ ok: true });
  chooseDirectory.mockResolvedValue({ ok: true, path: '/out' });
  choose.mockResolvedValue(null);
  useAudiobookStore.setState(useAudiobookStore.getInitialState(), true);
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
      chooseDirectory,
      openPath,
    },
    document: { import: importDoc },
    dialog: { chooseCover, confirm, choose },
    getPathForFile: (file: File) => `/drop/${file.name}`,
    file: { reveal },
    onSettingsChanged: (cb: typeof settingsChanged) => {
      settingsChanged = (s) => act(() => cb(s));
      return () => undefined;
    },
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
const rows = () => within(screen.getByRole('list', { name: 'Chapters' })).getAllByRole('listitem');
const names = () => rows().map((r) => r.querySelector('input')!.value);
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
    expect(screen.getByRole('heading', { name: 'Drop a book or text files here' })).toBeInTheDocument();
    chooseFiles.mockResolvedValueOnce(['/a/1.txt']);
    await press('o', { metaKey: true });
    expect(names()).toEqual(['1']);
    const sheet = document.body.appendChild(document.createElement('dialog'));
    sheet.setAttribute('open', '');
    await press('o', { metaKey: true });
    sheet.remove();
    act(() => useAppStore.setState({ currentTab: 'history' }));
    await press('o', { metaKey: true });
    expect(chooseFiles).toHaveBeenCalledTimes(1);
  });

  it('sorts naturally, drops duplicates and keeps an order made by hand', async () => {
    await show();
    await add('/a/10.txt', '/a/2.txt');
    await add('/a/1.txt', '/a/2.txt');
    expect(names()).toEqual(['1', '2', '10']);
    await click('Move Up 10');
    await add('/a/0.txt');
    expect(names()).toEqual(['1', '10', '2', '0']);
  });

  it('takes dropped text files and ignores others with a notice', async () => {
    await show();
    await drop('b.MD', 'cover.png', 'a.txt');
    expect(names()).toEqual(['a', 'b']);
    expect(screen.getByRole('alert')).toHaveTextContent(/^Some files were not added\. Use EPUB/);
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
    expect(names()).toEqual(['1', '2']);

    let chooseDir!: (result: unknown) => void;
    window.electronAPI.settings.chooseDirectory = () =>
      new Promise((resolve) => (chooseDir = resolve as typeof chooseDir));
    await click('Choose…');
    await drop('3.txt');
    await act(async () => chooseDir({ ok: true, path: '/out' }));
    expect(names()).toEqual(['1', '2', '3']);
    expect(screen.getByText('Save audio in: out')).toBeInTheDocument();
  });

  it('moves and removes by button, keeping focus in the list', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt', '/a/3.txt');
    expect(button('Move Up 1')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Move Down 3')).toHaveAttribute('aria-disabled', 'true');
    button('Move Down 2').focus();
    await click('Move Down 2');
    expect(names()).toEqual(['1', '3', '2']);
    // At the end now, but it keeps the focus.
    expect(button('Move Down 2')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Move Down 2')).toHaveFocus();
    await click('Remove 2');
    expect(rows()[1]).toHaveFocus();
    await click('Remove 1');
    await click('Remove 3');
    expect(button('Import Book…')).toHaveFocus();
  });

  it('moves the focused row with ⌥↑ and ⌥↓', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    act(() => rows()[1].focus());
    await press('ArrowUp', { altKey: true });
    expect(names()).toEqual(['2', '1']);
    expect(rows()[0]).toHaveFocus();
    await press('ArrowUp', { altKey: true });
    // Without ⌥, the arrow moves only the focus.
    await press('ArrowDown');
    expect(names()).toEqual(['2', '1']);
    expect(rows()[1]).toHaveFocus();
    await press('ArrowUp', { altKey: true });
    expect(names()).toEqual(['1', '2']);
  });

  it('is one Tab stop with the controls of one row; Delete removes that row', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt', '/a/3.txt');
    const stops = () =>
      rows().map((r) => [r, ...r.querySelectorAll<HTMLElement>('input, button')].filter((el) => el.tabIndex === 0).length);
    expect(stops()).toEqual([5, 0, 0]);
    act(() => rows()[0].focus());
    await press('ArrowDown');
    expect(rows()[1]).toHaveFocus();
    expect(stops()).toEqual([0, 5, 0]);

    // In a title the keys edit.
    screen.getByRole('textbox', { name: 'Title of chapter 2' }).focus();
    await press('Backspace');
    await press('ArrowDown');
    expect(screen.getByRole('textbox', { name: 'Title of chapter 2' })).toHaveFocus();
    expect(names()).toEqual(['1', '2', '3']);

    act(() => rows()[1].focus());
    await press('Backspace');
    expect(names()).toEqual(['1', '3']);
    expect(rows()[1]).toHaveFocus();
  });

  it('keeps the focus on Choose… when ⌘↩ starts the conversion', async () => {
    await show();
    await add('/a/1.txt');
    button('Choose…').focus();
    await click('Choose…');
    await press('Enter', { metaKey: true });
    expect(start).toHaveBeenCalledTimes(1);
    expect(button('Choose…')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Choose…')).toHaveFocus();
    chooseDirectory.mockClear();
    await click('Choose…');
    expect(chooseDirectory).not.toHaveBeenCalled();
  });

  it('leaves ⌥ and an arrow to a title being typed; ⌃⌘ moves the chapter', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    const title = screen.getByRole('textbox', { name: 'Title of chapter 2' });
    title.focus();
    await press('ArrowUp', { altKey: true });
    expect(names()).toEqual(['1', '2']);
    await press('ArrowUp', { ctrlKey: true, metaKey: true });
    expect(names()).toEqual(['2', '1']);
    expect(title).toHaveFocus();
  });

  it('cannot be changed while a job runs', async () => {
    getState.mockResolvedValue(job([{ status: 'converting' }, {}]));
    await show();
    for (const name of [/^Move/, /^Remove/, /^Add Files/, /^Choose…/]) {
      for (const b of screen.getAllByRole('button', { name })) expect(b).toHaveAttribute('aria-disabled', 'true');
    }
    act(() => rows()[1].focus());
    await press('ArrowUp', { altKey: true });
    await press('Backspace');
    await click('Remove 1');
    await press('o', { metaKey: true });
    await drop('new.txt');
    expect(names()).toEqual(['1', '2']);
    expect(chooseFiles).not.toHaveBeenCalled();
  });
});

describe('taking a removal back', () => {
  const undo = () => press('z', { metaKey: true });

  it('brings the last chapter removed back to its place, by button and by ⌘Z', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt', '/a/3.txt');
    act(() => rows()[1].focus());
    await press('Backspace');
    expect(document.querySelector('.studio-undo-text')).toHaveTextContent('“2” removed.');
    expect(button('Undo')).toBeInTheDocument();
    await undo();
    expect(names()).toEqual(['1', '2', '3']);
    expect(rows()[1]).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await click('Remove 1');
    await click('Remove 3');
    await click('Undo');
    // There is one step.
    expect(names()).toEqual(['2', '3']);
  });

  it('leaves ⌘Z to a title that was typed in since', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Remove 2');
    const title = screen.getByRole('textbox', { name: 'Title of chapter 1' });
    title.focus();
    fireEvent.input(title, { target: { value: 'Mine' } });
    await undo();
    expect(rows()).toHaveLength(1);
   
    expect(button('Undo')).toBeInTheDocument();
  });

  it('keeps the book when every chapter failed and was removed', async () => {
    getState.mockResolvedValue(
      job([{ status: 'failed' }, { status: 'failed' }], { running: false, wantsBook: true })
    );
    useAudiobookStore.setState({
      output: 'm4b',
      book: { title: 'Mine', author: 'Me', cover: '/c.png' },
      voice: 'kokoro:am_adam',
    });
    await show();
    confirm.mockResolvedValueOnce(true);
    await click('Remove Failed');
    expect(confirm.mock.lastCall![0]).toMatchObject({
      message: 'Remove the 2 chapters that failed?',
      confirmLabel: 'Remove',
    });
    expect(screen.getByRole('heading', { name: 'Drop a book or text files here' })).toBeInTheDocument();
    const kept = { book: { title: 'Mine', author: 'Me', cover: '/c.png' }, voice: 'kokoro:am_adam' };
    expect(useAudiobookStore.getState()).toMatchObject(kept);
    await click('Undo');
    expect(names()).toEqual(['1', '2']);
    expect(statuses()).toEqual([expect.stringMatching(/^Failed/), expect.stringMatching(/^Failed/)]);

    // The same files again, or better ones: the book is still the same.
    await click('Remove 1');
    await click('Remove 2');
    await add('/b/1.txt');
    expect(screen.getByRole('textbox', { name: 'Book title' })).toHaveValue('Mine');
    expect(screen.queryByText(/^This conversion is not finished/)).toBeNull();
  });

  it('is not saved', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Remove 2');
    await vi.waitFor(() => expect(localStorage.getItem('freekoko.audiobook')).toContain('/a/1.txt'));
    expect(localStorage.getItem('freekoko.audiobook')).not.toContain('undoable');
  });
});

describe('books', () => {
  const dir = '/data/imports/0a1b2c3d-1111-2222-3333-444455556666';
  const imported = {
    ok: true,
    book: {
      title: 'Emma',
      author: 'Jane Austen',
      chapters: [
        { title: 'Zero', path: `${dir}/001_Zero.txt`, chars: 1234 },
        { title: 'Alpha', path: `${dir}/002_Alpha.txt`, chars: 5 },
      ],
    },
  };
  const field = (name: string) => screen.getByRole('textbox', { name });
  const type = (name: string, value: string) =>
    fireEvent.change(field(name), { target: { value } });
  const importBook = async () => {
    importDoc.mockResolvedValueOnce(imported);
    await click('Import Book…');
  };

  it('imports by picker, saying so while it reads', async () => {
    await show();
    await add('/a/9.txt');
    await click('Choose…');
    choose.mockResolvedValueOnce(0);
    let read!: (result: unknown) => void;
    importDoc.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
    button('Import Book…').focus();
    await click('Import Book…');
    const view = document.querySelector('.audiobook-view');
    expect(view).toHaveAttribute('aria-busy', 'true');
    expect(button('Reading book…')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Reading book…')).toHaveFocus();
    await click('Reading book…');
    await click(/^Convert/);
    expect(importDoc.mock.calls).toEqual([[{ path: undefined, keep: ['/a/9.txt'] }]]);
    expect(start).not.toHaveBeenCalled();

    await act(async () => read(imported));
    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 2 chapters from “Emma”.'));
    expect(view).not.toHaveAttribute('aria-busy');
    expect(names()).toEqual(['9', 'Zero', 'Alpha']);
    expect(rows()[1]).toHaveTextContent('1,234 characters');
    expect(rows()[0]).not.toHaveTextContent('characters');
    // The book keeps its order, and later files follow it.
    await add('/a/1.txt');
    expect(names()).toEqual(['9', 'Zero', 'Alpha', '1']);
  });

  it('is the first thing the empty view offers, and keeps the focus in the view', async () => {
    await show();
    const buttons = [...document.querySelectorAll('.drop-zone button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Import Book…', 'Choose Text Files… ⌘O']);
    expect(document.querySelector('.drop-zone')).toHaveTextContent('EPUB, PDF, Word');
    button('Import Book…').focus();
    await importBook();
    expect(button('Add Files…')).toHaveFocus();
  });

  it('adds nothing when the picker is dismissed', async () => {
    importDoc.mockResolvedValueOnce({ ok: true, canceled: true });
    await show();
    await press('O', { metaKey: true, shiftKey: true });
    expect(importDoc).toHaveBeenCalledOnce();
    expect(chooseFiles).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Chapters' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Import Book…')).toHaveAttribute('aria-disabled', 'false');
  });

  it('imports dropped documents one by one, and text files as they are', async () => {
    importDoc
      .mockResolvedValueOnce({ error: 'import_empty', message: 'raw' })
      .mockResolvedValueOnce(imported);
    await show();
    await drop('scan.pdf', 'notes.md', 'Emma.EPUB');
    expect(importDoc.mock.calls).toEqual([
      [{ path: '/drop/scan.pdf', keep: [] }],
      [{ path: '/drop/Emma.EPUB', keep: [] }],
    ]);
    expect(names()).toEqual(['notes', 'Zero', 'Alpha']);
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Couldn't import “scan\.pdf”\. There is no text in this file\./
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('raw');
  });

  it('sends renamed and remaining chapters as one M4B', async () => {
    chooseCover.mockResolvedValue({ ok: true, path: '/pics/emma.png' });
    await show();
    await add('/a/9.txt');
    await click('Choose…');
    choose.mockResolvedValueOnce(0);
    await importBook();
    type('Title of chapter 2', 'Volume I');
    await click('Remove Alpha');
    act(() => screen.getByRole('radio', { name: 'One audiobook (M4B)' }).click());
    expect(field('Book title')).toHaveValue('Emma');
    expect(field('Author')).toHaveValue('Jane Austen');

    type('Book title', ' ');
    expect(screen.getByText('Give the book a title to continue.')).toBeInTheDocument();
    expect(button(/^Convert/)).toHaveAttribute('title', 'Give the book a title to continue.');
    await click(/^Convert/);
    expect(start).not.toHaveBeenCalled();

    type('Book title', 'Emma, read aloud');
    await click('Cover…');
    expect(screen.getByText('emma.png')).toBeInTheDocument();
    await click(/^Convert/);
    expect(start.mock.calls[0][0]).toMatchObject({
      files: ['/a/9.txt', `${dir}/001_Zero.txt`],
      titles: ['9', 'Volume I'],
      book: { title: 'Emma, read aloud', author: 'Jane Austen', cover: '/pics/emma.png' },
    });
    expect(field('Title of chapter 2')).toHaveAttribute('readonly');

    await act(async () => finish({ error: 'invalid_request', message: 'raw' }));
    expect(screen.getByRole('alert')).toHaveTextContent("The cover image can't be used.");
    await click('Remove Cover');
    expect(screen.queryByText('emma.png')).toBeNull();
    await click(/^Convert/);
    expect(start.mock.calls[1][0].book).toEqual({
      title: 'Emma, read aloud',
      author: 'Jane Austen',
    });
  });

  it('keeps a title already typed, and forgets it with the last chapter', async () => {
    await show();
    await add('/a/9.txt');
    act(() => screen.getByRole('radio', { name: 'One audiobook (M4B)' }).click());
    type('Book title', 'Mine');
    choose.mockResolvedValueOnce(0);
    await importBook();
    expect(field('Book title')).toHaveValue('Mine');
    expect(field('Author')).toHaveValue('Jane Austen');
    for (const name of ['9', 'Zero', 'Alpha']) await click(`Remove ${name}`);
    await importBook();
    expect(field('Book title')).toHaveValue('Emma');
  });

  it('reports the M4B after the files', async () => {
    await show();
    const files = [{ status: 'done' as const, durationSeconds: 1 }];
    emit(job(files, { book: { status: 'encoding' } }));
    expect(document.querySelector('.audiobook-job')).toHaveTextContent('Creating M4B…');
    expect(screen.getByRole('status')).toHaveTextContent('Creating M4B…');
    emit(job(files, { running: false, book: { status: 'done', path: '/out/Emma.m4b' } }));
    const outcome = () => document.querySelector('.audiobook-outcome');
    expect(outcome()).toHaveTextContent('1 chapter converted. Saved “Emma.m4b”.');
    expect(statuses()).toEqual(['Done · 0:01']);
    await click('Show in Finder');
    expect(reveal).toHaveBeenCalledWith('/out/Emma.m4b');

    emit(job(files, { running: false, book: { status: 'error', message: 'exit: 1' } }));
    expect(outcome()).toHaveTextContent(
      "1 chapter converted. The M4B couldn't be created. Something went wrong. See Logs for details."
    );
    expect(button('Retry Failed')).toBeInTheDocument();
    const message = '/x/c.jpg is not a readable image';
    emit(job(files, { running: false, book: { status: 'error', code: 'cover_unreadable', message } }));
    expect(outcome()).toHaveTextContent(
      "The M4B couldn't be created. The cover image can't be read. Choose another."
    );
  });

  it('says that a stopped M4B was not created', async () => {
    await show();
    await add('/a/1.txt');
    await click('Choose…');
    act(() => screen.getByRole('radio', { name: 'One audiobook (M4B)' }).click());
    type('Book title', 'Mine');
    await click(/^Convert/);
    emit(job([{ status: 'done' }], { running: false, wantsBook: true }));
    await act(async () => finish({ ok: true, cancelled: true, written: 1, skipped: 0 }));
    const said = '1 chapter converted. The M4B was not created.';
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent(said);
    expect(screen.getByRole('status')).toHaveTextContent(said);
  });

  const second = {
    ok: true,
    book: { title: 'Dune', chapters: [{ title: 'One', path: `${dir}/001_One.txt`, chars: 1 }] },
  };

  it('starts a new list for a book imported after a finished job', async () => {
    await show();
    await importBook();
    await click('Choose…');
    act(() => screen.getByRole('radio', { name: 'One audiobook (M4B)' }).click());
    type('Book title', 'Emma, read aloud');
    await click(/^Convert/);
    const paths = imported.book.chapters.map(({ path }) => ({ path, status: 'done' as const }));
    emit(job(paths, { running: false, book: { status: 'done', path: '/out/Emma.m4b' } }));
    await act(async () => finish({ ok: true, cancelled: false, written: 2, skipped: 0 }));

    // Two at once: the second joins the first, not the old list.
    importDoc.mockResolvedValueOnce(second).mockResolvedValueOnce({
      ok: true,
      book: { title: 'Other', chapters: [{ title: 'Two', path: `${dir}/001_Two.txt`, chars: 1 }] },
    });
    await drop('notes.txt', 'dune.epub', 'other.epub');
    expect(names()).toEqual(['notes', 'One', 'Two']);
    expect(field('Book title')).toHaveValue('Dune');
    expect(field('Author')).toHaveValue('');
    expect(screen.getByText('Save audio in: out')).toBeInTheDocument();
  });

  it.each([
    ['stopped', [{ status: 'done' as const }, {}], {}],
    ['failed', [{ status: 'done' as const }, { status: 'failed' as const }], {}],
    ['without its M4B', [{ status: 'done' as const }, { status: 'done' as const }], { wantsBook: true }],
  ])('asks before importing into a list that is not finished (%s)', async (_, files, more) => {
    getState.mockResolvedValue(job(files, { running: false, ...more }));
    await show();
    const importSecond = async (answer: number | null | IpcError) => {
      importDoc.mockResolvedValueOnce(second);
      choose.mockResolvedValueOnce(answer);
      await click('Import Book…');
    };
    await importSecond(null);
    await importSecond({ error: 'no_window' });
    expect(names()).toEqual(['1', '2']);
    expect(choose).toHaveBeenCalledWith({
      message: 'Add “Dune” to this list?',
      detail: expect.stringContaining('is not finished'),
      buttons: ['Add to This List', 'Start a New Book'],
    });
    await importSecond(0);
    expect(names()).toEqual(['1', '2', 'One']);
    await importSecond(1);
    expect(names()).toEqual(['One']);
  });

  it('asks before a finished list that was edited since is replaced', async () => {
    getState.mockResolvedValue(job([{ status: 'done' }], { running: false }));
    await show();
    type('Title of chapter 1', 'Mine');
    importDoc.mockResolvedValueOnce(second);
    await click('Import Book…');
    expect(choose).toHaveBeenCalledOnce();
    expect(names()).toEqual(['Mine']);
  });

  it.each([
    [['Part 2'], '1 section is missing from this file and was skipped.'],
    [['', 'b', 'c'], '3 sections are missing from this file and were skipped.'],
  ])('says what an imported file lacks (%j)', async (missingSections, text) => {
    await show();
    importDoc.mockResolvedValueOnce({ ok: true, book: { ...imported.book, missingSections } });
    await click('Import Book…');
    expect(screen.getByText(text)).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text));
    await click('Dismiss');
    expect(screen.queryByText(text)).toBeNull();
  });

  it('spares the files that Undo needs when another book is imported', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Remove 2');
    importDoc.mockResolvedValueOnce({ ok: true, canceled: true });
    await click('Import Book…');
    expect(importDoc.mock.lastCall![0].keep).toEqual(['/a/1.txt', '/a/2.txt']);
  });

  it('asks before Clear List drops an order made by hand', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Move Up 2');
    confirm.mockResolvedValueOnce(false);
    await click('Clear List');
    expect(confirm).toHaveBeenCalledOnce();
    expect(names()).toEqual(['2', '1']);
  });

  it('names the picked file that could not be imported', async () => {
    await show();
    importDoc.mockResolvedValueOnce({ error: 'import_protected', message: 'raw', fileName: 'x.pdf' });
    await click('Import Book…');
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Couldn't import “x.pdf”. ${friendlyError('import_protected')}`
    );
  });

  it('clears the list, asking first only when something would be lost', async () => {
    await show();
    expect(screen.queryByRole('button', { name: 'Clear List' })).toBeNull();
    await importBook();
    await click('Clear List');
    expect(confirm).not.toHaveBeenCalled();
    expect(button('Import Book…')).toHaveFocus();

    await add('/a/1.txt');
    type('Title of chapter 1', 'Mine');
    confirm.mockResolvedValueOnce(false);
    await click('Clear List');
    expect(names()).toEqual(['Mine']);
    confirm.mockResolvedValueOnce(true);
    await click('Clear List');
    expect(screen.queryByRole('list', { name: 'Chapters' })).toBeNull();
    await add('/a/1.txt');
    expect(names()).toEqual(['1']);

    emit(job([{ status: 'converting' }]));
    expect(button('Clear List')).toHaveAttribute('aria-disabled', 'true');
    await click('Clear List');
    expect(names()).toHaveLength(1);
    emit(job([{ status: 'waiting' }], { running: false }));
    confirm.mockResolvedValueOnce(true);
    await click('Clear List');
    expect(confirm).toHaveBeenCalledTimes(3);
  });
});

describe('starting and stopping', () => {
  it('needs a file, a folder and the server', async () => {
    await show();
    const hint = () => screen.queryByText('Choose a folder for the audio to continue.');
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
    expect(screen.getByText('Save audio in: out')).toBeInTheDocument();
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
      titles: ['1'],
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
    expect(cancel).toHaveBeenCalledTimes(1);
    await press('.', { metaKey: true });
    expect(cancel).toHaveBeenCalledTimes(2);
    emit(job([{}], { running: false }));
    await act(async () => finish({ ok: true, cancelled: true, written: 0, skipped: 0 }));
    expect(button(/^Convert/)).toBeInTheDocument();
    expect(document.querySelector('.audiobook-job')).toHaveTextContent('Stopped. 0 of 1 converted. Click Convert to continue.');
    await press('.', { metaKey: true });
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('says why a job could not start, without the raw message', async () => {
    await show();
    await add('/a/1.txt');
    await click('Choose…');
    await click(/^Convert/);
    await act(async () => finish({ error: 'ipc_failed', message: 'EPIPE' } satisfies IpcError));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Couldn't convert the files\. Something went wrong\. See Logs for details\./
    );
  });
});

describe('files in the way', () => {
  const taken = { ok: true, written: 0, skipped: 0, replaces: ['001_1.wav', '002_2.wav'] };
  const convert = async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    await click('Choose…');
    await click(/^Convert/);
  };

  it('are replaced only when the user says so', async () => {
    await convert();
    await act(async () => finish(taken));
    expect(choose).toHaveBeenCalledWith({
      message: 'Replace 2 files in “out”?',
      detail: expect.stringMatching(/^“001_1\.wav” and 1 more hold different audio/),
      buttons: ['Choose Another Folder…', 'Replace'],
    });
    // Cancel
    expect(start).toHaveBeenCalledTimes(1);
    expect(button(/^Convert/)).toBeInTheDocument();
    expect(names()).toEqual(['1', '2']);

    choose.mockResolvedValueOnce(1);
    await click(/^Convert/);
    await act(async () => finish(taken));
    expect(start.mock.lastCall![0]).toMatchObject({ outDir: '/out', replace: taken.replaces });
  });

  it('stay when another folder is chosen, and that one is checked too', async () => {
    await convert();
    choose.mockResolvedValue(0);
    chooseDirectory.mockResolvedValueOnce({ ok: true, path: '/other' });
    await act(async () => finish(taken));
    expect(start.mock.lastCall![0]).toMatchObject({ outDir: '/other' });
    expect(start.mock.lastCall![0].replace).toBeUndefined();
    chooseDirectory.mockResolvedValueOnce({ ok: false, canceled: true });
    await act(async () => finish(taken));
    expect(start).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Save audio in: other')).toBeInTheDocument();
  });
});

describe('the saved list', () => {
  it('is there after a relaunch, and says that Convert continues', async () => {
    await show();
    await add('/a/1.txt', '/a/2.txt');
    fireEvent.change(screen.getByRole('textbox', { name: 'Title of chapter 1' }), {
      target: { value: 'Mine' },
    });
    await click('Choose…');
    const own = { model: 'kartoffel-nano', voice: 'm10', speed: 1.2 };
    const params = { emotion: 'neutral', strength: 0.5 };
    emit(job([{ status: 'done' }, { status: 'converting' }], { ...own, params }));
    cleanup();
    act(() => useAppStore.setState({ audiobook: null }));
    await show();
    expect(names()).toEqual(['Mine', '2']);
    expect(screen.getByText('Save audio in: out')).toBeInTheDocument();
    expect(screen.getByText(/^This conversion is not finished\./)).toBeInTheDocument();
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
    ["read failed: ENOENT: no such file, open '/a'", "The text file couldn't be read. It may have been moved or deleted."],
    ["ENOSPC: no space left on device, write", "The audio file couldn't be saved. Check the folder and the free disk space."],
    ['terminated', "This text couldn't be spoken. Try again or change the text."],
    ['Engine error: The operation failed.', 'Something went wrong. See Logs for details.'],
    ['There is nothing.', friendlyError('text_unpronounceable'), 'text_unpronounceable'],
    ['Pauses add up.', friendlyError('pauses_too_long'), 'pauses_too_long'],
  ])('words the failure "%s"', async (message, expected, code?: string) => {
    getState.mockResolvedValue(job([{ status: 'failed', message, code }], { running: false }));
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
    expect(said()).toBe('2 chapters converted. Saved in “out”.');
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent('2 chapters converted');
    openPath.mockResolvedValueOnce({ error: 'open_path_failed', message: 'x' });
    await click('Show in Finder');
    expect(openPath).toHaveBeenCalledWith('/out');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open this folder. It may have been moved. Choose another.");
  });

  it('says that it waits for the server', async () => {
    await show();
    emit(job([{ status: 'converting' }, {}], { waitingForServer: true, chunkIndex: 1, chunkTotal: 3 }));
    expect(document.querySelector('.audiobook-job')).toHaveTextContent('Chapter 1 of 2 · Waiting for the server…');
    expect(statuses()[0]).toBe('Waiting for the server…');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the server…');
    expect(button('Stop')).toBeInTheDocument();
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
      titles: ['1', '2'],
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
      'Stopped because the server became unavailable. When it runs again, click Convert to go on.',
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

  it('says why there is no M4B, and removes the chapters that failed', async () => {
    getState.mockResolvedValue(
      job([{ status: 'done' }, { status: 'failed', message: 'File is empty.' }], {
        running: false,
        wantsBook: true,
      })
    );
    await show();
    expect(document.querySelector('.audiobook-outcome')).toHaveTextContent(
      '1 of 2 converted. The M4B was not created because 1 chapter failed.'
    );
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click('Remove Failed');
    expect(names()).toEqual(['1', '2']);
    await click('Remove Failed');
    expect(confirm.mock.lastCall![0].message).toBe('Remove the chapter that failed?');
    expect(names()).toEqual(['1']);
    expect(button(/^Convert/)).toHaveFocus();
    expect(screen.getByText(/^Convert again to apply your changes\./)).toBeInTheDocument();
  });

  it('keeps the status of a chapter that moved, but not the summary', async () => {
    getState.mockResolvedValue(
      job([{ status: 'done' }, { status: 'done' }, { status: 'done' }], { running: false })
    );
    await show();
    expect(screen.getByText(/^3 chapters converted/, { selector: '.audiobook-outcome' })).toBeVisible();
    await click('Move Up 3');
    expect(statuses()).toEqual(['Done · 0:00', 'Done · 0:00', 'Done · 0:00']);
    expect(screen.queryByText(/^3 chapters converted/, { selector: '.audiobook-outcome' })).toBeNull();
    expect(screen.getByText(/^Convert again to apply your changes\./)).toBeInTheDocument();
  });
});

it('leaves a server failure to the notice strip, except where there is none', async () => {
  await show();
  const crashed = { state: 'crashed', port: 5002, gaveUp: true } as const;
  act(() => useAppStore.setState({ status: crashed }));
  expect(screen.getByRole('alert')).toHaveTextContent('The speech server keeps quitting.');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  act(() => useAppStore.setState({ status: { state: 'running', port: 5002 }, currentTab: 'logs' }));
  act(() => useAppStore.setState({ status: crashed }));
  expect(screen.getByRole('status')).toHaveTextContent('The speech server keeps quitting.');
});

describe('voice and speed', () => {
  const speed = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Speed' });
  const strength = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Emotion strength' });
  const slide = (slider: HTMLElement, value: string) =>
    fireEvent.change(slider, { target: { value } });
  const defaults = (voice: string, defaultSpeed: number, amount: number) => {
    act(() =>
      useVoiceStore.setState({
        defaultVoice: voice,
        params: { 'kartoffel-nano': { strength: amount } },
      })
    );
    settingsChanged({ defaultSpeed });
  };

  it('follow the defaults until a list starts, then belong to the book', async () => {
    await show();
    defaults('kartoffel-nano:m10', 1.4, 0.6);
    expect(speed()).toHaveValue('1.4');
    await add('/a/1.txt');
    defaults('kokoro:af_heart', 0.7, 0.1);
    expect(speed()).toHaveValue('1.4');
    expect(strength()).toHaveValue('0.6');

    // And the other way round.
    slide(speed(), '1.5');
    slide(strength(), '0.8');
    await click('Choose…');
    await click(/^Convert/);
    expect(start.mock.calls[0][0]).toMatchObject({
      model: 'kartoffel-nano',
      voice: 'm10',
      speed: 1.5,
      params: { strength: 0.8 },
    });
    expect(setSettings).not.toHaveBeenCalled();
    expect(useVoiceStore.getState()).toMatchObject({
      defaultVoice: 'kokoro:af_heart',
      params: { 'kartoffel-nano': { strength: 0.1 } },
    });
  });

  it('say that a finished book would be converted again, and pass to the next one', async () => {
    await show();
    await add('/a/1.txt');
    await click('Choose…');
    await click(/^Convert/);
    const { model, voice, speed: used, params } = start.mock.calls[0][0];
    const done = { model, voice, speed: used, params, running: false };
    emit(job([{ status: 'done' }], done));
    await act(async () => finish({ ok: true, written: 1, skipped: 0 }));
    const hint = () => screen.queryByText(/Convert makes every chapter again\.$/);
    expect(hint()).toBeNull();
    slide(speed(), '0.9');
    expect(hint()).toBeInTheDocument();
    slide(speed(), '1.2');
    expect(hint()).toBeNull();
    slide(speed(), '0.9');
    await click('Clear List');
    expect(speed()).toHaveValue('0.9');
    await add('/a/2.txt');
    await click('Clear List');
    expect(speed()).toHaveValue('1.2');
  });
});

it('says that another kind of output needs Convert again', async () => {
  useAudiobookStore.setState({ list: { files: ['/a/1.txt'], outDir: '/out' }, voice: 'kokoro:af_heart', speed: 0.8 });
  getState.mockResolvedValue(job([{ status: 'done' }], { running: false }));
  await show();
  const hint = () => screen.queryByText(/^Convert again to apply your changes\./);
  expect(hint()).toBeNull();
  act(() => screen.getByRole('radio', { name: 'One audiobook (M4B)' }).click());
  expect(hint()).toBeInTheDocument();
  // The same after a relaunch.
  cleanup();
  getState.mockResolvedValue(null);
  act(() => useAppStore.setState({ audiobook: null }));
  await show();
  expect(hint()).toBeInTheDocument();
  act(() => screen.getByRole('radio', { name: 'Separate files (WAV)' }).click());
  expect(screen.getByText('This list has been converted.')).toBeInTheDocument();
  await click('Show in Finder');
  expect(openPath).toHaveBeenCalledWith('/out');
});
