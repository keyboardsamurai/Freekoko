import { describe, expect, it } from 'vitest';

import { chunkSegments } from '../audio/segments';
import { toSrt, toVtt } from './subtitles';

const text = 'Hello\n  there. Is 1 < 2 & 3?';
const segments = [
  { start: 0, end: 14, t0: 0, t1: 1.5 },
  { start: 14, end: text.length, t0: 1.65, t1: 3723.0045 },
];

describe('subtitles', () => {
  it('writes SRT', () => {
    expect(toSrt(text, segments)).toBe(
      '1\n00:00:00,000 --> 00:00:01,500\nHello there.\n\n' +
        '2\n00:00:01,650 --> 01:02:03,005\nIs 1 < 2 & 3?\n'
    );
  });

  it('keeps an abbreviation in the cue of its sentence', () => {
    const spoken = 'Dr. Nguyen arrived at 5 p.m. on Monday.';
    const cues = chunkSegments(spoken, { index: 0, start: 0, end: spoken.length }, { t0: 0, t1: 2 });
    expect(toSrt(spoken, cues)).toBe(`1\n00:00:00,000 --> 00:00:02,000\n${spoken}\n`);
  });

  it('writes WebVTT with markup escaped', () => {
    expect(toVtt(text, segments)).toBe(
      'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\nHello there.\n\n' +
        '2\n00:00:01.650 --> 01:02:03.005\nIs 1 &lt; 2 &amp; 3?\n'
    );
  });

  it('keeps collapsed and overlapping segments apart and skips blank ones', () => {
    expect(
      toSrt('A. B.  C.', [
        { start: 0, end: 2, t0: 1, t1: 1 },
        { start: 3, end: 5, t0: 1, t1: 1 },
        { start: 5, end: 7, t0: 1, t1: 2 },
        { start: 7, end: 9, t0: 1.1, t1: 2 },
      ])
    ).toBe(
      '1\n00:00:01,000 --> 00:00:01,100\nA.\n\n' +
        '2\n00:00:01,100 --> 00:00:01,200\nB.\n\n' +
        '3\n00:00:01,200 --> 00:00:02,000\nC.\n'
    );
  });

  it('breaks cues over 84 characters once, at a space near the middle', () => {
    const cueLines = (line: string) =>
      toSrt(line, [{ start: 0, end: line.length, t0: 0, t1: 1 }]).trimEnd().split('\n').slice(2);
    const words = (n: number) => Array(n).fill('word').join(' ');

    expect(cueLines(words(17))).toEqual([words(17)]); // 84 characters
    expect(cueLines(words(18))).toEqual([words(9), words(9)]);
    expect(cueLines(words(80))).toHaveLength(2);
    expect(cueLines('x'.repeat(100))).toEqual(['x'.repeat(100)]);
    expect(cueLines(`a ${'x'.repeat(100)}`)).toEqual(['a', 'x'.repeat(100)]);
    expect(cueLines(`${'x'.repeat(100)} a`)).toEqual(['x'.repeat(100), 'a']);
  });
});
