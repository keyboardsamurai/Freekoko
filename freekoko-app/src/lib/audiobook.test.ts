import { expect, it } from 'vitest';
import { jobProgress, jobProgressText } from './audiobook';
import type { AudiobookState } from './types';

const job = (more: Partial<AudiobookState>): AudiobookState => ({
  running: true,
  files: [
    { path: '/title.txt', status: 'done', chars: 20 },
    { path: '/long.txt', status: 'converting', chars: 980 },
  ],
  outDir: '/out',
  voice: 'af_heart',
  model: 'kokoro',
  speed: 1,
  fileIndex: 1,
  total: 2,
  ...more,
});

it('weights chapters by their length', () => {
  expect(jobProgress(job({}))).toBeCloseTo(0.02);
  expect(jobProgress(job({ chunkIndex: 0, chunkTotal: 2 }))).toBeCloseTo(0.51);
  expect(jobProgress(job({ files: [{ path: '/a', status: 'waiting', chars: 0 }] }))).toBe(0);
});

it.each([
  [undefined, 'Chapter 2 of 2'],
  [59, 'Chapter 2 of 2 · less than a minute left'],
  [1500, 'Chapter 2 of 2 · about 25 min left'],
  [3599, 'Chapter 2 of 2 · about 1 h left'],
  [7860, 'Chapter 2 of 2 · about 2 h 10 min left'],
])('words %s seconds left', (secondsLeft, text) => {
  expect(jobProgressText(job({ secondsLeft }))).toBe(text);
});
