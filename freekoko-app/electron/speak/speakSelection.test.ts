import type { NativeImage } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { readSelection } from './speakSelection';

/** `other`: formats that Electron lists but can't read, such as files. */
type Data = { text?: string; html?: string; rtf?: string; image?: NativeImage; other?: string[] };
const NO_IMAGE = { isEmpty: () => true } as NativeImage;
const IMAGE = { isEmpty: () => false } as NativeImage;

function fakeClipboard(initial: Data) {
  const fake = {
    data: initial,
    availableFormats: () => [
      ...(fake.data.text ? ['text/plain'] : []),
      ...(fake.data.html ? ['text/html'] : []),
      ...(fake.data.rtf ? ['text/rtf'] : []),
      ...(fake.data.image ? ['image/png'] : []),
      ...(fake.data.other ?? []),
    ],
    readText: () => fake.data.text ?? '',
    readHTML: () => fake.data.html ?? '',
    readRTF: () => fake.data.rtf ?? '',
    readImage: () => fake.data.image ?? NO_IMAGE,
    write: vi.fn((data: Data) => void (fake.data = data)),
    clear: vi.fn(() => void (fake.data = {})),
  };
  return fake;
}

const FULL: Data = { text: 'mine', html: '<b>mine</b>', rtf: '{\\rtf1 mine}', image: IMAGE };
const isTrusted = () => true;

describe('readSelection', () => {
  it('returns what ⌘C copied, even if it arrives late, and restores every format', async () => {
    const clipboard = fakeClipboard(FULL);
    const sleep = vi.fn(async () => {
      if (sleep.mock.calls.length === 4) clipboard.data = { text: 'selected' };
    });
    const pressCopy = vi.fn(async () => expect(clipboard.data).toEqual({}));
    expect(await readSelection({ clipboard, isTrusted, pressCopy, sleep })).toEqual({
      text: 'selected',
    });
    expect(sleep.mock.calls[0]).toEqual([150]);
    expect(clipboard.data).toEqual(FULL);
  });

  it('gives up after 600 ms without a selection, and leaves an empty clipboard empty', async () => {
    const clipboard = fakeClipboard({});
    const sleep = vi.fn(async (_ms: number) => {});
    expect(
      await readSelection({
        clipboard,
        isTrusted,
        pressCopy: async () => {},
        countTypes: async () => 0,
        sleep,
      })
    ).toMatchObject({ failure: { code: 'selection_empty' } });
    expect(sleep.mock.calls.slice(1).reduce((sum, [ms]) => sum + ms, 0)).toBe(600);
    expect(clipboard.write).not.toHaveBeenCalled();
    expect(clipboard.data).toEqual({});
  });

  it('proceeds when text has private formats beside it, and restores the text', async () => {
    const clipboard = fakeClipboard({ text: 'mine', other: ['org.chromium.web-custom-data'] });
    const pressCopy = async () => void (clipboard.data = { text: 'selected' });
    expect(
      await readSelection({ clipboard, isTrusted, pressCopy, sleep: async () => {} })
    ).toEqual({ text: 'selected' });
    expect(clipboard.data).toEqual({ text: 'mine' });
  });

  it.each<[string, Data, number]>([
    ['a file', { other: ['text/uri-list'] }, 2],
    ['a file with its name as text', { text: 'a.txt', other: ['text/uri-list'] }, 3],
    ['an image that cannot be read', { other: ['image/svg+xml'] }, 1],
    ['a private format, which Electron does not list', {}, 1],
  ])('refuses and leaves the clipboard alone when it holds %s', async (_name, data, types) => {
    const clipboard = fakeClipboard(data);
    const pressCopy = vi.fn(async () => {});
    const deps = { clipboard, isTrusted, pressCopy, countTypes: async () => types };
    expect(await readSelection({ ...deps, sleep: async () => {} })).toMatchObject({
      failure: { code: 'clipboard_busy' },
    });
    expect(clipboard.clear).not.toHaveBeenCalled();
    expect(clipboard.write).not.toHaveBeenCalled();
    expect(pressCopy).not.toHaveBeenCalled();
  });

  it('restores the clipboard when ⌘C cannot be sent', async () => {
    const clipboard = fakeClipboard(FULL);
    const pressCopy = () => Promise.reject(new Error('osascript'));
    expect(
      await readSelection({ clipboard, isTrusted, pressCopy, sleep: async () => {} })
    ).toMatchObject({ failure: { code: 'selection_failed' } });
    expect(clipboard.data).toEqual(FULL);
  });

  it('ignores a second call while the first has the clipboard emptied', async () => {
    const clipboard = fakeClipboard(FULL);
    const deps = {
      clipboard,
      isTrusted,
      pressCopy: async () => void (clipboard.data = { text: 'selected' }),
      sleep: async () => {},
    };
    const first = readSelection(deps);
    expect(await readSelection(deps)).toBeNull();
    expect(await first).toEqual({ text: 'selected' });
    expect(clipboard.data).toEqual(FULL);
  });

  it('without the permission: asks for it and leaves the clipboard alone', async () => {
    const clipboard = fakeClipboard(FULL);
    const untrusted = vi.fn(() => false);
    expect(await readSelection({ clipboard, isTrusted: untrusted })).toMatchObject({
      failure: { code: 'accessibility_required' },
    });
    expect(untrusted.mock.calls).toEqual([[false], [true]]);
    expect(clipboard.clear).not.toHaveBeenCalled();
  });
});
