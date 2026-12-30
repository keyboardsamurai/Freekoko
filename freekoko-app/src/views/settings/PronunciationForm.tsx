import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Pronunciation, VoiceRef } from '@shared/types';

import { Icon } from '../../components/Icon';
import { usePreviewBlocked } from '../../store/usePreviewStore';
import { usePronunciationDraftStore } from '../../store/usePronunciationDraftStore';
import { cleanEntries, entryErrors, MAX_ENTRIES } from './pronunciations';
import { RowError } from './shared';
import { useAudition } from './useAudition';

interface EntryRow extends Pronunciation {
  id: number;
}

interface Props {
  /** False while the sheet fades out. */
  open: boolean;
  entries: Pronunciation[];
  /** Speaks the respellings. */
  voiceRef: VoiceRef;
  /** Why the last save failed. */
  error?: string;
  onSave: (entries: Pronunciation[]) => Promise<boolean>;
  onCancel: () => void;
  onSaved: () => void;
}

/** The contents of the pronunciation sheet. Edits a copy, kept in the draft store
 * while it differs from `entries`; Save hands it over. */
export function PronunciationForm({
  open,
  entries,
  voiceRef,
  error,
  onSave,
  onCancel,
  onSaved,
}: Props) {
  const [rows, setRows] = useState<EntryRow[]>(() =>
    (
      usePronunciationDraftStore.getState().rows ??
      (entries.length ? entries : [{ from: '', to: '' }])
    ).map(({ from, to }, id) => ({ id, from, to }))
  );
  const nextId = useRef(rows.length);
  const [added, setAdded] = useState<number>();
  /** Save was pressed, so unfinished rows count as mistakes. */
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  const blocked = usePreviewBlocked();
  const { playingId, error: auditionError, toggle, stop } = useAudition(voiceRef);
  useEffect(() => {
    if (!open || blocked) stop();
  }, [open, blocked, stop]);

  useEffect(() => {
    // Once closed, the draft is the parent's to keep or drop.
    if (!open) return;
    const dirty = JSON.stringify(cleanEntries(rows)) !== JSON.stringify(cleanEntries(entries));
    usePronunciationDraftStore
      .getState()
      .setRows(dirty ? rows.map(({ from, to }) => ({ from, to })) : null);
  }, [open, rows, entries]);

  const errors = entryErrors(rows);
  const full = rows.length >= MAX_ENTRIES;

  function change(id: number, patch: Partial<Pronunciation>) {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function add() {
    if (full) return;
    const id = nextId.current++;
    setRows((prev) => [...prev, { id, from: '', to: '' }]);
    setAdded(id);
  }

  function remove(row: EntryRow, button: HTMLButtonElement) {
    if (row.id === playingId) stop();
    // Or the focus would be lost with the button.
    const tr = button.closest('tr');
    const neighbour = tr?.nextElementSibling ?? tr?.previousElementSibling;
    (neighbour?.querySelector<HTMLElement>('[data-remove]') ?? addButton.current)?.focus();
    setRows((prev) => prev.filter((r) => r.id !== row.id));
  }

  function onKeyDown(e: KeyboardEvent, index: number) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (e.metaKey) return form.current?.requestSubmit();
    if (index === rows.length - 1) return add();
    focusField('from', index + 1);
  }

  const focusField = (field: 'from' | 'to', index: number) =>
    form.current?.querySelectorAll<HTMLElement>(`[data-field="${field}"]`)[index]?.focus();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const bad = errors.findIndex(Boolean);
    if (bad >= 0) {
      setSubmitted(true);
      focusField(errors[bad]!.field, bad);
      return;
    }
    setSaving(true);
    const saved = await onSave(cleanEntries(rows));
    setSaving(false);
    setFailed(!saved);
    if (saved) onSaved();
  }

  return (
    <form ref={form} noValidate onSubmit={submit}>
      <div className="sheet-header">
        <h2 id="pronunciation-title">Pronunciation</h2>
        <p>Only whole words are replaced, and capitals matter: “Polish” and “polish” differ.</p>
      </div>
      <div className="sheet-body">
        <table className="pronunciation-table">
          <thead>
            <tr>
              <th scope="col">Word</th>
              <th scope="col">Respelling</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const found = errors[index];
              const rowError = found && (submitted || !found.missing) ? found : null;
              const errorId = `pronunciation-${row.id}-error`;
              const name = row.from.trim() || `row ${index + 1}`;
              const playing = row.id === playingId;
              const field = (key: 'from' | 'to', label: string) => {
                const invalid = rowError?.field === key;
                return (
                  <td>
                    <input
                      type="text"
                      data-field={key}
                      aria-label={`${label}, row ${index + 1}`}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? errorId : undefined}
                      className={invalid ? 'invalid' : ''}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      autoFocus={key === 'from' && row.id === added}
                      value={row[key]}
                      onChange={(e) => change(row.id, { [key]: e.target.value })}
                      onKeyDown={(e) => onKeyDown(e, index)}
                    />
                    {invalid && <RowError id={errorId} text={rowError?.text} />}
                  </td>
                );
              };
              return (
                <tr key={row.id}>
                  {field('from', 'Word')}
                  {field('to', 'Respelling')}
                  <td className="pronunciation-actions">
                    <button
                      type="button"
                      className="btn btn-icon"
                      aria-label={playing ? `Stop preview of ${name}` : `Preview ${name}`}
                      title={blocked ?? (playing ? 'Stop Preview' : 'Preview')}
                      aria-disabled={!!blocked || !row.to.trim() || undefined}
                      onClick={() => {
                        if (!blocked && row.to.trim()) void toggle(row.id, row.to.trim());
                      }}
                    >
                      <Icon name={playing ? 'stop' : 'play'} />
                    </button>
                    <button
                      type="button"
                      data-remove
                      className="btn btn-icon"
                      aria-label={`Remove ${name}`}
                      title="Remove"
                      onClick={(e) => remove(row, e.currentTarget)}
                    >
                      <Icon name="trash" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <RowError text={auditionError} />
        <RowError text={failed ? error : undefined} />
      </div>
      <div className="sheet-footer">
        <button
          ref={addButton}
          type="button"
          className="btn sheet-footer-start"
          aria-disabled={full || undefined}
          title={full ? `The list is full (${MAX_ENTRIES} words). Remove one to add another.` : undefined}
          onClick={add}
        >
          <Icon name="plus" /> Add Word
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" aria-disabled={saving || undefined}>
          Save
        </button>
      </div>
    </form>
  );
}
