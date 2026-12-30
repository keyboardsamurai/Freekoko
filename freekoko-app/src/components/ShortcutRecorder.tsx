import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  acceleratorFromEvent,
  formatAccelerator,
  shortcutNote,
  speakAccelerator,
} from '../lib/accelerator';
import { setShortcutRecording } from '../lib/ipc';
import { useAppStore } from '../store/useAppStore';
import { Icon } from './Icon';

interface Props {
  /** What the shortcut does. */
  label: string;
  /** Electron accelerator; empty when there is none. */
  value: string;
  /** Id of the element that shows an error or a note about the shortcut. */
  describedBy?: string;
  /** Why a combination can't be used, or null. Recording goes on after an error. */
  validate: (accelerator: string) => string | null;
  onError: (text: string | undefined) => void;
  /** Saves the combination, or '' to clear it; resolves to whether it did. */
  onRecord: (accelerator: string) => Promise<boolean>;
}

const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'AltGraph', 'Shift', 'CapsLock', 'Fn'];

export function ShortcutRecorder({
  label,
  value,
  describedBy,
  validate,
  onError,
  onRecord,
}: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const [recording, setRecording] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  // While this is on, no global shortcut works: the clean-up covers every way
  // out, unmounting and leaving the view (which stays mounted) included.
  useEffect(() => {
    if (!recording) return;
    void setShortcutRecording(true);
    const off = useAppStore.subscribe((s, prev) => {
      if (s.currentTab !== prev.currentTab) setRecording(false);
    });
    return () => {
      off();
      void setShortcutRecording(false);
    };
  }, [recording]);

  function start() {
    onError(undefined);
    setRecording(true);
    setAnnouncement('Recording. Type a shortcut. Escape cancels, Delete clears.');
  }

  function cancel() {
    if (!recording) return;
    onError(undefined);
    setRecording(false);
    setAnnouncement('');
  }

  async function finish(accelerator: string) {
    onError(undefined);
    setRecording(false);
    setAnnouncement('');
    if (await onRecord(accelerator)) {
      setAnnouncement(
        accelerator
          ? `Shortcut set to ${speakAccelerator(accelerator)}. ${shortcutNote(accelerator) ?? ''}`
          : 'Shortcut cleared.'
      );
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!recording) return;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    // Moves on to the next control, which cancels.
    if (plain && e.key === 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    // The Return that started the recording may still be held.
    if (e.repeat || MODIFIER_KEYS.includes(e.key)) return;
    if (plain && e.key === 'Escape') return cancel();
    if (plain && (e.key === 'Backspace' || e.key === 'Delete')) return void finish('');
    const accelerator = acceleratorFromEvent(e.nativeEvent);
    const error = accelerator ? validate(accelerator) : "This key can't be used. Try another.";
    if (accelerator && !error) void finish(accelerator);
    else onError(error ?? undefined);
  }

  const spoken = recording ? 'recording' : value ? speakAccelerator(value) : 'none, record';
  return (
    <>
      {/* Keeps its place without a shortcut, so nothing shifts. */}
      <button
        type="button"
        className="btn btn-icon"
        style={{ visibility: value ? undefined : 'hidden' }}
        aria-label={`Clear ${label} shortcut`}
        title="Clear Shortcut"
        onClick={() => {
          // This button is about to go.
          button.current?.focus();
          void finish('');
        }}
      >
        <Icon name="close" />
      </button>
      <button
        ref={button}
        type="button"
        className="btn shortcut-recorder"
        aria-label={`${label} shortcut: ${spoken}`}
        aria-describedby={describedBy}
        data-recording={recording || undefined}
        onClick={recording ? cancel : start}
        onKeyDown={onKeyDown}
        onBlur={cancel}
      >
        {recording ? 'Type Shortcut…' : value ? formatAccelerator(value) : 'Record Shortcut'}
      </button>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
