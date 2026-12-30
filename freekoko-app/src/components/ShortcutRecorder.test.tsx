import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useAppStore } from '../store/useAppStore';
import { ShortcutRecorder } from './ShortcutRecorder';

const setRecording = vi.fn();
const onRecord = vi.fn();
const onError = vi.fn();
const validate = vi.fn();

const button = () => screen.getByRole('button', { name: /^Stop shortcut/ });
const recorder = (value = 'Control+Alt+S') => (
  <ShortcutRecorder label="Stop" value={value} {...{ validate, onError, onRecord }} />
);
/** Presses a key and tells whether the browser would still act on it. */
const press = (key: string, code: string, mods = {}) =>
  fireEvent.keyDown(button(), { key, code, ...mods });

describe('ShortcutRecorder', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setRecording.mockResolvedValue({ ok: true });
    onRecord.mockResolvedValue(true);
    validate.mockReturnValue(null);
    useAppStore.setState({ currentTab: 'settings' });
    window.electronAPI = { shortcuts: { setRecording } } as unknown as Window['electronAPI'];
  });
  afterEach(cleanup);

  it('shows glyphs, or that there is nothing yet', () => {
    const { rerender } = render(recorder());
    expect(button()).toHaveTextContent('⌃⌥S');
    expect(button()).toHaveAccessibleName('Stop shortcut: Control Option S');
    rerender(recorder(''));
    expect(button()).toHaveTextContent('Record Shortcut');
    expect(setRecording).not.toHaveBeenCalled();
  });

  it('records a combination, waiting while only modifiers are down', async () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(recorder());
    fireEvent.click(button());
    expect(setRecording.mock.calls).toEqual([[true]]);

    expect(press('Meta', 'MetaLeft', { metaKey: true })).toBe(false);
    expect(onRecord).not.toHaveBeenCalled();
    expect(press('q', 'KeyQ', { metaKey: true, repeat: true })).toBe(false);
    expect(onRecord).not.toHaveBeenCalled();

    expect(press('ß', 'KeyS', { metaKey: true, altKey: true })).toBe(false);
    window.removeEventListener('keydown', onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(onRecord.mock.calls).toEqual([['Alt+Command+S']]);
    expect(setRecording.mock.calls).toEqual([[true], [false]]);
    expect(await screen.findByText('Shortcut set to Option Command S.')).toBeInTheDocument();
  });

  it('goes on after a combination it refuses', () => {
    validate.mockReturnValueOnce('Reserved by macOS');
    render(recorder());
    fireEvent.click(button());
    press('q', 'KeyQ', { metaKey: true });
    expect(onError).toHaveBeenLastCalledWith('Reserved by macOS');
    expect(onRecord).not.toHaveBeenCalled();
    expect(setRecording.mock.calls).toEqual([[true]]);

    press('AudioVolumeUp', 'AudioVolumeUp');
    expect(onError).toHaveBeenLastCalledWith("This key can't be used. Try another.");

    press('p', 'KeyP', { ctrlKey: true });
    expect(onError).toHaveBeenLastCalledWith(undefined);
    expect(onRecord).toHaveBeenCalledWith('Control+P');
  });

  it.each(['Backspace', 'Delete'])('%s clears', async (key) => {
    render(recorder());
    fireEvent.click(button());
    press(key, key);
    expect(onRecord).toHaveBeenCalledWith('');
    expect(await screen.findByText('Shortcut cleared.')).toBeInTheDocument();
  });

  it.each([
    ['Esc', () => press('Escape', 'Escape')],
    ['a second click', () => fireEvent.click(button())],
    ['losing the focus', () => fireEvent.blur(button())],
    ['leaving the view', () => act(() => useAppStore.getState().setTab('logs'))],
  ])('%s cancels', (_, leave) => {
    render(recorder());
    fireEvent.click(button());
    leave();
    expect(button()).toHaveTextContent('⌃⌥S');
    expect(onRecord).not.toHaveBeenCalled();
    expect(setRecording.mock.calls).toEqual([[true], [false]]);
  });

  it('clears with its own button, which hands the focus on', async () => {
    const { rerender } = render(recorder());
    fireEvent.click(screen.getByRole('button', { name: 'Clear Stop shortcut' }));
    expect(onRecord).toHaveBeenCalledWith('');
    expect(button()).toHaveFocus();
    expect(await screen.findByText('Shortcut cleared.')).toBeInTheDocument();
    rerender(recorder(''));
    expect(screen.queryByRole('button', { name: 'Clear Stop shortcut' })).toBeNull();
  });

  it('says that VoiceOver uses ⌃⌥, and records it all the same', async () => {
    render(recorder(''));
    fireEvent.click(button());
    press('s', 'KeyS', { ctrlKey: true, altKey: true });
    expect(onRecord).toHaveBeenCalledWith('Control+Alt+S');
    expect(await screen.findByText(/^Shortcut set to Control Option S\. VoiceOver uses/)).toBeInTheDocument();
  });

  it('leaves a plain Tab to the browser', () => {
    render(recorder());
    fireEvent.click(button());
    expect(press('Tab', 'Tab')).toBe(true);
    expect(onError).toHaveBeenLastCalledWith(undefined);
  });

  it('switches the shortcuts back on when it is unmounted', () => {
    const { unmount } = render(recorder());
    fireEvent.click(button());
    unmount();
    expect(setRecording.mock.calls).toEqual([[true], [false]]);
  });

  it('announces nothing when saving fails', async () => {
    onRecord.mockResolvedValue(false);
    render(recorder());
    fireEvent.click(button());
    press('p', 'KeyP', { ctrlKey: true });
    await waitFor(() => expect(onRecord).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText(/Shortcut set/)).toBeNull();
  });
});
