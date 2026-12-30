import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { Reader } from './Reader';
import { usePlayerStore, type ClipInfo } from '../store/usePlayerStore';
import { useTextSizeStore } from '../store/useTextSizeStore';
import type { HistoryItem, Segment } from '../lib/types';

const text = 'One. Two.\n\nThree. Four.';
const segments: Segment[] = [
  { start: 0, end: 4, t0: 0, t1: 1 },
  { start: 5, end: 9, t0: 1, t1: 2 },
  { start: 11, end: 17, t0: 2, t1: 3 },
  { start: 18, end: 23, t0: 3, t1: 4 },
];
const clip: ClipInfo = { text, voice: 'af_heart', model: 'kokoro', speed: 1 };
const item = { ...clip, id: 'a', segments } as HistoryItem;

const player = () => usePlayerStore.getState();
const seek = vi.fn((t: number) => player().tick(t));
const scroll = vi.fn();
let reducedMotion = false;

beforeEach(() => {
  seek.mockClear();
  scroll.mockClear();
  reducedMotion = false;
  Element.prototype.scrollIntoView = function (this: Element, options) {
    scroll(this.textContent, options);
  };
  vi.spyOn(window, 'matchMedia').mockImplementation(
    () => ({ matches: !reducedMotion }) as MediaQueryList
  );
  usePlayerStore.setState({
    ...usePlayerStore.getInitialState(),
    controls: { toggle: vi.fn(), seek },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const reader = () => screen.getByRole('region', { name: 'Spoken text' });
const marked = () => [...reader().querySelectorAll('[data-active]')].map((el) => el.textContent);
const tick = (t: number) => act(() => player().tick(t));
const chunk = (chunkIndex: number, own?: Segment[]) =>
  act(() =>
    player().chunk({ requestId: 'r1', chunkIndex, totalChunks: 2, sampleRate: 24000, segments: own })
  );

function showItem(recording = item) {
  player().play(recording);
  return render(<Reader clip={recording} active />);
}

describe('text', () => {
  it('has one span per sentence and keeps everything between them', () => {
    showItem();
    expect(reader().textContent).toBe(text);
    expect([...reader().querySelectorAll('[data-i]')].map((el) => el.textContent)).toEqual([
      'One.',
      'Two.',
      'Three.',
      'Four.',
    ]);
  });

  it('gains spans as chunks arrive and keeps the mark', () => {
    player().start('r1', clip);
    render(<Reader clip={clip} active />);
    expect(reader().textContent).toBe(text);
    expect(reader().querySelector('[data-i]')).toBeNull();
    expect(screen.getByText('You can jump to a sentence when all audio is ready.')).toBeVisible();

    chunk(0, segments.slice(0, 2));
    tick(1.5);
    expect(marked()).toEqual(['Two.']);
    chunk(1, segments.slice(2));
    expect(marked()).toEqual(['Two.']);
    expect(reader().querySelectorAll('[data-i]')).toHaveLength(4);
    act(() => player().finish('r1', item));
    expect(marked()).toEqual(['Two.']);
    expect(reader().textContent).toBe(text);
    expect(screen.queryByText(/when all audio is ready/)).toBeNull();
    expect(reader()).toHaveAccessibleDescription(
      'Click a sentence to jump to it, or press ↑ or ↓.'
    );
    expect(reader()).toHaveAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  });

  it('says when a recording has no timings', () => {
    showItem({ ...item, segments: undefined });
    expect(reader().textContent).toBe(text);
    expect(screen.getByText('Read-along isn’t available for this recording.')).toBeVisible();
  });
});

it('marks the text, not its own name, with the language of the voice', () => {
  showItem({ ...item, model: 'kartoffel-nano', voice: 'm10' });
  expect(reader()).not.toHaveAttribute('lang');
  expect(reader().querySelector('[data-i]')!.closest('[lang]')).toHaveAttribute('lang', 'de');
});

it('keeps the current sentence in view when the text size changes', () => {
  showItem();
  tick(2.5);
  scroll.mockClear();
  act(() => useTextSizeStore.getState().step(1));
  expect(scroll).toHaveBeenCalledWith('Three.', { block: 'nearest', behavior: 'instant' });
  act(() => useTextSizeStore.getState().reset());
});

describe('current sentence', () => {
  it('follows the store without touching any other node', async () => {
    showItem();
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(reader(), {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    tick(0.5);
    expect(marked()).toEqual(['One.']);
    tick(2.5);
    expect(marked()).toEqual(['Three.']);
    await act(async () => undefined);
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes.map((c) => c.attributeName)).toEqual([
      ...['data-active', 'aria-current'],
      ...['data-active', 'data-active', 'aria-current', 'aria-current'],
    ]);
    expect(screen.getByText('Three.')).toHaveAttribute('aria-current', 'true');
  });

  it('is cleared when a clip starts over', () => {
    showItem();
    tick(1.5);
    act(() => player().play(item));
    expect(marked()).toEqual([]);
  });

  it('announces nothing', () => {
    showItem();
    tick(1.5);
    expect(document.querySelector('[aria-live], [aria-selected], [role="status"]')).toBeNull();
    expect(document.querySelectorAll('[tabindex]')).toHaveLength(1);
  });
});

describe('following', () => {
  it.each([
    [false, 'smooth'],
    [true, 'instant'],
  ])('scrolls to the sentence (reduced motion: %s)', (reduced, behavior) => {
    reducedMotion = reduced;
    showItem();
    tick(1.5);
    expect(scroll.mock.calls).toEqual([['Two.', { block: 'nearest', behavior }]]);
  });

  const back = () => screen.queryByRole('button', { name: 'Back to Current Sentence' });
  /** Scrolls by hand so that the current sentence ends up at `top` of 100 px. */
  function scrollTo(top: number, byHand: () => void = () => fireEvent.wheel(reader())) {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('.reader') ? new DOMRect(0, 0, 100, 100) : new DOMRect(0, top, 100, 20);
    });
    byHand();
    fireEvent.scroll(reader());
  }

  it.each<[string, () => void]>([
    ['wheel', () => fireEvent.wheel(reader())],
    ['touch', () => fireEvent.touchMove(reader())],
    ['Page Down', () => fireEvent.keyDown(reader(), { key: 'PageDown' })],
    ['scroll bar', () => fireEvent.pointerDown(reader())],
  ])('ends when a %s scroll takes the sentence out of view, until the button', (_name, byHand) => {
    showItem();
    tick(1.5);
    scroll.mockClear();
    scrollTo(-20, byHand);
    tick(2.5);
    expect(marked()).toEqual(['Three.']);
    expect(scroll).not.toHaveBeenCalled();

    fireEvent.click(back()!);
    expect(scroll.mock.calls).toEqual([['Three.', { block: 'nearest', behavior: 'instant' }]]);
    expect(back()).toBeNull();
    expect(reader()).toHaveFocus();
    tick(3.5);
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it('goes on while the sentence is in view, or is again', () => {
    showItem();
    tick(1.5);
    scrollTo(50);
    expect(back()).toBeNull();
    scrollTo(100);
    expect(back()).toBeVisible();
    scrollTo(50);
    expect(back()).toBeNull();
    scroll.mockClear();
    tick(2.5);
    expect(scroll).toHaveBeenCalledTimes(1);
    // The reader's own scrolling, which passes over the text too.
    scrollTo(-20, () => undefined);
    expect(back()).toBeNull();
  });

  it('catches up when the view shows again, unless the user had scrolled away', () => {
    const { rerender } = showItem();
    rerender(<Reader clip={item} active={false} />);
    tick(2.5);
    scroll.mockClear();
    rerender(<Reader clip={item} active />);
    expect(scroll.mock.calls).toEqual([['Three.', { block: 'nearest', behavior: 'instant' }]]);
    scrollTo(-20);
    rerender(<Reader clip={item} active={false} />);
    rerender(<Reader clip={item} active />);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(back()).toBeVisible();
  });
});

describe('seeking', () => {
  it('goes to a clicked sentence', () => {
    showItem();
    fireEvent.click(screen.getByText('Three.'));
    expect(seek.mock.calls).toEqual([[2]]);
    fireEvent.click(reader());
    expect(seek).toHaveBeenCalledTimes(1);
  });

  it('is off until the recording exists', () => {
    player().start('r1', clip);
    render(<Reader clip={clip} active />);
    chunk(0, segments);
    expect(reader()).not.toHaveAttribute('data-seekable');
    fireEvent.click(screen.getByText('Three.'));
    fireEvent.keyDown(reader(), { key: 'ArrowDown' });
    expect(seek).not.toHaveBeenCalled();
    act(() => player().finish('r1', item));
    expect(reader()).toHaveAttribute('data-seekable');
    fireEvent.click(screen.getByText('Three.'));
    expect(seek).toHaveBeenCalledWith(2);
  });

  it('leaves a click alone that ends a text selection', () => {
    showItem();
    window.getSelection()!.selectAllChildren(screen.getByText('Three.'));
    fireEvent.click(screen.getByText('Three.'));
    expect(seek).not.toHaveBeenCalled();
    window.getSelection()!.removeAllRanges();
  });

  it('moves by sentence with the arrow keys, stopping at both ends', () => {
    showItem();
    const press = (key: string) => fireEvent.keyDown(reader(), { key });
    press('ArrowUp');
    expect(seek).not.toHaveBeenCalled();
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) press(key);
    expect(seek.mock.calls).toEqual([[0], [1], [0]]);
    tick(3.5);
    press('ArrowDown');
    expect(seek).toHaveBeenCalledTimes(3);
  });

  it('leaves Space to the player', () => {
    showItem();
    expect(fireEvent.keyDown(reader(), { key: ' ' })).toBe(true);
  });
});
