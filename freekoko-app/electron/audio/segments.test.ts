import { describe, expect, it } from 'vitest';

import { assembleFloat32WithSilence, chunkTimings } from './assembleFloat32WithSilence';
import { chunkSegments } from './segments';

const spoken = (text: string, segments: { start: number; end: number }[]) =>
  segments.map((s) => text.slice(s.start, s.end));

describe('chunkSegments', () => {
  it('splits sentences, trims their ranges and shares time by UTF-16 length', () => {
    const text = '  One. Three 😀!\n\n Two? ';
    const chunk = { index: 0, start: 2, end: text.length };
    const segments = chunkSegments(text, chunk, { t0: 10, t1: 10 + chunk.end - chunk.start });

    expect(spoken(text, segments)).toEqual(['One.', 'Three 😀!', 'Two?']);
    expect(segments[0]).toEqual({ start: 2, end: 6, t0: 10, t1: 15 });
    expect(segments[1].t0).toBe(15);
    expect(segments.at(-1)!.t1).toBe(10 + chunk.end - chunk.start);
  });

  it.each([
    'Dr. Nguyen arrived at 5 p.m. on Monday.|It was late.',
    'Die Straße ist z. B. heute gesperrt.|Wir warten.',
    'Am 3. Mai um 14:30 Uhr geht es weiter!|Bis dann.',
    // English
    'Mr. and Mrs. Smith met Prof. Jones.|They talked.',
    'J. R. R. Tolkien wrote it.|I read it.',
    'She likes fruit, e.g. Apples from Kent.|He does not.',
    'We left at 5 p.m.|Then it rained.',
    'Doors open at 9 a.m. 30 people came.',
    'See No. 5 and Fig. 2 for it.|He said No.|Then he left.',
    'Bring pens, paper, etc.|Then sit down.',
    'He was 42.|Then he left.',
    'I am 42.|Then he left.',
    'So do I.|Then he left.',
    'He sat.|Then he left.',
    'It opens Mon. Jan. 5 at noon.|Come early.',
    '1. First item.|2. Second item.',
    'No. Stop it.|I mean it.',
    'Are you sure? No.',
    // German
    'Hr. Müller und Fr. Schmidt kommen.|Wir auch.',
    'Das gilt z.B. Montags, d. h. Morgens.|Sonst nicht.',
    'Siehe Abs. 2 und Nr. 7, S. 12 in Bd. 3 davon.|Danke.',
    'Es kostet ca. 20 Euro bzw. 30 Franken.|Das ist viel.',
    'Im 19. Jahrhundert und nach dem 2. Weltkrieg war das so.|Heute nicht.',
    'Sie feiert ihren 40. Geburtstag.|Er ist 12.|Dann gehen wir.',
    'Der 1. Versuch scheiterte.|Der zweite nicht.',
    'Obst, Gemüse usw.|Dann Brot.',
    // Paragraphs stay apart.
    'Written by the Dr.|\n\nNext paragraph.',
  ])('splits %j only at the bars', (marked) => {
    const text = marked.replace(/\|(?!\n)/g, ' ').replace('|', '');
    const segments = chunkSegments(text, { index: 0, start: 0, end: text.length }, { t0: 0, t1: text.length });
    expect(spoken(text, segments)).toEqual(marked.split('|').map((s) => s.trim()));
    // Proportional time, without gaps inside a merged sentence.
    for (const s of segments) expect(s.t1 - s.t0).toBeGreaterThanOrEqual(s.end - s.start);
  });

  it('merges up to 300 characters, and a bare title with any sentence', () => {
    const split = (text: string) =>
      spoken(text, chunkSegments(text, { index: 0, start: 0, end: text.length }, { t0: 0, t1: 1 }));
    const initials = 'A. '.repeat(400).trim();
    expect(split(initials).length).toBeGreaterThan(3);
    expect(Math.max(...split(initials).map((s) => s.length))).toBeLessThanOrEqual(300);
    expect(split(`Prof. Nguyen ${'spoke '.repeat(80)}today.`)).toHaveLength(1);
  });

  it('gives pauses and blank text no segment', () => {
    const timing = { t0: 0, t1: 1 };
    expect(chunkSegments('[pause 1s]', { index: 0, start: 0, end: 10, pauseMs: 1000 }, timing)).toEqual([]);
    expect(chunkSegments(' \n ', { index: 0, start: 0, end: 3 }, timing)).toEqual([]);
    expect(chunkSegments('', { index: 0, start: 0, end: 0 }, timing)).toEqual([]);
  });
});

describe('chunkTimings', () => {
  it.each([24000, 22050, 48000])('matches the assembled WAV sample for sample at %i Hz', (rate) => {
    const lengths = [700, 1, 0, 1234];
    const chunks = lengths.map((n, i) => new Uint8Array(new Float32Array(n).fill(i + 1).buffer));
    const wav = assembleFloat32WithSilence(chunks, rate);
    const timings = chunkTimings(lengths, rate);

    for (const i of [0, 1, 3]) {
      expect(Math.round(timings[i].t0 * rate)).toBe(wav.indexOf(i + 1));
      expect(Math.round(timings[i].t1 * rate)).toBe(wav.lastIndexOf(i + 1) + 1);
    }
    expect(Math.round(timings.at(-1)!.t1 * rate)).toBe(wav.length);
  });
});
