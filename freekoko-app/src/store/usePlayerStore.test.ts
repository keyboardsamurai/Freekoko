import { beforeEach, describe, expect, it } from 'vitest';
import type { Segment } from '@shared/types';
import type { HistoryItem } from '../lib/types';
import { selectCanSeek, usePlayerStore } from './usePlayerStore';

const clip = { text: 'hi', voice: 'af_heart', speed: 1 };
const item = (id: string) => ({ ...clip, id, sampleCount: 24000 }) as HistoryItem;
const player = () => usePlayerStore.getState();

beforeEach(() => usePlayerStore.setState(usePlayerStore.getInitialState()));

describe('usePlayerStore', () => {
  it('follows a generation from start to handoff', () => {
    player().start('r1', clip);
    expect(player()).toMatchObject({ clip, requestId: 'r1', generating: true, item: null });
    player().chunk({ requestId: 'r1', chunkIndex: 2, totalChunks: 12, sampleRate: 48000 });
    player().chunk({ requestId: 'other', chunkIndex: 9, totalChunks: 10, sampleRate: 1 });
    expect(player()).toMatchObject({ receivedChunks: 3, totalChunks: 12, sampleRate: 48000 });

    // Generated, but the tail is still playing from the live stream.
    player().finish('other', item('x'));
    expect(player().generating).toBe(true);
    player().finish('r1', item('a'));
    expect(player()).toMatchObject({ generating: false, requestId: 'r1', item: { id: 'a' } });

    player().handoff(item('a'));
    expect(player()).toMatchObject({ requestId: null, item: { id: 'a' }, playCount: 0 });
  });

  it('ignores Play and Close while generating', () => {
    player().start('r1', clip);
    player().play(item('a'));
    player().close();
    expect(player()).toMatchObject({ requestId: 'r1', generating: true, item: null });
  });

  it('plays a history item, also over a stream that is only playing out', () => {
    player().start('r1', clip);
    player().finish('r1', item('a'));
    player().play(item('b'));
    expect(player()).toMatchObject({ requestId: null, item: { id: 'b' }, playCount: 1 });
    player().play(item('b'));
    expect(player().playCount).toBe(2);
  });

  it('unloads on close and on a failed generation', () => {
    player().play(item('a'));
    player().close();
    expect(player().clip).toBeNull();
    player().start('r1', clip);
    player().fail('r0');
    expect(player().clip).not.toBeNull();
    player().fail('r1');
    expect(player()).toMatchObject({ clip: null, requestId: null, generating: false });
  });
});

/** One-second sentences with a gap after each: 0–1, 1.5–2.5, 3–4, … */
const sentences = (from: number, to: number): Segment[] =>
  Array.from({ length: to - from }, (_, k) => {
    const i = from + k;
    return { start: i * 10, end: i * 10 + 9, t0: i * 1.5, t1: i * 1.5 + 1 };
  });
const chunk = (chunkIndex: number, segments?: Segment[]) =>
  player().chunk({ requestId: 'r1', chunkIndex, totalChunks: 4, sampleRate: 24000, segments });

describe('sentences', () => {
  it('notifies once per sentence, and keeps the last one through a gap', () => {
    player().play({ ...item('a'), segments: sentences(0, 4) });
    const seen: number[] = [];
    const off = usePlayerStore.subscribe((s) => seen.push(s.segmentIndex));
    for (let t = 0; t < 6; t += 0.01) player().tick(t);
    expect(seen).toEqual([0, 1, 2, 3]);
    player().tick(2.7); // between the second and the third
    expect(player().segmentIndex).toBe(1);
    off();
  });

  it('has none before the first sentence or without timings', () => {
    player().play(item('a'));
    player().tick(3);
    expect(player().segmentIndex).toBe(-1);
    player().play({ ...item('b'), segments: sentences(1, 3) });
    player().tick(0.5);
    expect(player().segmentIndex).toBe(-1);
    player().tick(99);
    expect(player().segmentIndex).toBe(1);
  });

  it('grow with the stream and survive finish and handoff', () => {
    player().start('r1', clip);
    chunk(0, sentences(0, 1));
    const before = player().segments;
    chunk(1, []); // a pause
    chunk(2);
    expect(player().segments).toBe(before);
    player().tick(1.6);
    expect(player().segmentIndex).toBe(0);
    chunk(3, sentences(1, 3));
    player().tick(1.7);
    expect(player().segmentIndex).toBe(1);

    expect(selectCanSeek(player())).toBe(false);
    player().finish('r1', { ...item('a'), segments: sentences(0, 3) });
    expect(selectCanSeek(player())).toBe(true);
    const saved = player().segments;
    player().handoff({ ...item('a'), segments: sentences(0, 3) });
    expect(player().segments).toBe(saved);
    expect(player().segmentIndex).toBe(1);
  });

  it('drops the index when the recording has fewer sentences', () => {
    player().start('r1', clip);
    chunk(0, sentences(0, 3));
    player().tick(4);
    player().finish('r1', item('a'));
    expect(player()).toMatchObject({ segments: [], segmentIndex: -1 });
  });
});

describe('queue', () => {
  const items = ['a', 'b', 'c'].map(item);
  const position = () => [player().queueIndex, player().item?.id];

  it('advances as each item ends and is over after the last', () => {
    player().playQueue(items);
    expect(position()).toEqual([0, 'a']);
    player().ended();
    expect(position()).toEqual([1, 'b']);
    player().ended();
    expect(position()).toEqual([2, 'c']);
    expect(player().playCount).toBe(3);
    player().ended();
    expect(position()).toEqual([-1, 'c']);
    expect(player().queue).toEqual([]);
    player().ended();
    expect(player().playCount).toBe(3);
  });

  it.each<[string, () => void]>([
    ['another clip', () => player().play(item('x'))],
    ['a generation', () => player().start('r1', clip)],
    ['close', () => player().close()],
  ])('is dropped by %s', (_name, act) => {
    player().playQueue(items);
    act();
    expect(player()).toMatchObject({ queue: [], queueIndex: -1 });
    const { item: loaded } = player();
    player().ended();
    expect(player().item).toBe(loaded);
  });

  it('does not start while generating or without items', () => {
    player().playQueue([]);
    expect(player().clip).toBeNull();
    player().start('r1', clip);
    player().playQueue(items);
    expect(player()).toMatchObject({ requestId: 'r1', queue: [] });
  });
});

it.each<[string, boolean, () => void]>([
  ['closing', false, () => player().close()],
  ['a clip with another text', false, () => player().play({ ...item('b'), text: 'Other.' })],
  ['speech with another text', false, () => player().start('r1', { ...clip, text: 'Other.' })],
  ['the same text again', true, () => player().start('r1', player().clip!)],
])('the reader after %s: %s', (_name, open, act) => {
  player().play(item('a'));
  player().setReader(true);
  act();
  expect(player().reader).toBe(open);
});

it('a queue keeps the reader from one text to the next', () => {
  player().playQueue([item('a'), { ...item('b'), text: 'Other.' }]);
  player().setReader(true);
  player().ended();
  expect(player()).toMatchObject({ reader: true, clip: { text: 'Other.' } });
});

it('knows when a clip was heard to its end, until it is played or sought in', () => {
  const clip = { ...item('a'), sampleCount: 48000, sampleRate: 24000 };
  player().play(clip);
  expect(player()).toMatchObject({ finished: false, origin: 'history' });
  player().ended();
  // The last frame may come after the end.
  player().tick(1.98);
  expect(player().finished).toBe(true);
  player().tick(1);
  expect(player().finished).toBe(false);
  player().ended();
  player().play(clip, 'studio');
  expect(player()).toMatchObject({ finished: false, origin: 'studio' });
});
