import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { friendlyError } from '../lib/errors';
import { fullCatalog, kartoffel, kokoro, kokoroVoices } from '../lib/voiceCatalog.fixture';
import { useDefaultVoice } from '../hooks/useVoices';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { stopPreview } from '../store/usePreviewStore';
import { useStudioStore } from '../store/useStudioStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { withBlends } from '../lib/voiceCatalog';
import { stubDialog } from '../test/dialog';
import { stubPopover } from '../test/popover';
import { blendDrafts } from './BlendDialog';
import { VoicePicker } from './VoicePicker';
import type { AudiobookState } from '../lib/types';

const preview = vi.fn();
const start = vi.fn();
const setSettings = vi.fn();
const confirm = vi.fn();
const play = vi.fn();
const pause = vi.fn();
let audios: HTMLAudioElement[];
let settings: { voiceBlends: { name: string; expression: string }[]; defaultVoice: string };

beforeEach(() => {
  stubPopover();
  stubDialog();
  localStorage.clear();
  blendDrafts.clear();
  confirm.mockReset().mockResolvedValue(false);
  settings = { voiceBlends: [], defaultVoice: 'kokoro:af_heart' };
  preview.mockReset().mockResolvedValue({ ok: true, bytes: new Uint8Array(4) });
  start.mockReset().mockResolvedValue({ state: 'starting', port: 5002 });
  setSettings.mockReset().mockResolvedValue({});
  play.mockReset().mockResolvedValue(undefined);
  pause.mockReset();
  audios = [];
  vi.stubGlobal(
    'Audio',
    class {
      constructor(public src: string) {
        audios.push(this as unknown as HTMLAudioElement);
      }
      play = play;
      pause = pause;
    }
  );
  useAppStore.setState({
    currentTab: 'generate',
    status: { state: 'running', port: 5002 },
    audiobook: null,
  });
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useStudioStore.setState({ running: false });
  useCatalogStore.setState({ catalog: fullCatalog, live: true, overdue: false, error: null });
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    defaultVoice: 'kokoro:af_heart',
    scope: 'all',
  });
  window.electronAPI = {
    supervisor: { start },
    settings: { set: setSettings, getAll: async () => settings },
    tts: { preview },
    dialog: { confirm },
  } as unknown as Window['electronAPI'];
});

afterEach(() => {
  cleanup();
  stopPreview();
  vi.unstubAllGlobals();
});

function Picker({ disabled }: { disabled?: boolean }) {
  const { ref, missing, select } = useDefaultVoice();
  return <VoicePicker value={ref} missing={missing} onChange={select} disabled={disabled} />;
}

const trigger = () => screen.getByRole('button', { name: /^Voice/ });
const search = () => screen.getByRole('combobox', { name: 'Search voices' });
const button = (name: RegExp) => screen.getByRole('button', { name });
const titles = () =>
  screen.getAllByRole('group').map((g) => document.getElementById(g.getAttribute('aria-labelledby')!)!.textContent);
const active = () =>
  document.getElementById(search().getAttribute('aria-activedescendant')!)?.querySelector('.voice-name')
    ?.textContent;
const press = (init: KeyboardEventInit, target: Element = search()) =>
  act(async () => {
    fireEvent.keyDown(target, init);
  });
const type = (value: string) => fireEvent.change(search(), { target: { value } });

const showAll = () => fireEvent.click(button(/^Show All/));

function open() {
  render(<Picker />);
  fireEvent.click(trigger());
}

describe('list', () => {
  it('shows every section of a two-model catalogue', () => {
    useVoiceStore.setState({ favourites: ['kokoro:af_sky'], recents: ['kartoffel-nano:m10'] });
    open();
    expect(titles()).toEqual([
      'Favourites',
      'Recent',
      'German voices · Recommended',
      'English voices · Female (13)',
      'English voices · Male (5)',
    ]);
    expect(button(/^Show All/)).toHaveTextContent('Show All 74 German Voices');
    showAll();
    expect(search()).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^Show All/ })).toBeNull();
    expect(titles().slice(-3)).toEqual([
      'German voices · Female (26)',
      'German voices · Male (25)',
      'German voices · Other (23)',
    ]);
    const sky = screen.getAllByRole('option', { name: /Sky/ })[0]!;
    expect(sky).toHaveTextContent(/^SkyAmerican · Female$/);
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Heart');
  });

  it('searches, and says when nothing matches', () => {
    open();
    type('storyteller');
    expect(titles()).toEqual(['German voices (1)']);
    expect(active()).toBe('Female 29');
    type('zzz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No voices match “zzz”.')).toBeInTheDocument();
    expect(search()).not.toHaveAttribute('aria-activedescendant');
  });

  it('searches all languages, but only the chosen gender', () => {
    useVoiceStore.setState({
      defaultVoice: 'kartoffel-nano:m10',
      scope: 'de',
      gender: 'Male',
    });
    open();
    const radio = (name: string) => screen.getByRole('radio', { name });
    type('heart');
    expect(screen.getByText('No voices match “heart” with the filter “Male”.')).toBeInTheDocument();
    expect(radio('English')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(radio('Any'));
    expect(active()).toBe('Heart');
    type('');
    expect(radio('English')).toBeEnabled();
    expect(radio('German')).toBeChecked();
  });

  it('never opens with filters that hide the current voice', async () => {
    useVoiceStore.setState({ scope: 'de', gender: 'Male' });
    open();
    expect(active()).toBe('Heart');
    await press({ key: 'Enter' });
    expect(setSettings).not.toHaveBeenCalled();
    expect(useVoiceStore.getState()).toMatchObject({ scope: 'de', gender: 'Male' });
  });

  it('Return keeps a current voice that is not listed yet', async () => {
    useVoiceStore.setState({ defaultVoice: 'kartoffel-nano:m02' });
    useCatalogStore.setState({
      catalog: { models: [kokoro, { ...kartoffel, loaded: false }], voices: kokoroVoices },
    });
    open();
    await press({ key: 'Enter' });
    expect(setSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    act(() => useCatalogStore.setState({ catalog: fullCatalog }));
    expect(active()).toBe('Male 02');
  });

  it('filters by language and gender, and remembers both', () => {
    open();
    const genders = within(screen.getByRole('radiogroup', { name: 'Gender' }));
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(screen.getAllByRole('option')).toHaveLength(18);
    expect(genders.queryByRole('radio', { name: 'Other' })).toBeNull();
    const scroller = screen.getByRole('listbox').parentElement!;
    scroller.scrollTop = 500;
    fireEvent.click(screen.getByRole('radio', { name: 'German' }));
    expect(scroller.scrollTop).toBe(0);
    expect(active()).toBe('Female 01');
    fireEvent.click(genders.getByRole('radio', { name: 'Other' }));
    showAll();
    expect(titles().at(-1)).toBe('German voices · Other (23)');
    expect(useVoiceStore.getState()).toMatchObject({ scope: 'de', gender: 'Other' });
  });
});

describe('keyboard', () => {
  it('opens in the search field at the current voice', () => {
    render(<Picker />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(search()).toHaveFocus();
    expect(active()).toBe('Heart');
  });

  it('moves with the arrows, Home and End, and wraps around', async () => {
    open();
    await press({ key: 'Home' });
    expect(active()).toBe('Female 01');
    await press({ key: 'ArrowDown' });
    const second = active();
    expect(second).not.toBe('Female 01');
    await press({ key: 'ArrowUp' });
    await press({ key: 'ArrowUp' });
    const last = active();
    expect(last).toBe('Echo');
    await press({ key: 'Home' });
    await press({ key: 'End' });
    expect(active()).toBe(last);
  });

  it('Return makes the voice the default, closes, and gives focus back', async () => {
    open();
    type('m10');
    await press({ key: 'Enter' });
    expect(setSettings).toHaveBeenCalledWith({ defaultVoice: 'kartoffel-nano:m10' });
    expect(useVoiceStore.getState().recents).toEqual([]);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveTextContent('Male 10German');
  });

  it('Escape closes without a change, and nobody else sees it', async () => {
    const seen = vi.fn();
    const listener = (e: KeyboardEvent) => seen(e.defaultPrevented);
    window.addEventListener('keydown', listener);
    open();
    await press({ key: 'ArrowDown' });
    seen.mockClear();
    await press({ key: 'Escape' });
    window.removeEventListener('keydown', listener);
    expect(seen).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger()).toHaveFocus();
    expect(setSettings).not.toHaveBeenCalled();
  });

  it('Cmd+D and the button toggle the favourite and stay on the voice', async () => {
    open();
    type('af_sky');
    await press({ key: 'd', metaKey: true });
    expect(useVoiceStore.getState().favourites).toEqual(['kokoro:af_sky']);
    expect(button(/^Favourite/)).toHaveAttribute('aria-pressed', 'true');
    type('');
    await press({ key: 'Home' });
    expect(active()).toBe('Sky');
    fireEvent.click(button(/^Favourite/));
    expect(useVoiceStore.getState().favourites).toEqual([]);
    expect(active()).toBe('Sky');
  });

  it('leaves the glyphs to the pointer', () => {
    open();
    const row = screen.getAllByRole('option', { name: /Sky/ })[0]!;
    const glyphs = [...row.querySelectorAll('button')];
    expect(glyphs).toHaveLength(2);
    for (const glyph of glyphs) {
      expect(glyph).toHaveAttribute('aria-hidden', 'true');
      expect(glyph).toHaveAttribute('tabindex', '-1');
    }
    fireEvent.click(glyphs[1]!);
    expect(useVoiceStore.getState().favourites).toEqual(['kokoro:af_sky']);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('closes when Tab leaves it, without taking the focus back', () => {
    render(
      <>
        <Picker />
        <button type="button">Next</button>
      </>
    );
    expect(trigger()).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger());
    act(() => trigger().focus());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    act(() => search().focus());
    act(() => button(/^Next$/).focus());
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(button(/^Next$/)).toHaveFocus();
  });

  it('closes when it is disabled or its view is left', () => {
    const { rerender } = render(<Picker />);
    fireEvent.click(trigger());
    rerender(<Picker disabled />);
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(trigger());
    expect(screen.queryByRole('listbox')).toBeNull();
    rerender(<Picker />);
    fireEvent.click(trigger());
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    act(() => useAppStore.setState({ currentTab: 'logs' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('preview', () => {
  const altReturn = () => press({ key: 'Enter', altKey: true });

  it('sends voice and parameters, caches the sample, and is not a use', async () => {
    useVoiceStore.getState().setParam('kartoffel-nano', 'emotion', 'sad');
    open();
    type('m10');
    await altReturn();
    expect(preview.mock.calls).toEqual([
      [{ voiceRef: 'kartoffel-nano:m10', params: { emotion: 'sad', strength: 1 } }],
    ]);
    expect(play).toHaveBeenCalledTimes(1);
    expect(button(/^Stop/)).toBeInTheDocument();

    act(() => audios[0]!.onended!(new Event('ended')));
    fireEvent.click(button(/^Preview/));
    await act(async () => undefined);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);

    await altReturn(); // stops
    act(() => useVoiceStore.getState().setParam('kartoffel-nano', 'emotion', 'happy'));
    await altReturn();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(useVoiceStore.getState().recents).toEqual([]);
    expect(setSettings).not.toHaveBeenCalled();
  });

  it('plays one sample at a time, also when an answer comes late', async () => {
    let answer!: (v: unknown) => void;
    preview.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    open();
    const glyph = (name: RegExp) =>
      screen.getAllByRole('option', { name })[0]!.querySelector('button')!;
    fireEvent.click(glyph(/Bella/));
    expect(glyph(/Bella/)).toHaveAttribute('title', 'Stop');
    await act(async () => fireEvent.click(glyph(/Nova/)));
    expect(glyph(/Bella/)).toHaveAttribute('title', 'Preview');
    expect(glyph(/Nova/)).toHaveAttribute('title', 'Stop');
    await act(async () => answer({ ok: true, bytes: new Uint8Array(4) }));
    expect(audios).toHaveLength(1);
    fireEvent.click(glyph(/Nova/));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(glyph(/Nova/)).toHaveAttribute('title', 'Preview');
  });

  it('stops when the popover closes', async () => {
    open();
    type('af_kore');
    await altReturn();
    await press({ key: 'Escape' });
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it.each([
    { error: 'timeout', message: 'aborted' },
    { error: 'preview_failed', message: 'fetch failed' },
  ])('reports a failure as a sentence: %o', async (failure) => {
    preview.mockResolvedValue(failure);
    open();
    type('af_river');
    await altReturn();
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Couldn't play the preview. ${friendlyError(failure.error)}`
    );
    expect(button(/^Preview/)).toBeInTheDocument();
  });

  it.each([
    ['generating', () => usePlayerStore.setState({ generating: true }), 'Previews are available when generating or converting has finished.'],
    ['converting', () => useAppStore.setState({ audiobook: { running: true } as AudiobookState }), 'Previews are available when generating or converting has finished.'],
    ['a Studio run', () => useStudioStore.setState({ running: true }), 'Previews are available when generating or converting has finished.'],
    [
      'stopped',
      () => useAppStore.setState({ status: { state: 'idle', port: 5002 } }),
      'Start the server to preview voices.',
    ],
    [
      'starting',
      () => useAppStore.setState({ status: { state: 'starting', port: 5002 } }),
      'Waiting for the server…',
    ],
  ])('is unavailable while %s', async (_name, block, reason) => {
    block();
    open();
    expect(button(/^Preview/)).toHaveAttribute('aria-disabled', 'true');
    expect(button(/^Preview/)).toHaveAttribute('title', reason);
    fireEvent.click(button(/^Preview/));
    await altReturn();
    const glyph = screen.getAllByRole('option')[0]!.querySelector('button')!;
    expect(glyph).toHaveAttribute('title', reason);
    fireEvent.click(glyph);
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('without a full catalogue', () => {
  it('server stopped: lists the cached voices and offers to start', async () => {
    useAppStore.setState({ status: { state: 'idle', port: 5002 } });
    useCatalogStore.setState({ live: false });
    open();
    expect(trigger()).toHaveTextContent('Heart');
    expect(search()).toHaveFocus();
    expect(screen.getAllByRole('option').length).toBeGreaterThan(20);
    expect(screen.getByText('Start the server to preview voices.')).toBeInTheDocument();
    await act(async () => button(/^Start Server$/).click());
    expect(start).toHaveBeenCalledTimes(1);
    expect(search()).toHaveFocus();
  });

  it('says that voices load while the server starts, and offers no start', () => {
    useAppStore.setState({ status: { state: 'starting', port: 5002 } });
    useCatalogStore.setState({ live: false });
    open();
    expect(screen.getByText('Waiting for the server…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start Server$/ })).toBeNull();
    act(() => useCatalogStore.setState({ catalog: { models: [], voices: [] } }));
    expect(trigger()).toHaveTextContent('Loading voices…');
    expect(document.querySelector('.voice-none')).toHaveTextContent('Loading voices…');
    act(() => useCatalogStore.setState({ error: 'voices_failed' }));
    expect(trigger()).toHaveTextContent('No voices loaded');
  });

  it('no catalogue: says so and offers to start', async () => {
    useAppStore.setState({ status: { state: 'idle', port: 5002 } });
    useCatalogStore.setState({ catalog: { models: [], voices: [] }, live: false });
    open();
    expect(trigger()).toHaveTextContent('No voices loaded');
    expect(screen.getByText('Voices appear once the server is running.')).toBeInTheDocument();
    button(/^Start Server$/).focus();
    await act(async () => button(/^Start Server$/).click());
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /^Start Server$/ })).toBeNull();
    const panel = document.querySelector('.voice-none');
    expect(panel).toHaveFocus();

    act(() => useCatalogStore.setState({ catalog: fullCatalog, live: true }));
    expect(search()).toHaveFocus();
  });

  it('moves into the search field when voices arrive in an open popover', () => {
    useCatalogStore.setState({ catalog: { models: [], voices: [] } });
    open();
    expect(screen.getByText('Loading voices…', { selector: 'p' })).toBeInTheDocument();
    act(() => useCatalogStore.setState({ catalog: fullCatalog }));
    expect(search()).toHaveFocus();
  });

  it('says that the German voices are loading, or could not be loaded', () => {
    useCatalogStore.setState({
      catalog: { models: [kokoro, { ...kartoffel, loaded: false }], voices: kokoroVoices },
    });
    open();
    expect(screen.getByText('Loading German voices…')).toBeInTheDocument();
    act(() => useCatalogStore.setState({ overdue: true }));
    expect(
      screen.getByText(
        "The German voices couldn't be loaded. Restart the server, or install freekoko again."
      )
    ).toBeInTheDocument();
    act(() => useCatalogStore.setState({ catalog: fullCatalog }));
    expect(screen.queryByText(/German voices couldn't/)).toBeNull();
  });

  it('model still loading: its voices cannot be picked or previewed', async () => {
    useCatalogStore.setState({
      catalog: { ...fullCatalog, models: [kokoro, { ...kartoffel, loaded: false }] },
    });
    open();
    type('m10');
    const row = screen.getByRole('option');
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('Still loading');
    expect(button(/^Preview/)).toHaveAttribute('title', 'Still loading');
    await press({ key: 'Enter', altKey: true });
    await press({ key: 'Enter' });
    fireEvent.click(row);
    expect(preview).not.toHaveBeenCalled();
    expect(setSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    act(() => useCatalogStore.setState({ overdue: true }));
    expect(row).toHaveTextContent('Unavailable');
    expect(button(/^Preview/)).toHaveAttribute('title', 'Unavailable');
  });

  it('saved voice gone: names it and the voice used instead', () => {
    useVoiceStore.setState({ defaultVoice: 'kokoro:af_gone' });
    render(<Picker />);
    expect(trigger()).toHaveTextContent('Heartaf_gone not found');
    expect(trigger()).toHaveAttribute(
      'title',
      'The voice “af_gone” is no longer available. Using Heart instead.'
    );
  });
});

describe('blends', () => {
  const WARM = { name: 'Warm', expression: 'af_heart*0.6+am_adam*0.4' };
  const REF = `kokoro:${WARM.expression}`;
  const useBlends = (...blends: (typeof WARM)[]) => {
    settings.voiceBlends = blends;
    useCatalogStore.setState({ catalog: withBlends(fullCatalog, blends) });
  };
  const sheet = () => screen.getByRole('dialog', { name: /(New|Edit) Blend/ }) as HTMLDialogElement;

  it('lists them by name and mix, never by id', () => {
    useBlends(WARM);
    open();
    expect(titles()[0]).toBe('Blends (1)');
    const row = screen.getByRole('option', { name: /Warm.*Adam/ });
    expect(row).toHaveTextContent('Heart 60 % · Adam 40 %');
    expect(document.body).not.toHaveTextContent('af_heart*');
  });

  it('can be picked, previewed and made a favourite like any voice', async () => {
    useBlends(WARM);
    open();
    type('adam 40');
    await press({ key: 'Enter', altKey: true });
    expect(preview).toHaveBeenCalledWith({ voiceRef: REF, params: {} });
    await press({ key: 'd', metaKey: true });
    expect(useVoiceStore.getState().favourites).toEqual([REF]);
    await press({ key: 'Enter' });
    expect(setSettings).toHaveBeenCalledWith({ defaultVoice: REF });
    expect(trigger()).toHaveTextContent('WarmAmerican');
  });

  it('with a missing voice cannot be used, but edited', () => {
    useBlends({ name: 'Old', expression: 'af_heart*0.5+af_gone*0.5' });
    open();
    const row = screen.getByRole('option', { name: /Old/ });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('Unavailable');
    fireEvent.click(row);
    expect(setSettings).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByTitle('Edit Blend'));
    expect(sheet().open).toBe(true);
  });

  it('a deleted one that was the default is named by its mix', () => {
    useVoiceStore.setState({ defaultVoice: REF });
    render(<Picker />);
    expect(trigger()).toHaveTextContent('HeartHeart 60 % · Adam 40 % not found');
  });

  it('offers a new one only where Kokoro voices are in scope', () => {
    useVoiceStore.setState({ defaultVoice: 'kartoffel-nano:m10', scope: 'de' });
    open();
    expect(screen.queryByRole('button', { name: /New Blend/ })).toBeNull();
    type('x');
    expect(button(/New Blend/)).toBeInTheDocument();
    type('');
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(button(/New Blend/)).toBeInTheDocument();
  });

  it('opens the editor outside the closed popover, and chooses what it saves', async () => {
    open();
    fireEvent.click(button(/New Blend/));
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(sheet().open).toBe(true);
    expect(sheet().closest('[popover]')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mine' } });
    await act(async () => button(/^Save$/).click());
    expect(setSettings).toHaveBeenLastCalledWith({
      defaultVoice: expect.stringMatching(/^kokoro:af_heart\*0\.5\+/),
    });
    expect(trigger()).toHaveTextContent('Mine');
    expect(trigger()).toHaveFocus();
  });

  it('edits the active one from the keyboard-reachable button, and closes with the view', () => {
    useBlends(WARM);
    open();
    expect(screen.queryByRole('button', { name: /Edit Blend/ })).toBeNull();
    type('warm');
    type('adam 40');
    fireEvent.click(button(/Edit Blend/));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Warm');
    const dialog = sheet();
    act(() => useAppStore.setState({ currentTab: 'logs' }));
    expect(dialog.open).toBe(false);
  });

  it('keeps an unsaved one through a change of view, for every picker', () => {
    open();
    fireEvent.click(button(/New Blend/));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mine' } });
    act(() => useAppStore.setState({ currentTab: 'audiobook' }));
    cleanup();
    open();
    fireEvent.click(button(/^Resume New Blend/));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Mine');
  });
});
