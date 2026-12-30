import { beforeEach, expect, it, vi } from 'vitest';
import { useAudiobookStore } from './useAudiobookStore';

const load = async (state: unknown) => {
  localStorage.setItem('freekoko.audiobook', JSON.stringify({ state, version: 0 }));
  await useAudiobookStore.persist.rehydrate();
  return useAudiobookStore.getState();
};

beforeEach(() => {
  localStorage.clear();
  useAudiobookStore.setState(useAudiobookStore.getInitialState(), true);
});

it('saves the list and reads it back', async () => {
  vi.useFakeTimers();
  const state = {
    list: { files: ['/b.txt', '/a.txt'], outDir: '/out' },
    chapters: { '/b.txt': { title: 'B', chars: 5 }, '/a.txt': { title: '' } },
    output: 'm4b' as const,
    book: { title: 'T', author: 'A', cover: '/c.png' },
    edited: true,
    lastRun: 'unfinished' as const,
    ranWith: { sound: 'x', output: 'files' as const },
    voice: 'kokoro:af_heart',
    speed: 1.2,
    params: { 'kartoffel-nano': { emotion: 'sad', strength: 0.5 } },
  };
  useAudiobookStore.setState(state);
  vi.runAllTimers();
  vi.useRealTimers();
  const saved = localStorage.getItem('freekoko.audiobook')!;
  useAudiobookStore.setState(useAudiobookStore.getInitialState(), true);
  expect(await load(JSON.parse(saved).state)).toEqual({ ...state, undoable: null });
});

it('keeps only what is valid, field by field', async () => {
  expect(
    await load({
      list: { files: ['/a.txt', 7, 'relative.txt', '/a.txt', '/b.txt'], outDir: 5 },
      chapters: {
        '/a.txt': { title: 'x'.repeat(201) },
        '/b.txt': { title: 'B', chars: 'many' },
        '/gone.txt': { title: 'Gone' },
      },
      output: 'mp3',
      book: { title: null, author: 'A', cover: 'c.png' },
      edited: 'yes',
      lastRun: 'maybe',
      ranWith: { sound: 'x', output: 'mp3' },
      voice: 7,
      speed: 9,
      params: { a: 3, b: { ok: 1, bad: [] } },
    })
  ).toEqual({
    list: { files: ['/a.txt', '/b.txt'], outDir: '' },
    chapters: { '/b.txt': { title: 'B' } },
    output: 'files',
    book: { title: '', author: 'A', cover: '' },
    edited: false,
    lastRun: 'none',
    ranWith: null,
    voice: null,
    speed: null,
    params: { b: { ok: 1 } },
    undoable: null,
  });
  for (const broken of [null, 'x', [], { list: [], chapters: 3, book: [] }]) {
    expect(await load(broken)).toEqual(useAudiobookStore.getInitialState());
  }
});
