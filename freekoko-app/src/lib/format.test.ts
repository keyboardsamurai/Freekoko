import { describe, expect, it } from 'vitest';
import {
  firstWords,
  formatDay,
  formatDuration,
  formatLogLine,
  formatLogTime,
  formatRelativeTime,
  formatSpeechEstimate,
  hasBadPause,
  truncate,
} from './format';

describe('formatRelativeTime', () => {
  const now = new Date('2026-04-14T12:00:00Z');

  it('returns "just now" for timestamps within 5 seconds', () => {
    expect(formatRelativeTime('2026-04-14T11:59:58Z', now)).toBe('just now');
    expect(formatRelativeTime(now, now)).toBe('just now');
  });

  it('returns seconds for <60s', () => {
    expect(formatRelativeTime('2026-04-14T11:59:30Z', now)).toBe('30 seconds ago');
  });

  it('returns minutes for <60m', () => {
    expect(formatRelativeTime('2026-04-14T11:57:00Z', now)).toBe('3 minutes ago');
  });

  it('uses singular for exactly 1 minute', () => {
    expect(formatRelativeTime('2026-04-14T11:59:00Z', now)).toBe('1 minute ago');
  });

  it('returns hours for <24h', () => {
    expect(formatRelativeTime('2026-04-14T09:00:00Z', now)).toBe('3 hours ago');
  });

  it('returns days for <30d', () => {
    expect(formatRelativeTime('2026-04-10T12:00:00Z', now)).toBe('4 days ago');
  });

  it('returns "unknown" for invalid input', () => {
    expect(formatRelativeTime('not a date', now)).toBe('unknown');
  });
});

describe('formatDuration', () => {
  it('formats seconds and zero-pads', () => {
    expect(formatDuration(5000)).toBe('0:05');
    expect(formatDuration(65000)).toBe('1:05');
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(19_900)).toBe('0:19');
  });

  it('shows hours from 60 minutes on', () => {
    expect(formatDuration(3_599_999)).toBe('59:59');
    expect(formatDuration(3_600_000)).toBe('1:00:00');
    expect(formatDuration(7_267_000)).toBe('2:01:07');
  });

  it('guards NaN / negative', () => {
    expect(formatDuration(Number.NaN)).toBe('0:00');
    expect(formatDuration(-1)).toBe('0:00');
  });
});

describe('truncate', () => {
  it('returns input unchanged when below limit', () => {
    expect(truncate('hello', 10)).toBe('hello');
  });

  it('truncates and appends ellipsis', () => {
    const out = truncate('a'.repeat(200), 10);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBe(10);
  });
});

describe('formatSpeechEstimate', () => {
  it.each([
    [0, 1, ''],
    [1, 1, 'About 5 s of audio'],
    [30, 2, 'About 5 s of audio'],
    [30, 1, 'About 10 s of audio'],
    [30, 0.5, 'About 25 s of audio'],
    [140, 1, 'About 55 s of audio'],
    [149, 1, 'About 1 min of audio'],
    [1500, 2, 'About 5 min of audio'],
    [8900, 1, 'About 59 min of audio'],
    [8990, 1, 'About 1 h of audio'],
    [13_500, 1, 'About 1.5 h of audio'],
    [18_150, 1, 'About 2 h of audio'],
  ])('%i words at %f×', (words, speed, expected) => {
    expect(formatSpeechEstimate(' word\n'.repeat(words), speed)).toBe(expected);
  });

  it('adds the pauses as long as they will be, whatever the speed', () => {
    const text = 'One. [pause 3000s] Two. [PAUSE 9] Three. [pause 500ms]';
    expect(formatSpeechEstimate(text, 2)).toBe('About 20 s of audio');
    expect(formatSpeechEstimate('[pause 5s]', 1)).toBe('');
  });
});

it.each([
  ['[pause 0.8s] [pause 5] [pause 100ms] [Pause 10 s]', false],
  ['She paused [paused] here. [pausing]', false],
  ['[pause 3000s]', true],
  ['[pause 50ms]', true],
  ['[pause 5 seconds]', true],
  ['a [pause] b', true],
  ['[pause5]', true],
  ['[pause 5 ]', true],
])('hasBadPause: %s', (text, bad) => {
  expect(hasBadPause(text)).toBe(bad);
});

describe('log lines', () => {
  it('returns an unreadable timestamp unchanged', () => {
    expect(formatLogTime('soon')).toBe('soon');
  });

  it('puts the whole entry on one line, untruncated and in UTC', () => {
    const text = 'x'.repeat(100);
    expect(
      formatLogLine({
        ts: '2026-04-14T12:23:41.100+02:00',
        level: 'warn',
        event: 'tts',
        msg: 'slow',
        text,
        ms: 12,
        gone: null,
      })
    ).toBe(`2026-04-14T10:23:41.100Z WARN tts slow text=${text} ms=12 gone=null`);
  });
});

describe('formatDay', () => {
  it('names today and yesterday by the calendar, other days by date', () => {
    const now = new Date(2026, 2, 30, 0, 5);
    const day = (d: Date) => formatDay(d.toISOString(), now);
    expect(day(new Date(2026, 2, 30, 0, 1))).toBe('Today');
    expect(day(new Date(2026, 2, 29, 23, 59))).toBe('Yesterday');
    // The day of the clock change has 23 hours in Europe.
    expect(day(new Date(2026, 2, 28, 0, 0))).toBe('28 March');
    expect(day(new Date(2025, 11, 28))).toBe('28 December 2025');
    expect(formatDay('nonsense', now)).toBe('Unknown date');
  });
});

it('firstWords cuts between words, unless there is only one', () => {
  expect(firstWords(' Call me\n Ishmael. ')).toBe('Call me Ishmael.');
  expect(firstWords('Some years ago, never mind how long precisely', 20)).toBe('Some years ago,…');
  expect(firstWords('x'.repeat(50), 10)).toBe(`${'x'.repeat(10)}…`);
});
