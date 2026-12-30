import { useEffect, useRef, useState } from 'react';

import { confirmDialog } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { PronunciationForm } from './PronunciationForm';
import { Row, Section, type SectionProps } from './shared';

export function PronunciationSection({ settings, errors, save }: SectionProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  /** Counts editing sessions: each starts from the saved list. The last one
   * stays mounted, so that the sheet doesn't empty while it fades out, and is
   * resumed if it was closed with unsaved changes. */
  const [session, setSession] = useState(0);
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!open) return;
    const el = dialog.current;
    el?.showModal();
    // Hidden with its view, an open modal dialog would block the whole window.
    return useAppStore.subscribe((s, prev) => {
      if (s.currentTab !== prev.currentTab) el?.close();
    });
  }, [open]);

  const close = () => dialog.current?.close();

  async function cancel() {
    if (dirty) {
      const discard = await confirmDialog({
        message: 'Discard changes?',
        detail: 'Your changes to the pronunciations have not been saved.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!discard) return;
      setDirty(false);
    }
    close();
  }

  const count = settings.pronunciations.length;
  const label = count === 0 ? 'No entries' : count === 1 ? '1 entry' : `${count} entries`;
  return (
    <Section id="pronunciation" title="Pronunciation">
      <div className="settings-card">
        <Row label={dirty ? `${label} · Unsaved changes` : label}>
          <button
            type="button"
            className="btn"
            aria-label="Edit pronunciations"
            onClick={() => {
              if (!dirty) setSession((n) => n + 1);
              setOpen(true);
            }}
          >
            Edit…
          </button>
        </Row>
      </div>
      <p className="settings-hint settings-note">
        A respelling is how a word is written so that it is read aloud correctly, such as “win” for
        “Nguyen”. Pauses are separate: type <code>[pause 0.8s]</code> directly in your text.
      </p>
      <dialog
        ref={dialog}
        className="sheet pronunciation-sheet"
        aria-labelledby="pronunciation-title"
        onCancel={(e) => {
          if (!dirty) return;
          e.preventDefault();
          void cancel();
        }}
        onClose={() => setOpen(false)}
      >
        {session > 0 && (
          <PronunciationForm
            key={session}
            open={open}
            entries={settings.pronunciations}
            voiceRef={settings.defaultVoice}
            error={errors.pronunciations}
            onSave={(entries) => save('pronunciations', entries)}
            onDirtyChange={setDirty}
            onCancel={() => void cancel()}
            onSaved={close}
          />
        )}
      </dialog>
    </Section>
  );
}
