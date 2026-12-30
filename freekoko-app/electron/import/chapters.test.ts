import { describe, expect, it } from 'vitest';

import { splitPlainText } from './chapters';

const titles = (text: string) => splitPlainText(text).map((c) => c.title);

describe('splitPlainText', () => {
  it('starts chapters at heading lines and skips a table of contents', () => {
    const text = 'Preface text.\n\nChapter 1\nKAPITEL ZWEI: Los\n\nChapter 1\n\nOne.\n\nKAPITEL ZWEI: Los\nTwo.\n\nTeil III\n\n';
    expect(splitPlainText(text)).toEqual([
      { title: 'Introduction', text: 'Preface text.' },
      { title: 'Chapter 1', text: 'Chapter 1\n\nOne.' },
      { title: 'KAPITEL ZWEI: Los', text: 'KAPITEL ZWEI: Los\n\nTwo.' },
    ]);
  });

  it.each(['Chapter 1. Loomings.', 'chapter one', 'Part One', 'Teil 2 – Ende', 'Kapitel IV', 'Part: Two'])(
    'takes %j as a heading',
    (line) => expect(titles(`${line}\n\nText.`)).toEqual([line])
  );

  it.each([
    'Part of the problem was him.',
    'Part of the problem',
    'Chapter 3 was the best one.',
    'Part 2 was worse',
    'Part-time work',
    'Teilnehmer 5',
    'Chapter',
    'He read\nchapter 2',
  ])('takes %j as prose', (line) => expect(titles(`${line}\n\nText.`)).toEqual(['']));

  it('cuts text without headings into parts at paragraph breaks', () => {
    const paragraph = `${'word '.repeat(1599)}end.`;
    const parts = splitPlainText(Array(6).fill(paragraph).join('\n\n'));
    expect(parts.map((p) => p.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
    expect(parts[0].text).toBe(`${paragraph}\n\n${paragraph}`);
  });

  it('cuts one endless paragraph after sentences and loses nothing', () => {
    const text = 'A short sentence here. '.repeat(3000);
    const parts = splitPlainText(text);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) {
      expect(p.text.length).toBeLessThanOrEqual(20_000);
      expect(p.text.endsWith('here.')).toBe(true);
    }
    expect(parts.map((p) => p.text).join(' ')).toBe(text.trim());
    expect(splitPlainText('x'.repeat(50_000)).map((p) => p.text.replace(/\s/g, '')).join('')).toHaveLength(50_000);
  });

  it('has nothing to say about punctuation', () => {
    expect(splitPlainText('\n--- * ---\n')).toEqual([]);
  });
});
