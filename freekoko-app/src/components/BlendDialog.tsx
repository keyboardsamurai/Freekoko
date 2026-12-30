import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  describeBlend,
  formatBlend,
  maxWeight,
  MAX_VOICES,
  MIN_VOICES,
  parseBlend,
  setWeight,
  spreadWeights,
  WEIGHT_STEP,
  type BlendTerm,
} from '../lib/blend';
import { friendlyError } from '../lib/errors';
import { confirmDialog, getAllSettings, isIpcError, setSettings } from '../lib/ipc';
import type { VoiceBlend } from '@shared/types';
import type { AppSettings, IpcError, VoiceRef } from '../lib/types';
import { blendableVoices, effectiveParams, groupVoices } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { setBlends, useCatalogStore } from '../store/useCatalogStore';
import {
  stopPreview,
  togglePreview,
  usePreviewBlocked,
  usePreviewStore,
} from '../store/usePreviewStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { Icon } from './Icon';

const MAX_NAME = 40;
const MAX_BLENDS = 50;

interface Props {
  /** The blend to edit; a new one without it. */
  blend?: VoiceBlend;
  /** `old` is the edited blend's ref before the change. */
  onSaved: (ref: VoiceRef, old?: VoiceRef) => void;
}

const blendRef = (expression: string) => makeVoiceRef(DEFAULT_MODEL, expression);

const withWeights = (rows: BlendTerm[], weights: number[]): BlendTerm[] =>
  rows.map((row, i) => ({ ...row, weight: weights[i]! }));
const weightsOf = (rows: BlendTerm[]) => rows.map((r) => r.weight);

/** An edited blend is a different voice: takes everything the renderer remembers
 * about the old ref along. */
function moveRef(old: VoiceRef, ref: VoiceRef) {
  const moved = (refs: VoiceRef[]) => [...new Set(refs.map((r) => (r === old ? ref : r)))];
  useVoiceStore.setState(({ defaultVoice, favourites, recents }) => ({
    defaultVoice: defaultVoice === old ? ref : defaultVoice,
    favourites: moved(favourites),
    recents: moved(recents),
  }));
}

/** Unsaved changes by the edited blend's expression, '' for a new one, until the
 * app quits. Shared by all pickers: a sheet closes with its view, and any picker
 * can then resume it. */
export const blendDrafts = new Map<string, { name: string; rows: BlendTerm[] }>();

export const hasDraft = (blend?: VoiceBlend) => blendDrafts.has(blend?.expression ?? '');

/** Opens as a sheet when it mounts. Weights are percentages that always add up
 * to 100: moving one shares the rest among the others in proportion. */
export function BlendDialog({ blend, onSaved }: Props) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const currentTab = useAppStore((s) => s.currentTab);
  const catalog = useCatalogStore((s) => s.catalog);
  const storedParams = useVoiceStore((s) => s.params[DEFAULT_MODEL]);
  const { playing, error: previewError } = usePreviewStore();
  const blocked = usePreviewBlocked();

  const voices = blendableVoices(catalog.voices);
  const model = catalog.models.find((m) => m.id === DEFAULT_MODEL);
  const draftKey = blend?.expression ?? '';
  const [initialRows] = useState<BlendTerm[]>(() => {
    const saved = blend && parseBlend(blend.expression);
    if (saved) return withWeights(saved, spreadWeights(weightsOf(saved)));
    const first = voices.find((v) => v.id === model?.defaultVoice) ?? voices[0];
    const second = voices.find((v) => v !== first);
    return [first, second].flatMap((v) => (v ? { id: v.id, weight: 50 } : []));
  });
  const [name, setName] = useState(() => blendDrafts.get(draftKey)?.name ?? blend?.name ?? '');
  const [rows, setRows] = useState(() => blendDrafts.get(draftKey)?.rows ?? initialRows);
  const [error, setError] = useState<{ text: string; inName?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    usePreviewStore.setState({ error: null });
    dialogRef.current!.showModal();
  }, []);
  // In a hidden view it would be invisible and still block the window.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => dialog?.close();
  }, [currentTab]);

  const dirty =
    name.trim() !== (blend?.name ?? '') || formatBlend(rows) !== formatBlend(initialRows);
  useEffect(() => {
    if (dirty) blendDrafts.set(draftKey, { name, rows });
    else blendDrafts.delete(draftKey);
  }, [draftKey, dirty, name, rows]);

  /** Closes for good: nothing is left to resume. */
  function finish() {
    blendDrafts.delete(draftKey);
    dialogRef.current?.close();
  }
  async function cancel() {
    if (
      dirty &&
      !(await confirmDialog({
        message: 'Discard changes?',
        detail: blend
          ? `Your changes to “${blend.name}” have not been saved.`
          : 'The new blend has not been saved.',
        confirmLabel: 'Discard',
        destructive: true,
      }))
    ) {
      return;
    }
    finish();
  }

  const nameOf = (voiceId: string) => voices.find((v) => v.id === voiceId)?.name ?? voiceId;
  const expression = formatBlend(rows);
  const ref = blendRef(expression);
  const free = voices.find((v) => !rows.some((r) => r.id === v.id));
  const gone = rows.find((r) => !voices.some((v) => v.id === r.id));
  const goneText = gone && `The voice “${gone.id}” is no longer available. Choose another.`;
  const noPreview = blocked ?? goneText;
  const canAdd = rows.length < MAX_VOICES && !!free;
  const canRemove = rows.length > MIN_VOICES;

  function change(next: BlendTerm[]) {
    setRows(next);
    setError(null);
  }
  function add() {
    if (!canAdd) return;
    const share = Math.round(100 / (rows.length + 1) / WEIGHT_STEP) * WEIGHT_STEP;
    change([
      ...withWeights(rows, spreadWeights(weightsOf(rows), 100 - share)),
      { id: free.id, weight: share },
    ]);
  }
  function remove(index: number) {
    if (!canRemove) return;
    const rest = rows.filter((_, i) => i !== index);
    change(withWeights(rest, spreadWeights(weightsOf(rest))));
    // The pressed button may be gone or disabled now.
    addRef.current?.focus();
  }

  /** Writes what `edit` makes of the settings as they are now; it may refuse
   * by returning an error. Closes the sheet once saved. */
  async function save(
    edit: (now: AppSettings) => (Partial<AppSettings> & Pick<AppSettings, 'voiceBlends'>) | string,
    done?: () => void
  ) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const patch = edit(await getAllSettings());
      if (typeof patch === 'string') return setError({ text: patch });
      const res: AppSettings | IpcError = await setSettings(patch);
      if (isIpcError(res)) {
        return setError({ text: `Couldn't save the blend. ${friendlyError(res.error)}` });
      }
      setBlends(patch.voiceBlends);
      done?.();
      finish();
    } catch {
      setError({ text: `Couldn't save the blend. ${friendlyError('ipc_failed')}` });
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const entry = { name: name.trim(), expression };
    const refuseName = (text: string) => {
      setError({ text, inName: true });
      nameRef.current?.focus();
    };
    if (!entry.name) return refuseName('Enter a name for the blend.');
    if (goneText) return setError({ text: goneText });
    const old = blend && blendRef(blend.expression);
    void save(
      ({ voiceBlends, defaultVoice }) => {
        const others = voiceBlends.filter((b) => b.name !== blend?.name);
        const sameName = others.find((b) => b.name.toLowerCase() === entry.name.toLowerCase());
        if (sameName) return `There is already a blend named “${sameName.name}”.`;
        const sameMix = others.find((b) => b.expression === expression);
        if (sameMix) return `“${sameMix.name}” is already this mix.`;
        if (others.length >= MAX_BLENDS) return `You can save up to ${MAX_BLENDS} blends.`;
        return {
          voiceBlends:
            others.length < voiceBlends.length
              ? voiceBlends.map((b) => (b.name === blend?.name ? entry : b))
              : [...others, entry],
          ...(old && old !== ref && defaultVoice === old ? { defaultVoice: ref } : {}),
        };
      },
      () => {
        if (old) moveRef(old, ref);
        onSaved(ref, old);
      }
    );
  }

  async function removeBlend({ name, expression }: VoiceBlend) {
    const isDefault = useVoiceStore.getState().defaultVoice === blendRef(expression);
    const standard = model?.defaultVoice ?? 'af_heart';
    const ok = await confirmDialog({
      message: `Delete the blend “${name}”?`,
      detail:
        "This can't be undone." +
        (isDefault ? ` ${nameOf(standard)} becomes the default voice.` : ''),
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await save(({ voiceBlends, defaultVoice }) => ({
      voiceBlends: voiceBlends.filter((b) => b.name !== name),
      ...(defaultVoice === blendRef(expression) && { defaultVoice: blendRef(standard) }),
    }));
  }

  const shownError = error?.text ?? previewError;
  const groups = groupVoices(voices);

  return (
    <dialog
      ref={dialogRef}
      className="sheet blend-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => {
        if (!dirty) return;
        e.preventDefault();
        void cancel();
      }}
      onClose={stopPreview}
    >
      <form noValidate onSubmit={submit}>
        <div className="sheet-header">
          <h2 id={`${id}-title`}>{blend ? 'Edit Blend' : 'New Blend'}</h2>
          <p>Mix two to four English voices into a new one. The first sets the accent.</p>
        </div>
        <div className="sheet-body">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              ref={nameRef}
              type="text"
              className={error?.inName ? 'invalid' : undefined}
              aria-invalid={error?.inName || undefined}
              aria-describedby={error?.inName ? `${id}-error` : undefined}
              required
              maxLength={MAX_NAME}
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
            />
          </label>
          {rows.map((row, i) => (
            <div key={i} className="speed-row blend-row">
              <select
                aria-label={`Voice ${i + 1}`}
                value={row.id}
                onChange={(e) => 
                  change(rows.map((r) => (r === row ? { ...r, id: e.target.value } : r)))
                }
              >
                {!voices.some((v) => v.id === row.id) && (
                  <option value={row.id}>{row.id} (unavailable)</option>
                )}
                {groups.map((group) => (
                  <optgroup key={group.language} label={group.languageName}>
                    {group.voices.map((v) => (
                      <option
                        key={v.id}
                        value={v.id}
                        disabled={v.id !== row.id && rows.some((r) => r.id === v.id)}
                      >
                        {v.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <input
                type="range"
                aria-label={`Weight of ${nameOf(row.id)}`}
                aria-valuetext={`${row.weight} %`}
                min={WEIGHT_STEP}
                max={maxWeight(rows.length)}
                step={WEIGHT_STEP}
                value={row.weight}
                onChange={(e) =>
                  change(withWeights(rows, setWeight(weightsOf(rows), i, Number(e.target.value))))
                }
              />
              <span className="speed-value" aria-hidden="true">
                {row.weight} %
              </span>
              <button
                type="button"
                className="btn btn-icon"
                aria-label={`Remove ${nameOf(row.id)}`}
                aria-disabled={!canRemove || undefined}
                title={canRemove ? 'Remove' : 'A blend needs two voices'}
                onClick={() => remove(i)}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <div className="blend-actions">
            <button
              ref={addRef}
              type="button"
              className="btn"
              aria-disabled={!canAdd || undefined}
              title={canAdd ? undefined : `A blend has at most ${MAX_VOICES} voices`}
              onClick={add}
            >
              <Icon name="plus" />
              Add Voice
            </button>
            <button
              type="button"
              className="btn"
              aria-disabled={!!noPreview || undefined}
              title={noPreview}
              aria-description={describeBlend(rows, nameOf)}
              onClick={() => {
                if (!noPreview) void togglePreview(ref, effectiveParams(model, storedParams));
              }}
            >
              <Icon name={playing === ref ? 'stop' : 'play'} />
              {playing === ref ? 'Stop' : 'Preview'}
            </button>
          </div>
          {shownError && (
            <div id={`${id}-error`} className="banner banner-error" role="alert">
              {shownError}
            </div>
          )}
        </div>
        <div className="sheet-footer">
          {blend && (
            <button
              type="button"
              className="btn btn-danger sheet-footer-start"
              onClick={() => void removeBlend(blend)}
            >
              Delete
            </button>
          )}
          <button type="button" className="btn" onClick={() => void cancel()}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" aria-disabled={busy || undefined}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}
