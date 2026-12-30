import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { flushSync } from 'react-dom';

import { Reader } from '../components/Reader';
import { ServerNotice } from '../components/ServerNotice';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { Icon } from '../components/Icon';
import { ParamFields } from '../components/ParamField';
import { VoicePicker } from '../components/VoicePicker';
import { useSharedSpeed } from '../hooks/useDefaultsChanged';
import { useRunKeys } from '../hooks/useRunKeys';
import { useDefaultVoice, useVoiceParams } from '../hooks/useVoices';
import {
  getAllSettings,
  isIpcError,
  onStreamFailure,
} from '../lib/ipc';
import { friendlyError, incompleteSpeech } from '../lib/errors';
import { formatSpeechEstimate, hasBadPause } from '../lib/format';
import { isServerError, serverHint } from '../lib/serverStatus';
import { speak, stopGenerating } from '../lib/speak';
import { carriesFiles, insertText, readDroppedText } from '../lib/textFile';
import { langOf } from '../lib/voiceCatalog';
import type { AppSettings, VoiceRef } from '../lib/types';
import { DEFAULT_MODEL, makeVoiceRef, parseVoiceRef } from '@shared/voiceRef';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useDraftStore } from '../store/useDraftStore';
import { usePlayerStore, type ClipInfo } from '../store/usePlayerStore';
import { useVoiceStore } from '../store/useVoiceStore';

const PAUSE = '[pause 0.8s]';
const LATER = 'Available when generation finishes';

/** A failure in the notice strip. */
interface Notice {
  text: string;
  /** Offer to generate again. */
  retry?: boolean;
  /** What remains to be said once the server runs again, if it was to blame. */
  later?: Notice | null;
}

function generateFailure(code: string, model: string, saved: boolean): Notice {
  return {
    text: saved
      ? incompleteSpeech(code, model)
      : `Couldn't generate audio. ${friendlyError(code, model)}`,
    // Trying the same text again would change nothing.
    retry: code !== 'text_empty' && code !== 'text_unpronounceable',
    ...(isServerError(code) && {
      later: saved ? { text: incompleteSpeech(), retry: true } : null,
    }),
  };
}

/** Equal as a textarea sees it: it turns every line break into LF. */
const sameText = (a: string, b: string) =>
  a === b || a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

const settingsKey = ({ model = DEFAULT_MODEL, voice, speed, params = {} }: Omit<ClipInfo, 'text'>) =>
  JSON.stringify([makeVoiceRef(model, voice), speed, params]);

/** Focuses the reader if it is showing, else the draft. */
function focusText() {
  document.querySelector<HTMLElement>('.generate-view .reader, #tts-text:not([hidden])')?.focus();
}

/** Puts another text in place of the draft; ⌘Z brings the draft back. */
function replaceDraft(editor: HTMLTextAreaElement, text: string) {
  if (sameText(text, editor.value)) return;
  insertText(editor, text, [0, editor.value.length], useDraftStore.getState().setText);
  editor.setSelectionRange(0, 0);
  editor.scrollTop = 0;
}

const backToDraft = () => usePlayerStore.getState().setReader(false);

/** After a mouse click the button must not keep Space, which plays and pauses. */
function leaveButton() {
  if (document.activeElement?.matches('.composer-action')) {
    document.querySelector<HTMLElement>('.generate-view .reader')?.focus();
  }
}

export function GenerateView() {
  const status = useAppStore((s) => s.status);
  /** A text that Re-use Text in History sent here. */
  const pendingGenerate = useAppStore((s) => s.pendingGenerate);
  const consumePendingGenerate = useAppStore((s) => s.consumePendingGenerate);

  const { text, setText } = useDraftStore();
  /** `VoiceRef`; split into model + voice id when a request is sent. */
  const { ref: voice, missing, select } = useDefaultVoice();
  const { model, params } = useVoiceParams(voice);
  const [speed, setSpeed] = useState(1.0);
  const catalogError = useCatalogStore((s) => s.error);
  const catalog = useCatalogStore((s) => s.catalog);
  /** Generate was pressed; the request has no id yet. */
  const [starting, setStarting] = useState(false);
  const isGenerating = usePlayerStore((s) => s.generating) || starting;
  const [error, setError] = useState<Notice | null>(null);
  const clip = usePlayerStore((s) => s.clip);
  /** The player's text shows in place of the draft. */
  const reading = usePlayerStore((s) => s.reader) && clip !== null;
  /** The clip speaks the draft. */
  const ownClip = clip !== null && sameText(clip.text, text);
  /** The text on screen is not the one Generate would speak. */
  const foreign = reading && !ownClip;
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const leftReaderRef = useRef<{ text: string; start?: number; failed: boolean } | null>(null);
  /** The last press of the main button came from the mouse. */
  const clickedRef = useRef(false);
  const requestRef = useRef<{ id: string; model: string } | null>(null);

  const active = useAppStore((s) => s.currentTab === 'generate');
  const serverRunning = status.state === 'running';

  // Load defaults on mount.
  useEffect(() => {
    let alive = true;
    getAllSettings()
      .then((s: AppSettings) => {
        if (!alive) return;
        setSpeed((prev) => (prev === 1.0 ? s.defaultSpeed : prev));
      })
      .catch(() => {
        /* ignore — server-not-running state will suppress generation anyway */
      });
    return () => {
      alive = false;
    };
  }, []);

  const reportUnsaved = useCallback((saved: Awaited<ReturnType<typeof select>>, what: string) => {
    if (!isIpcError(saved)) return;
    const text = `Couldn't save this ${what}. ${friendlyError(saved.error)}`;
    // A generation error that got here first matters more.
    setError((prev) => prev ?? { text });
  }, []);

  const changeSpeed = useSharedSpeed(
    setSpeed,
    useCallback((saved) => reportUnsaved(saved, 'speed as the default'), [reportUnsaved])
  );

  const pickVoice = useCallback(
    async (ref: VoiceRef) => reportUnsaved(await select(ref), 'voice as the default'),
    [reportUnsaved, select]
  );

  // Tells a server failure from a server without voices.
  useEffect(() => {
    if (catalogError === null) return;
    const notice = { text: `Couldn't load the voices. ${friendlyError(catalogError)}` };
    setError(notice);
    // A later attempt may succeed; don't take down any other notice then.
    return () => setError((prev) => (prev === notice ? null : prev));
  }, [catalogError]);

  const failGeneration = useCallback((code: string, model: string, saved = false) => {
    setError(generateFailure(code, model, saved));
    // The notice can't be seen from another view; the shell points to it.
    if (useAppStore.getState().currentTab !== 'generate') {
      useAppStore.setState({ generateFailed: true });
    }
  }, []);

  useEffect(() => {
    if (active) useAppStore.setState({ generateFailed: false });
  }, [active]);

  // The server runs again: that it did not is no longer worth a notice.
  useEffect(() => {
    if (serverRunning) setError((prev) => (prev?.later === undefined ? prev : prev.later));
  }, [serverRunning]);

  // Progress and completion live in the player store; only errors show here.
  useEffect(
    () =>
      onStreamFailure((evt) => {
        const request = requestRef.current;
        if (evt.requestId !== request?.id) return;
        failGeneration(evt.code, request.model, evt.saved);
      }),
    [failGeneration]
  );

  let blocked: string | undefined;
  if (!serverRunning) blocked = serverHint(status, 'generate');
  else if (foreign) blocked = 'Go back to your draft to generate.';
  else if (!text.trim()) blocked = 'Type some text first.';
  else if (!voice) blocked = 'No voice is available yet.';
  const canGenerate = !isGenerating && !blocked;

  const handleGenerate = useCallback(async () => {
    if (!canGenerate) return;
    setStarting(true);
    setError(null);
    requestRef.current = null;
    const req = { text, ...parseVoiceRef(voice), speed, params };
    const res = await speak(req);
    setStarting(false);
    // Something else is being spoken instead.
    if (!res) return;
    if (isIpcError(res)) {
      // The player keeps its clip: a failed start shouldn't destroy it.
      failGeneration(res.error, req.model);
      return;
    }
    requestRef.current = { id: res.requestId, model: req.model };
    flushSync(() => usePlayerStore.getState().setReader(true));
    if (clickedRef.current) leaveButton();

    // The last voice and speed used are the defaults everywhere.
    reportUnsaved(
      await select(voice, { defaultSpeed: speed }),
      'voice and speed as the defaults'
    );
  }, [canGenerate, failGeneration, params, reportUnsaved, select, speed, text, voice]);

  useRunKeys({
    active,
    running: isGenerating,
    onStart: () => {
      clickedRef.current = false;
      void handleGenerate();
    },
    onStop: () => void stopGenerating(),
  });

  // Closing the player clears the sentence along with the clip.
  useEffect(
    () =>
      usePlayerStore.subscribe((s, prev) => {
        if (!prev.reader || !prev.clip || (s.reader && s.clip)) return;
        leftReaderRef.current = {
          text: prev.clip.text,
          start: prev.segments[prev.segmentIndex]?.start,
          failed: prev.generating && !s.clip,
        };
      }),
    []
  );

  // Hands caret and focus over between the draft and the reader.
  useLayoutEffect(() => {
    const editor = editorRef.current!;
    const focused = document.activeElement;
    const lost = !focused || focused === document.body;
    if (reading) {
      // Hiding the draft may have taken its focus already.
      if (lost || focused === editor) focusText();
      return;
    }
    const left = leftReaderRef.current;
    leftReaderRef.current = null;
    if (!left) return;
    const own = sameText(left.text, useDraftStore.getState().text);
    if (own && left.start !== undefined) {
      // A textarea counts every line break as one character.
      const caret = left.text.slice(0, left.start).replace(/\r\n/g, '\n').length;
      editor.setSelectionRange(caret, caret);
    }
    if (lost || (own && !left.failed && !focused.matches('input, select, textarea'))) focusText();
  }, [reading]);

  // Re-use Text. Waits until the editor can take the text: first the reader
  // makes way, and a generation that has just started locks the draft.
  useLayoutEffect(() => {
    if (!pendingGenerate || isGenerating) return;
    if (reading) {
      backToDraft();
      return;
    }
    consumePendingGenerate();
    // See `insertText`: not from within an effect.
    queueMicrotask(() => {
      if (editorRef.current) replaceDraft(editorRef.current, pendingGenerate.text);
    });
    const { voice, speed, params = {} } = pendingGenerate;
    if (voice) {
      const { setParam } = useVoiceStore.getState();
      for (const [id, value] of Object.entries(params)) {
        setParam(parseVoiceRef(voice).model, id, value);
      }
      void pickVoice(voice);
    }
    if (speed !== undefined) changeSpeed(speed);
  }, [changeSpeed, consumePendingGenerate, isGenerating, pendingGenerate, pickVoice, reading]);

  useEffect(() => {
    if (!active || !reading || isGenerating) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      // An open sheet or popover closes first.
      if (document.querySelector('dialog[open]')) return;
      if ((e.target as Element | null)?.closest?.('[popover]')) return;
      backToDraft();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, reading, isGenerating]);

  function insertPause() {
    const editor = editorRef.current!;
    const caret = editor.selectionEnd;
    insertText(editor, PAUSE, [caret, caret], setText);
  }

  function takeClipText() {
    flushSync(backToDraft);
    replaceDraft(editorRef.current!, clip!.text);
  }

  function handleDragOver(e: DragEvent) {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = isGenerating ? 'none' : 'copy';
  }

  async function handleDrop(e: DragEvent) {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (isGenerating) return;
    const dropped = await readDroppedText([...e.dataTransfer.files]);
    if ('error' in dropped) {
      setError({ text: dropped.error });
      return;
    }
    const editor = editorRef.current!;
    // A generation may have started while the file was read.
    if (editor.readOnly) return;
    setError(null);
    flushSync(backToDraft);
    insertText(editor, dropped.text, [editor.selectionStart, editor.selectionEnd], setText);
  }

  const badPause = !reading && hasBadPause(text);
  let hint = blocked ?? formatSpeechEstimate(text, speed);
  if (isGenerating) hint = reading ? '' : 'You can edit the text when generation finishes.';
  const again =
    ownClip && settingsKey(clip) !== settingsKey({ ...parseVoiceRef(voice), speed, params });

  return (
    <section
      className="view generate-view"
      onDragOver={handleDragOver}
      onDrop={(e) => void handleDrop(e)}
    >
      <Toolbar title="Generate">
        {reading && !foreign && (
          <button
            type="button"
            className="btn"
            aria-disabled={isGenerating}
            title={isGenerating ? LATER : undefined}
            onClick={() => {
              if (!isGenerating) backToDraft();
            }}
          >
            <Icon name="text" />
            Edit Text
          </button>
        )}
        {!reading && (
          <button
            type="button"
            className="btn"
            aria-disabled={isGenerating || undefined}
            onClick={() => {
              if (!isGenerating) insertPause();
            }}
          >
            <Icon name="pause-insert" />
            Insert Pause
          </button>
        )}
      </Toolbar>
      <ServerNotice />

      {/* Trying again needs the server, and `ServerNotice` says what it is doing. */}
      {error && (serverRunning || !error.retry) && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">{error.text}</span>
          {error.retry && (
            <button
              type="button"
              className="btn"
              aria-disabled={!canGenerate}
              title={blocked}
              onClick={() => void handleGenerate()}
            >
              Try Again
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => {
              setError(null);
              // The notice takes the focused button with it.
              focusText();
            }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      {foreign && (
        <div className="notice notice-info">
          <span className="notice-text">Reading a clip. Your draft is unchanged.</span>
          <button type="button" className="btn" onClick={backToDraft}>
            Back to Draft
          </button>
          <button
            type="button"
            className="btn"
            aria-disabled={isGenerating}
            title={isGenerating ? LATER : undefined}
            onClick={() => {
              if (!isGenerating) takeClipText();
            }}
          >
            Use This Text
          </button>
        </div>
      )}

      <label className="sr-only" htmlFor="tts-text">
        Text to speak
      </label>
      <textarea
        id="tts-text"
        ref={editorRef}
        className="tts-editor"
        hidden={reading}
        placeholder={`Type or paste text to speak. Write ${PAUSE} where you want a pause.`}
        value={text}
        // Not for the placeholder, which is English.
        lang={text ? langOf(catalog, voice) : undefined}
        onChange={(e) => setText(e.target.value)}
        readOnly={isGenerating}
        aria-describedby={badPause ? 'tts-pause-note' : undefined}
      />
      {badPause && (
        <p id="tts-pause-note" className="reader-note text-meta">
          Pauses can last 0.1 to 10 seconds. Write them like {PAUSE}.
        </p>
      )}
      {reading && <Reader clip={clip} active={active} />}

      <div className="composer">
        <VoicePicker
          value={voice}
          missing={missing}
          onChange={pickVoice}
          disabled={isGenerating}
        />
        <SpeedSlider value={speed} onChange={changeSpeed} disabled={isGenerating} />
        <ParamFields model={model} params={params} disabled={isGenerating} />

        <div className="composer-end">
          {hint && (
            <span id="generate-hint" className="text-meta">
              {hint}
            </span>
          )}
          {/* One element for both, so it keeps keyboard focus. */}
          <button
            type="button"
            className={`btn composer-action${isGenerating ? '' : ' btn-primary'}`}
            aria-disabled={!isGenerating && !canGenerate}
            aria-keyshortcuts={isGenerating ? 'Escape Meta+.' : 'Meta+Enter'}
            title={isGenerating ? undefined : blocked}
            aria-describedby={hint ? 'generate-hint' : undefined}
            onClick={(e) => {
              // The keyboard "clicks" with a detail of 0.
              clickedRef.current = e.detail > 0;
              if (!isGenerating) void handleGenerate();
              else {
                void stopGenerating();
                if (clickedRef.current) leaveButton();
              }
            }}
          >
            {isGenerating && 'Stop'}
            {!isGenerating && again && 'Generate Again'}
            {!isGenerating && !again && (
              <>
                Generate <kbd aria-hidden="true">⌘↩</kbd>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
