import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSidecar } from '../hooks/useSidecar';
import type { VoiceBlend } from '@shared/types';
import type { VoiceRef } from '../lib/types';
import {
  blendableVoices,
  buildSections,
  effectiveParams,
  isBlend,
  languageScopes,
  resolveFilters,
  resolveVoice,
  type VoiceOption,
} from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { selectCatalogStatus, useCatalogStore } from '../store/useCatalogStore';
import {
  stopPreview,
  togglePreview,
  usePreviewBlocked,
  usePreviewStore,
} from '../store/usePreviewStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { BlendDialog } from './BlendDialog';
import { Icon } from './Icon';
import { Segmented } from './Segmented';

interface Props {
  value: VoiceRef;
  /** The saved voice that no longer exists; `value` stands in for it. */
  missing?: VoiceRef;
  onChange: (ref: VoiceRef) => void;
  disabled?: boolean;
}

export function VoicePicker({ value, missing, onChange, disabled }: Props) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** Counts openings: each starts with a fresh panel, which then stays
   * rendered so that it can fade out. 0 until the first one. */
  const [session, setSession] = useState(0);
  /** Stays rendered once closed, like the panel, so that it can fade out. */
  const [editor, setEditor] = useState<{ session: number; blend?: VoiceBlend }>();
  const currentTab = useAppStore((s) => s.currentTab);
  const catalog = useCatalogStore((s) => s.catalog);
  const empty = useCatalogStore((s) => selectCatalogStatus(s) === 'none');

  // An open popover closes when the control is disabled or its view is left.
  useEffect(() => {
    const popover = popoverRef.current;
    if (open) return () => popover?.hidePopover();
  }, [open, disabled, currentTab]);

  useEffect(() => {
    if (!open) return;
    const popover = popoverRef.current!;
    (
      popover.querySelector('input') ??
      popover.querySelector('button') ??
      popover.querySelector<HTMLElement>('.voice-none')
    )?.focus();
    popover.querySelector('[data-active]')?.scrollIntoView({ block: 'center' });
    // `empty`: the search field appears when the first voices arrive.
  }, [open, empty]);

  const close = () => {
    popoverRef.current?.hidePopover();
    triggerRef.current?.focus();
  };

  const voice = resolveVoice(catalog, value);
  let secondary = voice.secondary;
  let title = `${voice.name} · ${voice.secondary}`;
  if (missing) {
    const gone = resolveVoice(catalog, missing).name;
    secondary = `${gone} not found`;
    title =
      `The voice “${gone}” is no longer available.` +
      (missing === value ? '' : ` Using ${voice.name} instead.`);
  }

  return (
    <div className="field voice-picker">
      <span id={`${id}-label`} className="field-label">
        Voice
      </span>
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        className="voice-trigger"
        popoverTarget={disabled ? undefined : `${id}-popover`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-trigger`}
        aria-disabled={disabled || undefined}
        title={empty || !value ? undefined : title}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          e.currentTarget.click();
        }}
      >
        {empty ? (
          <span className="voice-trigger-name">No voices loaded</span>
        ) : (
          value && (
            <>
              <span className="voice-trigger-name">{voice.name}</span>
              <span className={`voice-trigger-meta${missing ? ' voice-trigger-missing' : ''}`}>
                {secondary}
              </span>
            </>
          )
        )}
        <Icon name="chevron-down" />
      </button>
      <div
        ref={popoverRef}
        id={`${id}-popover`}
        className="voice-popover"
        popover="auto"
        role="dialog"
        aria-label="Choose a voice"
        onBeforeToggle={(e) => {
          if (e.newState === 'open') setSession((n) => n + 1);
        }}
        onToggle={(e) => {
          setOpen(e.newState === 'open');
          if (e.newState === 'closed') {
            stopPreview();
            usePreviewStore.setState({ error: null });
          }
        }}
        onMouseDown={(e) => {
          // Focus stays in the search field, so the keyboard keeps working.
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        {session > 0 && (
          <VoicePanel
            key={session}
            value={value}
            close={close}
            onPick={(ref) => {
              if (ref !== value || missing) onChange(ref);
              close();
            }}
            onEditBlend={(blend) => {
              // First, so that focus returns to the trigger after the dialog.
              close();
              setEditor({ session, blend });
            }}
          />
        )}
      </div>
      {/* Not inside the popover: a dialog in a closed one doesn't render. */}
      {editor && (
        <BlendDialog
          key={editor.session}
          blend={editor.blend}
          onSaved={(ref, old) => {
            // A new blend is chosen; an edited one stays chosen if it was.
            if (!old || (old === value && old !== ref)) onChange(ref);
          }}
        />
      )}
    </div>
  );
}

interface PanelProps {
  value: VoiceRef;
  onPick: (ref: VoiceRef) => void;
  /** Opens the blend editor, for a new blend without an argument. */
  onEditBlend: (blend?: VoiceBlend) => void;
  close: () => void;
}

const savedBlend = ({ voice }: VoiceOption): VoiceBlend => ({
  name: voice.name,
  expression: voice.id,
});

function VoicePanel({ value, onPick, onEditBlend, close }: PanelProps) {
  const id = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  /** What the keyboard and the footer act on. Without a `key`, the voice's
   * first row; undefined for the first row of all. */
  const [cursor, setCursor] = useState<{ key?: string; ref: VoiceRef } | undefined>({ ref: value });

  const { status, startServer } = useSidecar();
  const { catalog, live, overdue } = useCatalogStore();
  const loadingLabel = overdue ? 'Unavailable' : 'Still loading';
  const { favourites, recents, scope, gender, params, toggleFavourite, setScope, setGender } =
    useVoiceStore();
  const { playing, error } = usePreviewStore();
  const blocked = usePreviewBlocked();

  const filters = resolveFilters(catalog, { scope, gender });
  /** A search spans all voices, so the filters don't apply. */
  const searching = !!query.trim();
  const { sections, options } = useMemo(
    () => buildSections({ catalog, live, scope, gender, query, favourites, recents }),
    [catalog, live, scope, gender, query, favourites, recents]
  );
  const active =
    options.find((o) => o.key === cursor?.key) ??
    options.find((o) => o.ref === cursor?.ref) ??
    options[0];

  const optionId = (index: number) => `${id}-option-${index}`;
  /** Why the voice can't be used right now. */
  const disabledLabel = (option: VoiceOption) =>
    option.loading ? loadingLabel : option.unavailable ? 'Unavailable' : undefined;
  const whyNoPreview = (option: VoiceOption) => blocked ?? disabledLabel(option);

  function preview(option: VoiceOption) {
    if (whyNoPreview(option)) return;
    const model = catalog.models.find((m) => m.id === option.voice.model);
    void togglePreview(option.ref, effectiveParams(model, params[option.voice.model]));
  }
  function pick(option: VoiceOption) {
    if (!disabledLabel(option)) onPick(option.ref);
  }
  function moveTo(index: number) {
    const next = options[(index + options.length) % options.length];
    if (!next) return;
    setCursor(next);
    document.getElementById(optionId(next.index))?.scrollIntoView({ block: 'nearest' });
  }

  /** A changed search or filter starts over at the first voice. */
  function toTop() {
    setCursor(undefined);
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const inSearch = e.target === searchRef.current;
    let action: (() => void) | undefined;
    if (e.key === 'Escape') action = close;
    else if (e.metaKey) {
      if (e.key.toLowerCase() === 'd') action = () => active && toggleFavourite(active.ref);
    } else if (!inSearch) return;
    else if (e.key === 'ArrowDown') action = () => moveTo((active?.index ?? -1) + 1);
    else if (e.key === 'ArrowUp') action = () => moveTo((active?.index ?? 0) - 1);
    else if (e.key === 'Home') action = () => moveTo(0);
    else if (e.key === 'End') action = () => moveTo(-1);
    else if (e.key === 'Enter') action = () => active && (e.altKey ? preview : pick)(active);
    if (!action) return;
    e.preventDefault();
    action();
  }

  const canStart = !['running', 'starting', 'stopping'].includes(status.state);
  const startButton = canStart && (
    <button
      type="button"
      className="btn"
      onClick={() => {
        void startServer();
        // The notice takes the focused button with it.
        (searchRef.current ?? emptyRef.current)?.focus();
      }}
    >
      Start Server
    </button>
  );

  if (!catalog.voices.length) {
    return (
      <div ref={emptyRef} className="voice-none" tabIndex={-1} onKeyDown={onKeyDown}>
        <p>
          {status.state === 'running'
            ? 'Loading voices…'
            : 'Voices appear once the server is running.'}
        </p>
        {startButton}
      </div>
    );
  }

  const isFavourite = !!active && favourites.includes(active.ref);
  const activeBlocked = active && whyNoPreview(active);
  const parts = blendableVoices(catalog.voices);
  const canBlend =
    parts.length > 1 &&
    (searching ||
      languageScopes({ ...catalog, voices: parts }).some((s) => s.id === filters.scope));
  const activeBlend = active && isBlend(active.voice) ? savedBlend(active) : undefined;

  return (
    <div className="voice-panel" onKeyDown={onKeyDown}>
      {status.state !== 'running' && (
        <div className="notice">
          <span className="notice-text">Start the server to preview voices.</span>
          {startButton}
        </div>
      )}
      {error && (
        <div className="notice notice-danger" role="alert">
          <span className="notice-text">{error}</span>
        </div>
      )}
      <div className="voice-filters">
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          aria-label="Search voices"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          aria-activedescendant={active && optionId(active.index)}
          placeholder="Search voices"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            toTop();
          }}
        />
        <Segmented
          label="Language"
          options={filters.scopes}
          value={filters.scope}
          disabled={searching}
          onChange={(id) => {
            setScope(id);
            toTop();
          }}
        />
        <Segmented
          label="Gender"
          options={filters.genders.map((g) => ({ id: g, label: g }))}
          value={filters.gender}
          disabled={searching}
          onChange={(id) => {
            setGender(id);
            toTop();
          }}
        />
      </div>

      {/* tabIndex: Chromium would make the scroll area a Tab stop. */}
      <div
        ref={listRef}
        id={`${id}-list`}
        className="voice-list"
        role="listbox"
        aria-label="Voices"
        tabIndex={-1}
      >
        {sections.map((section) => (
          <div key={section.id} role="group" aria-labelledby={`${id}-${section.id}`}>
            <div id={`${id}-${section.id}`} className="voice-group-title">
              {section.title}
              {section.count !== undefined && ` (${section.count})`}
            </div>
            {section.options.map((option) => (
              <VoiceRow
                key={option.key}
                id={optionId(option.index)}
                option={option}
                active={option === active}
                selected={option.ref === value}
                favourite={favourites.includes(option.ref)}
                playing={option.ref === playing}
                blocked={whyNoPreview(option)}
                disabledLabel={disabledLabel(option)}
                onPick={() => pick(option)}
                onPreview={() => {
                  setCursor(option);
                  preview(option);
                }}
                onFavourite={() => toggleFavourite(option.ref)}
                onEdit={isBlend(option.voice) ? () => onEditBlend(savedBlend(option)) : undefined}
              />
            ))}
          </div>
        ))}
        {!active && (
          <p className="voice-empty" role="status">
            {query.trim() ? `No voices match “${query.trim()}”.` : 'No voices match these filters.'}
          </p>
        )}
      </div>

      {(canBlend || activeBlend) && (
        <div className="voice-footer">
          {canBlend && (
            <button type="button" className="btn" onClick={() => onEditBlend()}>
              <Icon name="plus" />
              New Blend…
            </button>
          )}
          {activeBlend && (
            <button type="button" className="btn" onClick={() => onEditBlend(activeBlend)}>
              <Icon name="sliders" />
              Edit Blend…
            </button>
          )}
        </div>
      )}
      {active && (
        <div className="voice-footer">
          <span className="voice-footer-name">
            {active.voice.name} · {active.modelName}
          </span>
          <button
            type="button"
            className="btn"
            aria-disabled={!!activeBlocked || undefined}
            aria-keyshortcuts="Alt+Enter"
            title={activeBlocked}
            onClick={() => preview(active)}
          >
            {active.ref === playing ? 'Stop' : 'Preview'} <kbd aria-hidden="true">⌥↩</kbd>
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={isFavourite}
            aria-keyshortcuts="Meta+D"
            onClick={() => toggleFavourite(active.ref)}
          >
            <Icon name="star" fill={isFavourite ? 'currentColor' : 'none'} />
            Favourite <kbd aria-hidden="true">⌘D</kbd>
          </button>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  id: string;
  option: VoiceOption;
  active: boolean;
  selected: boolean;
  favourite: boolean;
  playing: boolean;
  /** Why the voice can't be previewed. */
  blocked?: string;
  /** Why the voice can't be picked. */
  disabledLabel?: string;
  onPick: () => void;
  onPreview: () => void;
  onFavourite: () => void;
  /** Only for blends. */
  onEdit?: () => void;
}

/** The buttons are for the pointer only; the footer has their equivalents. */
function VoiceRow({
  id,
  option,
  active,
  selected,
  favourite,
  playing,
  blocked,
  disabledLabel,
  ...on
}: RowProps) {
  const { voice, detail } = option;
  return (
    <div
      id={id}
      className="voice-option"
      role="option"
      aria-selected={selected}
      aria-disabled={!!disabledLabel || undefined}
      data-active={active || undefined}
      onClick={on.onPick}
    >
      <button
        type="button"
        className="voice-glyph"
        tabIndex={-1}
        aria-hidden="true"
        aria-disabled={!!blocked || undefined}
        title={blocked ?? (playing ? 'Stop' : 'Preview')}
        onClick={(e) => {
          e.stopPropagation();
          on.onPreview();
        }}
      >
        <Icon name={playing ? 'stop' : 'play'} />
      </button>
      <span className="voice-name">{voice.name}</span>
      <span className="voice-detail">{disabledLabel ?? detail}</span>
      {voice.quality && (
        <span
          className="voice-quality"
          title="Quality grade from the model authors (A is best)"
        >
          {voice.quality}
        </span>
      )}
      {on.onEdit ? (
        <button
          type="button"
          className="voice-glyph"
          tabIndex={-1}
          aria-hidden="true"
          title="Edit Blend"
          onClick={(e) => {
            e.stopPropagation();
            on.onEdit!();
          }}
        >
          <Icon name="sliders" />
        </button>
      ) : (
        <span className="voice-id">{voice.id}</span>
      )}
      <button
        type="button"
        className="voice-glyph"
        tabIndex={-1}
        aria-hidden="true"
        title={favourite ? 'Remove from Favourites' : 'Add to Favourites'}
        onClick={(e) => {
          e.stopPropagation();
          on.onFavourite();
        }}
      >
        <Icon name="star" fill={favourite ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}
