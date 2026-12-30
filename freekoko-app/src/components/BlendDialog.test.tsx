import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import type { VoiceBlend } from '@shared/types';
import { withBlends } from '../lib/voiceCatalog';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { stopPreview, usePreviewStore } from '../store/usePreviewStore';
import { useVoiceStore } from '../store/useVoiceStore';
import { stubDialog } from '../test/dialog';
import { BlendDialog, blendDrafts } from './BlendDialog';

const WARM = { name: 'Warm', expression: 'af_heart*0.6+am_adam*0.4' };
const REF = `kokoro:${WARM.expression}`;
const COOL = { name: 'Cool', expression: 'af_sky*0.5+bf_emma*0.5' };

let saved: { voiceBlends: VoiceBlend[]; defaultVoice: string };
const set = vi.fn();
const preview = vi.fn();
const onSaved = vi.fn();
const confirm = vi.fn();

beforeEach(() => {
  stubDialog();
  localStorage.clear();
  blendDrafts.clear();
  confirm.mockReset().mockResolvedValue(true);
  saved = { voiceBlends: [COOL, WARM], defaultVoice: 'kokoro:af_heart' };
  set.mockReset().mockImplementation(async (patch) => ({ ...saved, ...patch }));
  preview.mockReset().mockResolvedValue({ ok: true, bytes: new Uint8Array(4) });
  onSaved.mockReset();
  vi.stubGlobal(
    'Audio',
    class {
      play = async () => undefined;
      pause = () => undefined;
    }
  );
  useAppStore.setState({
    currentTab: 'generate',
    status: { state: 'running', port: 5002 },
    audiobook: null,
  });
  usePlayerStore.setState(usePlayerStore.getInitialState());
  usePreviewStore.setState({ playing: null, error: null });
  useVoiceStore.setState(useVoiceStore.getInitialState());
  useCatalogStore.setState({ catalog: withBlends(fullCatalog, saved.voiceBlends), live: true });
  window.electronAPI = {
    settings: { getAll: async () => saved, set },
    tts: { preview },
    dialog: { confirm },
  } as unknown as Window['electronAPI'];
});

afterEach(() => {
  cleanup();
  stopPreview();
  vi.unstubAllGlobals();
});

const show = (blend?: VoiceBlend) => render(<BlendDialog blend={blend} onSaved={onSaved} />);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const nameField = () => screen.getByRole('textbox', { name: 'Name' });
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });
const weights = () => screen.getAllByRole('slider').map((s) => Number((s as HTMLInputElement).value));
const chosen = () => screen.getAllByRole('combobox').map((s) => (s as HTMLSelectElement).value);
const choose = (i: number, value: string) =>
  fireEvent.change(screen.getAllByRole('combobox')[i]!, { target: { value } });
const save = () => act(async () => fireEvent.submit(document.querySelector('form')!));
const isOpen = () => document.querySelector('dialog')!.open;

it('opens on the name with two voices at 50 %, and offers only plain Kokoro voices', () => {
  show();
  expect(nameField()).toHaveFocus();
  expect(weights()).toEqual([50, 50]);
  expect(chosen()[0]).toBe('af_heart');
  const options = [...screen.getAllByRole('combobox')[0]!.querySelectorAll('option')];
  expect(options).toHaveLength(18);
  expect(options.find((o) => o.value === chosen()[1])).toBeDisabled();
});

it('keeps the weights at 100 % while one moves', () => {
  show(WARM);
  expect(weights()).toEqual([60, 40]);
  const slider = screen.getByRole('slider', { name: 'Weight of Adam' });
  fireEvent.change(slider, { target: { value: '75' } });
  expect(weights()).toEqual([25, 75]);
  expect(slider).toHaveAttribute('aria-valuetext', '75 %');
});

it('has two to four voices', () => {
  show(WARM);
  expect(button('Remove Heart')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button('Remove Heart'));
  expect(chosen()).toHaveLength(2);
  fireEvent.click(button('Add Voice'));
  fireEvent.click(button('Add Voice'));
  expect(new Set(chosen()).size).toBe(4);
  expect(weights().reduce((a, b) => a + b)).toBe(100);
  expect(button('Add Voice')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button('Add Voice'));
  expect(chosen()).toHaveLength(4);
  fireEvent.click(button('Remove Adam'));
  expect(chosen()).not.toContain('am_adam');
  expect(weights().reduce((a, b) => a + b)).toBe(100);
  expect(button('Add Voice')).toHaveFocus();
});

it('previews the mix as it is now, saved or not', async () => {
  show();
  choose(1, 'am_adam');
  await act(async () => button('Preview').click());
  expect(preview).toHaveBeenCalledWith({
    voiceRef: 'kokoro:af_heart*0.5+am_adam*0.5',
    params: {},
  });
  expect(button('Stop')).toBeInTheDocument();
  await act(async () => button('Cancel').click());
  expect(usePreviewStore.getState().playing).toBeNull();
});

it('cannot preview while the server is stopped', () => {
  useAppStore.setState({ status: { state: 'idle', port: 5002 } });
  show();
  expect(button('Preview')).toHaveAttribute('title', 'Start the server to preview voices.');
  fireEvent.click(button('Preview'));
  expect(preview).not.toHaveBeenCalled();
});

it('saves a new blend after the others and reports its ref', async () => {
  show();
  choose(1, 'bf_emma');
  type('  Mine ');
  await save();
  const mine = { name: 'Mine', expression: 'af_heart*0.5+bf_emma*0.5' };
  expect(set.mock.calls).toEqual([[{ voiceBlends: [COOL, WARM, mine] }]]);
  expect(onSaved).toHaveBeenCalledWith(`kokoro:${mine.expression}`, undefined);
  expect(useCatalogStore.getState().catalog.voices.at(-1)).toMatchObject({ name: 'Mine' });
  expect(isOpen()).toBe(false);
});

it.each([
  ['no name', '  ', 'bf_emma', 'Enter a name for the blend.'],
  ['a taken name', 'warm', 'bf_emma', 'There is already a blend named “Warm”.'],
])('refuses %s', async (_what, name, second, text) => {
  show();
  choose(1, second);
  type(name);
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent(text);
  expect(set).not.toHaveBeenCalled();
  expect(isOpen()).toBe(true);
});

it('refuses a mix that exists, and one with a voice that is gone', async () => {
  saved.voiceBlends = [{ name: 'Same', expression: 'af_heart*0.5+bf_emma*0.5' }];
  show();
  choose(1, 'bf_emma');
  type('Other');
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent('“Same” is already this mix.');
  cleanup();
  show({ name: 'Old', expression: 'af_heart*0.5+af_gone*0.5' });
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent('“af_gone” is no longer available');
  expect(set).not.toHaveBeenCalled();
});

it.each([
  ['a refusal', async () => ({ error: 'invalid_settings' }), "This value isn't allowed."],
  ['a crash', () => Promise.reject(new Error('x')), 'Something went wrong.'],
])('shows %s from the main process and stays open', async (_what, answer, text) => {
  set.mockImplementation(answer);
  show(WARM);
  type('Warmer');
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent(`Couldn't save the blend. ${text}`);
  expect(onSaved).not.toHaveBeenCalled();
  expect(isOpen()).toBe(true);
});

it('moves default voice, favourites and recents to the edited mix', async () => {
  saved.defaultVoice = REF;
  useVoiceStore.setState({
    defaultVoice: REF,
    favourites: ['kokoro:af_sky', REF],
    recents: [REF],
  });
  show(WARM);
  fireEvent.change(screen.getAllByRole('slider')[0]!, { target: { value: '70' } });
  await save();
  const ref = 'kokoro:af_heart*0.7+am_adam*0.3';
  expect(set.mock.calls).toEqual([
    [
      {
        voiceBlends: [COOL, { name: 'Warm', expression: 'af_heart*0.7+am_adam*0.3' }],
        defaultVoice: ref,
      },
    ],
  ]);
  expect(useVoiceStore.getState()).toMatchObject({
    defaultVoice: ref,
    favourites: ['kokoro:af_sky', ref],
    recents: [ref],
  });
  expect(onSaved).toHaveBeenCalledWith(ref, REF);
});

it('asks before it deletes', async () => {
  confirm.mockResolvedValue(false);
  show(WARM);
  await act(async () => button('Delete').click());
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      message: 'Delete the blend “Warm”?',
      detail: "This can't be undone.",
      destructive: true,
    })
  );
  expect(set).not.toHaveBeenCalled();
  expect(isOpen()).toBe(true);

  confirm.mockResolvedValue(true);
  await act(async () => button('Delete').click());
  expect(set.mock.calls).toEqual([[{ voiceBlends: [COOL] }]]);
  expect(onSaved).not.toHaveBeenCalled();
  expect(isOpen()).toBe(false);
});

it('puts the standard voice in place of a deleted default blend', async () => {
  saved.defaultVoice = REF;
  useVoiceStore.setState({ defaultVoice: REF });
  show(WARM);
  await act(async () => button('Delete').click());
  expect(confirm.mock.calls[0]![0].detail).toBe(
    "This can't be undone. Heart becomes the default voice."
  );
  expect(set.mock.calls).toEqual([[{ voiceBlends: [COOL], defaultVoice: 'kokoro:af_heart' }]]);
});

it('Escape and Cancel leave everything as it was', () => {
  show(WARM);
  fireEvent.keyDown(nameField(), { key: 'Escape' });
  expect(isOpen()).toBe(false);
  cleanup();
  show();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  fireEvent.click(button('Cancel'));
  expect(isOpen()).toBe(false);
  expect(set).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it.each([
  ['Escape', () => fireEvent.keyDown(nameField(), { key: 'Escape' })],
  ['Cancel', () => fireEvent.click(button('Cancel'))],
])('%s asks before it discards changes', async (_how, leave) => {
  confirm.mockResolvedValue(false);
  show(WARM);
  type('Warmer');
  await act(async () => void leave());
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Discard changes?' }));
  expect(isOpen()).toBe(true);
  expect(nameField()).toHaveValue('Warmer');

  confirm.mockResolvedValue(true);
  await act(async () => void leave());
  expect(isOpen()).toBe(false);
  cleanup();
  show(WARM);
  expect(nameField()).toHaveValue('Warm');
});

it('resumes unsaved changes after a change of view, and forgets them once saved', async () => {
  show(WARM);
  type('Warmer');
  fireEvent.change(screen.getAllByRole('slider')[0]!, { target: { value: '70' } });
  act(() => useAppStore.setState({ currentTab: 'history' }));
  expect(isOpen()).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  cleanup();

  show(COOL);
  expect(nameField()).toHaveValue('Cool');
  cleanup();
  show(WARM);
  expect(nameField()).toHaveValue('Warmer');
  expect(weights()).toEqual([70, 30]);
  await save();
  expect(set).toHaveBeenCalledTimes(1);
  expect(blendDrafts.size).toBe(0);
});
