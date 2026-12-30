import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSidecar } from '../hooks/useSidecar';
import type { VoiceBlend } from '@shared/types';
import type { VoiceRef } from '../lib/types';
import {
  accentOf,
  blendableVoices,
  buildSections,
  effectiveParams,
  familyOf,
  filtersFor,
  isBlend,
  languageScopes,
  resolveFilters,
  resolveVoice,
  type GenderFilter,
  type LanguageScope,
  type VoiceOption,
} from '../lib/voiceCatalog';
import { isServerComing, serverHint } from '../lib/serverStatus';
import { useAppStore } from '../store/useAppStore';
import { selectCatalogStatus, useCatalogStore } from '../store/useCatalogStore';
import {
  stopPreview,
  togglePreview,
  usePreviewBlocked,
  usePreviewStore,
} from '../store/usePreviewStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { BlendDialog, hasDraft } from './BlendDialog';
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
  const failed = useCatalogStore((s) => s.error !== null);
  const loading =
    useAppStore((s) => s.status.state === 'running' || isServerComing(s.status)) && !failed;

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
    <div
      className="field voice-picker"
      onBlur={(e) => {
        // Without a target, the window lost the focus or the focused button went.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
          popoverRef.current?.hidePopover();
        }
      }}
    >
      <span id={`${id}-label`} className="field-label">
        Voice
      </span>
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        className="voice-trigger"
        popoverTarget={disabled ? undefined : `${id}-popover`}
        aria-haspopup="dialog"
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
          <span className="voice-trigger-name">
            {loading ? 'Loading voices…' : 'No voices loaded'}
          </span>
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
  const { favourites, recents, params, toggleFavourite, ...remembered } = useVoiceStore();
  /** The filters once they were changed here. */
  const [chosen, setChosen] = useState<{ scope: LanguageScope; gender: GenderFilter }>();
  const [showAll, setShowAll] = useState(false);
  const { playing, error } = usePreviewStore();
  const blocked = usePreviewBlocked();

  const { scope, gender } = chosen ?? filtersFor(catalog, value, remembered);
  /** A search spans all languages. */
  const searching = !!query.trim();
  const filters = resolveFilters(catalog, { scope: searching ? 'all' : scope, gender });
  const { sections, options, collapsed } = useMemo(
    () =>
      buildSections({
        catalog,
        live,
        scope,
        gender: filters.gender,
        query,
        favourites,
        recents,
        current: value,
        showAll,
      }),
    [catalog, live, scope, filters.gender, query, favourites, recents, value, showAll]
  );
  const active =
    options.find((o) => o.key === cursor?.key) ??
    options.find((o) => o.ref === cursor?.ref) ??
    // A voice that isn't listed (yet) must not turn into another one.
    (cursor ? undefined : options[0]);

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

  function filter(change: Partial<{ scope: LanguageScope; gender: GenderFilter }>) {
    const next = { scope: scope ?? 'all', gender: filters.gender, ...change };
    setChosen(next);
    remembered.setScope(next.scope);
    remembered.setGender(next.gender);
    toTop();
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

  const noServer = serverHint(status, 'preview voices');
  const canStart = !!noServer && status.state !== 'stopping' && !isServerComing(status);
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
          {!canStart && status.state !== 'stopping'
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
      {noServer && (
        <div className="notice">
          <span className="notice-text">{noServer}</span>
          {startButton}
        </div>
      )}
      {live &&
        catalog.models
          .filter((m) => !m.loaded)
          .map((m) => (
            <div key={m.id} className="notice" role="status">
              <span className="notice-text">
                {overdue
                  ? `The ${familyOf(m.id, m)} voices couldn't be loaded. Restart the server, or install freekoko again.`
                  : `Loading ${familyOf(m.id, m)} voices…`}
              </span>
            </div>
          ))}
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
          onChange={(id) => filter({ scope: id })}
        />
        <Segmented
          label="Gender"
          options={filters.genders.map((g) => ({ id: g, label: g }))}
          value={filters.gender}
          onChange={(id) => filter({ gender: id })}
        />
      </div>

      {/* tabIndex: Chromium would make the scroll area a Tab stop. */}
      <div ref={listRef} className="voice-list" tabIndex={-1}>
        <div id={`${id}-list`} role="listbox" aria-label="Voices">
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
        </div>
        {collapsed.map(({ family, count }) => (
          <button
            key={family}
            type="button"
            className="btn voice-show-all"
            onClick={() => {
              setShowAll(true);
              // This button is about to go.
              searchRef.current?.focus();
            }}
          >
            Show All {count} {family} Voices
          </button>
        ))}
        {!options.length && (
          <p className="voice-empty" role="status">
            {!searching
              ? 'No voices match these filters.'
              : `No voices match “${query.trim()}”` +
                (filters.gender === 'Any' ? '.' : ` with the filter “${filters.gender}”.`)}
          </p>
        )}
      </div>

      {(canBlend || activeBlend) && (
        <div className="voice-footer">
          {canBlend && (
            <button type="button" className="btn" onClick={() => onEditBlend()}>
              <Icon name="plus" />
              {hasDraft() ? 'Resume New Blend…' : 'New Blend…'}
            </button>
          )}
          {activeBlend && (
            <button type="button" className="btn" onClick={() => onEditBlend(activeBlend)}>
              <Icon name="sliders" />
              {hasDraft(activeBlend) ? 'Resume Editing…' : 'Edit Blend…'}
            </button>
          )}
        </div>
      )}
      {active && (
        <div className="voice-footer">
          <span className="voice-footer-name">
            {active.voice.name} · {accentOf(active.voice)}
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
      {on.onEdit && (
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
