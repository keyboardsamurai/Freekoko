import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';

import { Icon, type IconName } from '../components/Icon';
import { ParamFields } from '../components/ParamField';
import { ProgressBar } from '../components/ProgressBar';
import { Segmented } from '../components/Segmented';
import { ServerNotice } from '../components/ServerNotice';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { VoicePicker } from '../components/VoicePicker';
import { useAnnouncement } from '../hooks/useAnnouncement';
import { useRunKeys } from '../hooks/useRunKeys';
import {
  MAX_TITLE_CHARS,
  addFiles,
  baseName,
  defaultTitle,
  fileStatusText,
  isComplete,
  isBookFile,
  isTextFile,
  jobOutcome,
  jobProgress,
  jobProgressText,
  moveFile,
  replaceQuestion,
} from '../lib/audiobook';
import { friendlyError } from '../lib/errors';
import {
  cancelAudiobook,
  chooseAudiobookFiles,
  chooseCover,
  chooseDirectory,
  confirmDialog,
  chooseDialog,
  getAllSettings,
  importDocument,
  isIpcError,
  onSettingsChanged,
  openPath,
  pathForFile,
  revealFile,
  startAudiobook,
} from '../lib/ipc';
import { handleRowKeys } from '../lib/rows';
import { serverHint } from '../lib/serverStatus';
import { resolveScriptVoice } from '../lib/studio';
import type {
  AudiobookFileState,
  AudiobookFileStatus,
  AudiobookJob,
  AudiobookState,
  ParamValue,
  VoiceRef,
} from '../lib/types';
import { effectiveParams, resolveVoice } from '../lib/voiceCatalog';
import { makeVoiceRef, parseVoiceRef } from '@shared/voiceRef';
import { useAppStore } from '../store/useAppStore';
import {
  EMPTY_LIST,
  NEW_BOOK,
  putBack,
  soundKey,
  useAudiobookStore,
  type FileList,
} from '../store/useAudiobookStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';

const STATUS_ICON: Record<AudiobookFileStatus, IconName> = {
  waiting: 'clock',
  converting: 'waveform',
  done: 'check',
  skipped: 'skip',
  failed: 'warning',
};

const OUTPUTS = [
  { id: 'files', label: 'Separate files (WAV)' },
  { id: 'm4b', label: 'One audiobook (M4B)' },
] as const;

const chaptersText = (n: number) => `${n} ${n === 1 ? 'chapter' : 'chapters'}`;

const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && target.type === 'text';

const listOf = (job: AudiobookState | null): FileList | null =>
  job && { files: job.files.map((f) => f.path), outDir: job.outDir };

export function AudiobookView() {
  const noServer = useAppStore((s) => serverHint(s.status, 'convert'));
  const active = useAppStore((s) => s.currentTab === 'audiobook');
  const job = useAppStore((s) => s.audiobook);

  /** Saved. While a job runs, the list is the job's. */
  const own = useAudiobookStore();
  const { list: draft, chapters, output, book, edited, lastRun, ranWith } = own;
  const catalog = useCatalogStore((s) => s.catalog);
  const live = useCatalogStore((s) => s.live);
  const appVoice = useVoiceStore((s) => s.defaultVoice);
  const appParams = useVoiceStore((s) => s.params);
  /** The default speed; null until it has been read. */
  const [appSpeed, setAppSpeed] = useState<number | null>(null);
  /** Imports under way. A book can be dropped while another is being read. */
  const [imports, setImports] = useState(0);
  /** Convert was pressed; the job may not have reported yet. */
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What was imported last, or that a removal was undone, for assistive technology. */
  const [said, setSaid] = useState('');
  useAnnouncement(said);
  /** What the last import had to leave out. */
  const [missingParts, setMissingParts] = useState<{ names: string[]; from: string } | null>(null);
  const missingText = missingParts
    ? missingParts.names.length === 1
      ? `1 section is missing from ${missingParts.from} and was skipped.`
      : `${missingParts.names.length} sections are missing from ${missingParts.from} and were skipped.`
    : '';
  const { undoable } = own;
  useAnnouncement([said, missingText].filter(Boolean).join(' '));
  useAnnouncement(undoable?.what ?? '');
  const [dragging, setDragging] = useState(false);

  const listRef = useRef<HTMLOListElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  /** The empty state's first button. */
  const emptyRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const coverRef = useRef<HTMLButtonElement>(null);

  const running = pending || !!job?.running;
  const importing = imports > 0;
  const jobList = listOf(job);
  const { files, outDir } = (job?.running ? jobList : (draft ?? jobList)) ?? EMPTY_LIST;

  /** The row that had the focus last: the only one that Tab reaches. */
  const [current, setCurrent] = useState<string>();
  const currentPath = current && files.includes(current) ? current : files[0];

  const titleOf = (path: string) => chapters[path]?.title ?? defaultTitle(path);

  // Finished audio is found again wherever its chapter has moved to.
  const known = new Map(job?.outDir === outDir ? job.files.map((f) => [f.path, f]) : []);
  const states = files.map(
    (path): AudiobookFileState => known.get(path) ?? { path, status: 'waiting' }
  );
  const outcome =
    job && !running && job.files.length === files.length && states.every((s, i) => s === job.files[i])
      ? jobOutcome(job)
      : null;

  /** `VoiceRef`; split into model + voice id when the job starts. */
  const { ref: voice, missing } = resolveScriptVoice(catalog, live, own.voice ?? appVoice);
  const speed = own.speed ?? appSpeed ?? 1;
  const storedParams = own.params ?? appParams;
  const { model } = resolveVoice(catalog, voice);
  const params = effectiveParams(model, model && storedParams[model.id]);
  /** Finished chapters would be spoken again. Unknown until the model is. */
  const soundChanged = !!ranWith && !!model && ranWith.sound !== soundKey(voice, speed, params);

  const otherOutput = !!ranWith && ranWith.output !== output;

  /** What Convert would do to a list that was converted before. */
  let resumeHint: string | undefined;
  if (!running && files.length > 0) {
    if (soundChanged && lastRun !== 'none') {
      resumeHint = 'The voice or its settings have changed. Convert makes every chapter again.';
    } else if (
      states.every((s) => s.status === 'done' || s.status === 'skipped')
        ? !outcome || edited || otherOutput
        : !outcome && lastRun === 'finished' && otherOutput
    ) {
      resumeHint = 'Convert again to apply your changes. Finished audio is kept.';
    } else if (!outcome && lastRun === 'unfinished') {
      resumeHint = 'This conversion is not finished. Convert continues it and keeps finished audio.';
    } else if (!outcome && lastRun === 'finished') {
      resumeHint = 'This list has been converted.';
    }
  }

  // From the job, not from Convert's promise: nobody waits for that after a
  // reload, and a quit in the middle has to leave an unfinished list.
  const progress = job?.running ? 'unfinished' : outcome && job && isComplete(job) ? 'finished' : null;
  useEffect(() => {
    if (!progress || !job) return;
    useAudiobookStore.setState({
      lastRun: progress,
      ranWith: {
        sound: soundKey(makeVoiceRef(job.model, job.voice), job.speed, job.params),
        output: job.wantsBook ? 'm4b' : 'files',
      },
    });
  }, [progress, job]);

  // A list takes the defaults when it starts, and a job's list the job's values.
  const started = files.length > 0;
  const fromJob = draft ? null : job;
  useEffect(() => {
    if (!started) return;
    const s = useAudiobookStore.getState();
    const first = {
      voice: s.voice ?? (fromJob ? makeVoiceRef(fromJob.model, fromJob.voice) : appVoice),
      speed: s.speed ?? fromJob?.speed ?? appSpeed,
      params: s.params ?? { ...appParams, ...(fromJob && { [fromJob.model]: fromJob.params ?? {} }) },
    };
    if (first.voice !== s.voice || first.speed !== s.speed || first.params !== s.params) {
      useAudiobookStore.setState(first);
    }
  }, [started, fromJob, own.voice, own.speed, own.params, appVoice, appSpeed, appParams]);

  // Retry Failed runs with the job's voice, which may not be the list's by now.
  const shownVoice = job?.running ? makeVoiceRef(job.model, job.voice) : voice;
  const { model: shownModel } = resolveVoice(catalog, shownVoice);

  useEffect(() => {
    let alive = true;
    getAllSettings()
      .then((s) => {
        // A change that arrived in the meantime is newer.
        if (alive) setAppSpeed((known) => known ?? s.defaultSpeed);
      })
      .catch(() => {
        if (alive) setAppSpeed((known) => known ?? 1);
      });
    const off = onSettingsChanged((s) => setAppSpeed(s.defaultSpeed));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const setParam = (paramId: string, value: ParamValue) => {
    if (!model) return;
    useAudiobookStore.setState({
      params: { ...storedParams, [model.id]: { ...storedParams[model.id], [paramId]: value } },
    });
  };

  const setFiles = (next: string[]) => editList(() => ({ files: next, outDir }));
  const editBook = (change: Partial<typeof book>) =>
    useAudiobookStore.setState((s) => ({ book: { ...s.book, ...change }, edited: true }));

  /** Changes the list as it is now, not as it was when a chooser opened. */
  const editList = (change: (list: FileList) => FileList) =>
    useAudiobookStore.setState((s) => {
      const before = s.list ?? listOf(useAppStore.getState().audiobook) ?? EMPTY_LIST;
      const list = change(before);
      // Files added to a list that was emptied have never been converted.
      if (!before.files.length && list.files.length) return { list, lastRun: 'none', ranWith: null };
      return { list, lastRun: s.lastRun === 'none' ? 'none' : 'unfinished' };
    });

  /** The current value, for what goes on after an import has been read. */
  const soundChangedNow = useRef(soundChanged);
  useEffect(() => {
    soundChangedNow.current = soundChanged;
  });

  /** Empties the list for another book; the output folder stays. */
  function startOver() {
    const { lastRun, voice, speed, params } = useAudiobookStore.getState();
    // Chosen after the book was finished, so meant for the next one.
    const keep = lastRun === 'finished' && soundChangedNow.current;
    editList((l) => ({ ...l, files: [] }));
    useAudiobookStore.setState({ ...NEW_BOOK, ...(keep && { voice, speed, params }) });
  }

  /** Makes room for a book, asking if that is not obvious. False: leave it all. */
  async function prepareForBook(title: string): Promise<boolean> {
    const now = useAudiobookStore.getState();
    const list = now.list ?? listOf(useAppStore.getState().audiobook) ?? EMPTY_LIST;
    if (!list.files.length) {
      // The details are left from chapters that were removed. The voice shows
      // below the empty list, so it is meant for whatever comes next.
      const { voice, speed, params } = now;
      startOver();
      useAudiobookStore.setState({ voice, speed, params });
      return true;
    }
    if (now.lastRun === 'finished' && !now.edited) {
      startOver();
      return true;
    }
    const choice = await chooseDialog({
      message: `Add “${title}” to this list?`,
      detail: `The list has ${chaptersText(list.files.length)}${
        now.lastRun === 'finished' ? '' : ' and is not finished'
      }. A new book replaces the list with its titles and details. No audio files are deleted.`,
      buttons: ['Add to This List', 'Start a New Book'],
    });
    if (choice === 1) startOver();
    return choice !== null;
  }

  async function handleClear() {
    if (running) return;
    const unfinished =
      outcome?.action === 'retry' ||
      lastRun === 'unfinished' ||
      job?.files.some(
        (f) => (f.status === 'waiting' || f.status === 'failed') && files.includes(f.path)
      );
    if (edited || unfinished) {
      const ok = await confirmDialog({
        message: 'Clear the list?',
        detail: edited
          ? 'The order, titles and book details you entered will be lost. No files are deleted.'
          : 'Not everything in it has been converted. No files are deleted.',
        confirmLabel: 'Clear List',
        destructive: true,
      });
      if (!ok) return;
    }
    flushSync(() => {
      setError(null);
      startOver();
    });
    emptyRef.current?.focus();
  }

  async function handleChooseFiles() {
    if (running) return;
    const res = await chooseAudiobookFiles();
    if (isIpcError(res)) {
      setError(`Couldn't add the files. ${friendlyError(res.error)}`);
    } else if (res.length) {
      setError(null);
      flushSync(() => editList((l) => ({ ...l, files: addFiles(l.files, res) })));
      // The empty state takes its button with it.
      if (!chooseRef.current?.contains(document.activeElement)) chooseRef.current?.focus();
    }
  }

  /** Adds each document's chapters to the list. Without a path, asks for one.
   * `texts` were dropped with them and belong to the same book. */
  async function importBooks(
    documents: { name?: string; path?: string }[],
    texts: string[] = []
  ) {
    const addTexts = () => {
      if (texts.length) editList((l) => ({ ...l, files: addFiles(l.files, texts) }));
    };
    let ready = false;
    const titles: string[] = [];
    let count = 0;
    setSaid('');
    setMissingParts(null);
    const missing: string[] = [];
    setImports((n) => n + 1);
    for (const { name, path } of documents) {
      const inUse = [
        ...(useAudiobookStore.getState().list?.files ?? []),
        ...(listOf(useAppStore.getState().audiobook)?.files ?? []),
        // Undo needs them.
        ...(useAudiobookStore.getState().undoable?.files.map((f) => f.path) ?? []),
      ];
      const res = await importDocument(path, inUse);
      if (isIpcError(res)) {
        const what = name ?? res.fileName;
        const failure = `Couldn't import ${what ? `“${what}”` : 'the book'}. ${friendlyError(res.error)}`;
        setError((shown) => (shown ? `${shown} ${failure}` : failure));
      } else if ('book' in res) {
        const { title, author = '', chapters: added } = res.book;
        if (!ready) {
          if (!(await prepareForBook(title))) {
            setImports((n) => n - 1);
            return;
          }
          ready = true;
          addTexts();
        }
        useAudiobookStore.setState(({ chapters: known, book: b }) => ({
          chapters: {
            ...known,
            ...Object.fromEntries(added.map((c) => [c.path, { title: c.title, chars: c.chars }])),
          },
          book: {
            ...b,
            title: b.title.trim() ? b.title : title,
            author: b.author.trim() ? b.author : author,
          },
        }));
        // The empty state takes its button with it.
        const focused = document.activeElement;
        flushSync(() =>
          editList((l) => ({ ...l, files: [...l.files, ...added.map((c) => c.path)] }))
        );
        if (focused && !focused.isConnected) chooseRef.current?.focus();
        titles.push(`“${title}”`);
        count += added.length;
        missing.push(...(res.book.missingSections ?? []));
      }
    }
    if (!ready) addTexts();
    if (count) {
      if (missing.length) {
        setMissingParts({ names: missing, from: titles.length > 1 ? 'these files' : 'this file' });
      }
      setSaid(`Added ${chaptersText(count)} from ${titles.join(', ')}.`);
    }
    setImports((n) => n - 1);
  }

  function handleImport() {
    if (running || importing) return;
    setError(null);
    void importBooks([{}]);
  }

  async function handleChooseCover() {
    if (running) return;
    const res = await chooseCover();
    if (isIpcError(res)) setError(`Couldn't choose a cover. ${friendlyError(res.error)}`);
    else if (res.path) editBook({ cover: res.path });
  }

  function handleDrop(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDragging(false);
    if (running) return;
    const dropped = [...e.dataTransfer.files];
    const texts = dropped.filter((f) => isTextFile(f.name));
    const books = dropped.filter((f) => isBookFile(f.name));
    setError(
      texts.length + books.length < dropped.length
        ? 'Some files were not added. Use EPUB, PDF, Word, RTF, OpenDocument, HTML, .txt or .md.'
        : null
    );
    const paths = texts.map(pathForFile).filter(Boolean);
    // An empty path would open the file picker.
    const documents = books
      .map((f) => ({ name: f.name, path: pathForFile(f) }))
      .filter((f) => f.path);
    if (documents.length) void importBooks(documents, paths);
    else if (paths.length) editList((l) => ({ ...l, files: addFiles(l.files, paths) }));
  }

  function move(index: number, by: -1 | 1) {
    const next = moveFile(files, index, by);
    if (running || next === files) return;
    const focused = document.activeElement as HTMLElement | null;
    flushSync(() => {
      setFiles(next);
      useAudiobookStore.setState({ edited: true });
    });
    // Moving a row in the DOM drops its focus.
    focused?.focus();
  }

  /** The book's details stay, also when no chapter is left. */
  function removeFiles(paths: string[], what: string) {
    const removed = files.flatMap((path, index) => (paths.includes(path) ? [{ path, index }] : []));
    setSaid('');
    editList((l) => ({ ...l, files: l.files.filter((f) => !paths.includes(f)) }));
    useAudiobookStore.setState({ undoable: { what, files: removed, ranWith } });
  }

  function remove(index: number) {
    if (running) return;
    const path = files[index]!;
    flushSync(() => removeFiles([path], `“${titleOf(path).trim() || baseName(path)}” removed.`));
    const row = listRef.current?.children[Math.min(index, files.length - 2)] as
      | HTMLElement
      | undefined;
    (row ?? emptyRef.current)?.focus();
  }

  function undo() {
    if (!undoable || running) return;
    flushSync(() => {
      editList((l) => ({ ...l, files: putBack(l.files, undoable.files) }));
      useAudiobookStore.setState({
        undoable: null,
        ...(undoable.ranWith && { ranWith: undoable.ranWith, lastRun: 'unfinished' }),
      });
      setSaid('Undone.');
    });
    const at = useAudiobookStore.getState().list?.files.indexOf(undoable.files[0]?.path ?? '') ?? -1;
    (listRef.current?.children[at] as HTMLElement | undefined)?.focus();
  }

  function handleRowKey(e: ReactKeyboardEvent<HTMLElement>, index: number) {
    handleRowKeys(e, () => remove(index));
    // In a text field, ⌥ and an arrow move the caret.
    const wanted = e.ctrlKey && e.metaKey ? !e.altKey : e.altKey && !e.metaKey && !e.ctrlKey;
    if (!wanted || e.shiftKey || (e.altKey && isTextField(e.target))) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    move(index, e.key === 'ArrowUp' ? -1 : 1);
  }

  /** Resolves to the folder chosen, if any. */
  async function chooseFolder(): Promise<string | undefined> {
    const res = await chooseDirectory(outDir || undefined);
    if (isIpcError(res)) {
      setError(`Couldn't choose a folder. ${friendlyError(res.error)}`);
    } else if (res.ok) {
      editList((l) => ({ ...l, outDir: res.path }));
      return res.path;
    }
    return undefined;
  }

  async function handleShow() {
    const book = outcome && job?.book?.path;
    const res = await (book ? revealFile(book) : openPath(outDir));
    if (isIpcError(res)) {
      setError(book ? "Couldn't show the audiobook in Finder." : "Couldn't open this folder. It may have been moved. Choose another.");
    }
  }

  async function run(request: AudiobookJob & { model: string }) {
    if (blocked || running) return;
    setError(null);
    useAppStore.setState({ savedPath: null });
    editList(() => ({ files: request.files, outDir: request.outDir }));
    setPending(true);
    let res = await startAudiobook(request);
    // Asked again for another folder, which can hold files as well.
    while (!isIpcError(res) && res.replaces?.length) {
      const { replaces } = res;
      const choice = await chooseDialog(replaceQuestion(replaces, request.outDir));
      const folder = choice === 0 ? await chooseFolder() : undefined;
      if (choice !== 1 && !folder) {
        setPending(false);
        return;
      }
      request = folder ? { ...request, outDir: folder, replace: undefined } : { ...request, replace: replaces };
      res = await startAudiobook(request);
    }
    setPending(false);
    if (!isIpcError(res) && !res.cancelled) useAudiobookStore.setState({ edited: false });
    // When the server or the model isn't there, the job's own last event says so.
    if (isIpcError(res) && !['sidecar_unreachable', 'model_not_loaded'].includes(res.error)) {
      // The fields keep to the limits, so only the cover can be refused.
      const reason =
        res.error === 'invalid_request' && request.book?.cover
          ? "The cover image can't be used. Choose another."
          : friendlyError(res.error, request.model);
      setError(`Couldn't convert the files. ${reason}`);
    }
  }

  const missingFolder = files.length > 0 && !outDir;
  const missingTitle = files.length > 0 && output === 'm4b' && !book.title.trim();
  /** Why neither Convert nor Retry can run. */
  const blocked =
    noServer ??
    (importing
      ? 'Wait until the book has been read.'
      : missingTitle
        ? 'Give the book a title to continue.'
        : undefined);
  const canStart = !blocked && files.length > 0 && !!outDir && !!voice && !running;

  /** What a job makes of the list, whichever voice reads it. */
  const publishing = (): Pick<AudiobookJob, 'titles' | 'book'> => {
    const author = book.author.trim();
    return {
      titles: files.map(titleOf),
      ...(output === 'm4b' && {
        book: {
          title: book.title.trim(),
          ...(author && { author }),
          ...(book.cover && { cover: book.cover }),
        },
      }),
    };
  };

  function handleStart() {
    if (!canStart) return;
    useVoiceStore.getState().markUsed(voice);
    void run({ files, outDir, ...parseVoiceRef(voice), speed, params, ...publishing() });
  }

  function handleRetry() {
    if (!job) return;
    // This button is about to go.
    actionRef.current?.focus();
    // The same job, whatever voice is picked by now. Finished files are skipped.
    void run({
      files,
      outDir,
      model: job.model,
      voice: job.voice,
      speed: job.speed,
      params: job.params,
      ...publishing(),
    });
  }

  async function handleRemoveFailed() {
    const failed = states.filter((s) => s.status === 'failed').map((s) => s.path);
    const ok = await confirmDialog({
      message: `Remove ${failed.length === 1 ? 'the chapter' : `the ${chaptersText(failed.length)}`} that failed?`,
      detail:
        'You can undo this until you remove something else or start a new book. No files are deleted.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok || useAppStore.getState().audiobook?.running) return;
    // This button is about to go.
    actionRef.current?.focus();
    removeFiles(failed, `${chaptersText(failed.length)} removed.`);
  }

  function handleStop() {
    cancelAudiobook().catch(() => setError("Couldn't stop the conversion. Try again."));
  }

  // Esc is pressed by reflex, and this can be hours of work.
  useRunKeys({ active, running, onStart: handleStart, onStop: handleStop, escStops: false });

  // ⌘O, and ⇧⌘O for a book.
  const openers = useRef({ handleChooseFiles, handleImport, undo });
  useEffect(() => {
    openers.current = { handleChooseFiles, handleImport, undo };
  });
  /** Typed since the last removal: ⌘Z is for the typing then. */
  const typed = useRef(false);
  useEffect(() => {
    typed.current = false;
  }, [undoable]);
  const canUndo = !!undoable && !running;
  useEffect(() => {
    if (!active || !canUndo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (document.querySelector('dialog[open]')) return;
      if (typed.current && isTextField(e.target)) return;
      e.preventDefault();
      if (!e.repeat) openers.current.undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, canUndo]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'o' || !e.metaKey || e.altKey) return;
      // As in `useRunKeys`: a modal sheet owns the keyboard.
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (e.repeat) return;
      if (e.shiftKey) openers.current.handleImport();
      else void openers.current.handleChooseFiles();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  let disabledReason: string | undefined;
  if (!running) {
    if (noServer || importing) disabledReason = blocked;
    else if (!files.length) disabledReason = 'Add a book or text files to convert.';
    else if (missingFolder) disabledReason = 'Choose a folder for the audio to continue.';
    else disabledReason = blocked;
  }

  // Not `disabled`, which would drop the keyboard focus.
  const importButton = (className: string, ref?: RefObject<HTMLButtonElement | null>) => (
    <button
      ref={ref}
      type="button"
      className={className}
      aria-disabled={running || importing}
      aria-keyshortcuts="Shift+Meta+O"
      onClick={handleImport}
    >
      <Icon name="import" />
      {importing ? 'Reading book…' : 'Import Book…'}
    </button>
  );
  const showButton = (
    <button type="button" className="btn" onClick={handleShow}>
      Show in Finder
    </button>
  );

  return (
    <section
      className="view audiobook-view"
      aria-busy={importing || undefined}
      data-dragging={dragging && !running ? '' : undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = running ? 'none' : 'copy';
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={handleDrop}
      onInputCapture={() => {
        typed.current = true;
      }}
    >
      <Toolbar title="Audiobook">
        {files.length > 0 && (
          <button
            type="button"
            className="btn"
            aria-disabled={running || undefined}
            onClick={handleClear}
          >
            Clear List
          </button>
        )}
        {/* While the list is empty, it is in the middle. */}
        {files.length > 0 && importButton('btn')}
      </Toolbar>
      <ServerNotice />

      {error && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">{error}</span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setError(null);
              // The notice takes the focused button with it.
              actionRef.current?.focus();
            }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      {missingText && (
        <div className="notice">
          <span className="notice-text" title={missingParts?.names.filter(Boolean).join(', ') || undefined}>
            {missingText}
          </span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              actionRef.current?.focus();
              setMissingParts(null);
            }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {canUndo && (
        <div className="studio-strip">
          <span className="studio-undo-text">{undoable.what}</span>
          <button
            type="button"
            className="btn"
            aria-keyshortcuts="Meta+Z"
            title="Undo (⌘Z)"
            onClick={undo}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              actionRef.current?.focus();
              useAudiobookStore.setState({ undoable: null });
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      {files.length === 0 ? (
        <div className="audiobook-body">
          <div className="empty-state drop-zone">
            <h3>Drop a book or text files here</h3>
            <p>
              A book is split into its chapters. Each text file becomes one chapter.
            </p>
            <p className="text-meta">
              Books: EPUB, PDF, Word, RTF, OpenDocument or HTML. Text files: .txt or .md.
            </p>
            <div className="drop-zone-actions">
              {importButton('btn btn-primary', emptyRef)}
              <button
                type="button"
                className="btn"
                aria-keyshortcuts="Meta+O"
                onClick={handleChooseFiles}
              >
                Choose Text Files… <kbd aria-hidden="true">⌘O</kbd>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="audiobook-body">
            <div className="file-row file-head" aria-hidden="true">
              <span>#</span>
              <span>Title</span>
              <span>Status</span>
            </div>
            <ol
              ref={listRef}
              className="file-list"
              role="list"
              aria-label="Chapters"
              data-rows
            >
              {states.map((file, i) => {
                const title = titleOf(file.path);
                const name = title.trim() || baseName(file.path);
                const chars = chapters[file.path]?.chars;
                const tabIndex = file.path === currentPath ? 0 : -1;
                return (
                  <li
                    key={file.path}
                    className="file-row"
                    data-row
                    tabIndex={tabIndex}
                    aria-label={`${i + 1}. ${name}`}
                    aria-describedby={`chapter-status-${i}`}
                    aria-keyshortcuts="ArrowUp ArrowDown Backspace Control+Meta+ArrowUp Control+Meta+ArrowDown"
                    onFocus={() => setCurrent(file.path)}
                    onKeyDown={(e) => handleRowKey(e, i)}
                  >
                    <span className="file-number">{i + 1}</span>
                    <span className="file-name" title={file.path}>
                      <input
                        type="text"
                        tabIndex={tabIndex}
                        aria-label={`Title of chapter ${i + 1}`}
                        placeholder={baseName(file.path)}
                        maxLength={MAX_TITLE_CHARS}
                        value={title}
                        readOnly={running}
                        onChange={(e) => {
                          const next = e.target.value;
                          useAudiobookStore.setState(({ chapters: known }) => ({
                            edited: true,
                            chapters: {
                              ...known,
                              [file.path]: { ...known[file.path], title: next },
                            },
                          }));
                        }}
                      />
                      {chars !== undefined && (
                        <span className="text-meta">{chars.toLocaleString('en')} characters</span>
                      )}
                    </span>
                    <span
                      id={`chapter-status-${i}`}
                      className={`file-status file-status-${file.status}`}
                    >
                      <Icon name={STATUS_ICON[file.status]} />
                      <span>{fileStatusText(file, job)}</span>
                    </span>
                    <span className="file-actions">
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Move Up ${name}`}
                        aria-keyshortcuts="Control+Meta+ArrowUp"
                        title="Move Up (⌃⌘↑)"
                        tabIndex={tabIndex}
                        aria-disabled={running || i === 0 || undefined}
                        onClick={() => move(i, -1)}
                      >
                        <Icon name="arrow-up" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Move Down ${name}`}
                        aria-keyshortcuts="Control+Meta+ArrowDown"
                        title="Move Down (⌃⌘↓)"
                        tabIndex={tabIndex}
                        aria-disabled={running || i === files.length - 1 || undefined}
                        onClick={() => move(i, 1)}
                      >
                        <Icon name="arrow-down" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Remove ${name}`}
                        title="Remove (⌫)"
                        tabIndex={tabIndex}
                        aria-disabled={running || undefined}
                        onClick={() => remove(i)}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="audiobook-sources">
            <button
              ref={chooseRef}
              type="button"
              className="btn"
              aria-keyshortcuts="Meta+O"
              aria-disabled={running || undefined}
              onClick={handleChooseFiles}
            >
              Add Files…
            </button>
            <span className="audiobook-output" title={outDir || undefined}>
              {outDir ? `Save audio in: ${baseName(outDir)}` : 'No folder chosen'}
            </span>
            <button
              type="button"
              className="btn"
              aria-disabled={running || undefined}
              onClick={() => {
                if (!running) void chooseFolder();
              }}
            >
              Choose…
            </button>
          </div>

          <div className="audiobook-sources audiobook-book">
            <Segmented
              label="Output"
              options={OUTPUTS}
              value={output}
              onChange={(next) => useAudiobookStore.setState({ output: next })}
              disabled={running}
            />
            {output === 'm4b' && (
              <>
                <label className="audiobook-field">
                  <span className="field-label">Book title</span>
                  <input
                    type="text"
                    placeholder="Required"
                    required
                    maxLength={MAX_TITLE_CHARS}
                    value={book.title}
                    readOnly={running}
                    onChange={(e) => editBook({ title: e.target.value })}
                  />
                </label>
                <label className="audiobook-field">
                  <span className="field-label">Author</span>
                  <input
                    type="text"
                    maxLength={MAX_TITLE_CHARS}
                    value={book.author}
                    readOnly={running}
                    onChange={(e) => editBook({ author: e.target.value })}
                  />
                </label>
                <span className="audiobook-cover">
                  <button
                    ref={coverRef}
                    type="button"
                    className="btn"
                    aria-disabled={running || undefined}
                    onClick={handleChooseCover}
                  >
                    Cover…
                  </button>
                  {book.cover && (
                    <>
                      <span className="text-meta" title={book.cover}>
                        {baseName(book.cover)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label="Remove Cover"
                        title="Remove Cover"
                        aria-disabled={running || undefined}
                        onClick={() => {
                          if (running) return;
                          editBook({ cover: '' });
                          coverRef.current?.focus();
                        }}
                      >
                        <Icon name="close" />
                      </button>
                    </>
                  )}
                </span>
              </>
            )}
            <span className="text-meta audiobook-note">
              {output === 'm4b'
                ? 'One file for Apple Books. The chapters are also kept in a folder beside it, so that a stopped conversion can continue.'
                : 'One file per chapter. For Apple Books, choose “One audiobook (M4B)”.'}
            </span>
          </div>
        </>
      )}

      {job?.running && (
        <div className="audiobook-job">
          <span>{jobProgressText(job)}</span>
          {!job.book && (
            <ProgressBar
              value={jobProgress(job)}
              label="Overall progress"
              busy={!job.waitingForServer}
            />
          )}
        </div>
      )}
      {outcome && (
        <div className="audiobook-job">
          {outcome.action === 'show' && <Icon name="check" className="audiobook-success" />}
          <span className="audiobook-outcome">{outcome.text}</span>
          {outcome.action === 'show' && showButton}
          {outcome.action === 'retry' && (
            <button
              type="button"
              className="btn"
              aria-disabled={!!blocked}
              title={blocked}
              onClick={handleRetry}
            >
              Retry Failed
            </button>
          )}
          {states.some((s) => s.status === 'failed') && (
            <button type="button" className="btn" onClick={() => void handleRemoveFailed()}>
              Remove Failed
            </button>
          )}
        </div>
      )}
      {resumeHint && (
        <div className="audiobook-job">
          <span className="audiobook-outcome">{resumeHint}</span>
          {!outcome && lastRun === 'finished' && showButton}
        </div>
      )}

      <div className="composer">
        <VoicePicker
          value={shownVoice}
          missing={missing}
          onChange={(ref: VoiceRef) => useAudiobookStore.setState({ voice: ref })}
          disabled={running}
        />
        <SpeedSlider
          value={job?.running ? job.speed : speed}
          onChange={(next) => useAudiobookStore.setState({ speed: next })}
          disabled={running}
        />
        <ParamFields
          model={shownModel}
          params={job?.running ? { ...params, ...job.params } : params}
          disabled={running}
          onChange={setParam}
        />

        <div className="composer-end">
          {(missingFolder || missingTitle) && !running && (
            <span className="text-meta">
              {missingFolder
                ? 'Choose a folder for the audio to continue.'
                : 'Give the book a title to continue.'}
            </span>
          )}
          {/* One element for both, so it keeps keyboard focus. */}
          <button
            ref={actionRef}
            type="button"
            className={`btn composer-action${running ? '' : ' btn-primary'}`}
            aria-disabled={!running && !canStart}
            aria-keyshortcuts={running ? 'Meta+.' : 'Meta+Enter'}
            title={running ? 'Stop (⌘.)' : disabledReason}
            onClick={running ? handleStop : handleStart}
          >
            {running ? (
              'Stop'
            ) : (
              <>
                Convert <kbd aria-hidden="true">⌘↩</kbd>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
