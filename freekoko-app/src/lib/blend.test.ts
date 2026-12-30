import { describe, expect, it } from 'vitest';
import { makeVoiceRef, parseVoiceRef } from '@shared/voiceRef';
import { describeBlend, formatBlend, parseBlend, setWeight, spreadWeights } from './blend';

const canonical = (expression: string) => formatBlend(parseBlend(expression)!);

describe('expressions', () => {
  it('survives a round trip, also through a voice ref', () => {
    const expression = 'af_heart*0.6+am_adam*0.4';
    expect(parseBlend(expression)).toEqual([
      { id: 'af_heart', weight: 0.6 },
      { id: 'am_adam', weight: 0.4 },
    ]);
    expect(canonical(expression)).toBe(expression);
    const ref = makeVoiceRef('kokoro', expression);
    expect(ref).toBe('kokoro:af_heart*0.6+am_adam*0.4');
    expect(parseVoiceRef(ref)).toEqual({ model: 'kokoro', voice: expression });
  });

  it.each([
    ['a+b', 'a*0.5+b*0.5'],
    ['b*60+a*40', 'b*0.6+a*0.4'],
    ['a*.5+b*1.5', 'a*0.25+b*0.75'],
    ['a+b+c', 'a*0.333334+b*0.333333+c*0.333333'],
    ['a*100+b*0.00001', 'a*0.999999+b*0.000001'],
    ['a*95+b*5', 'a*0.95+b*0.05'],
  ])('%s is reported as %s', (from, to) => {
    expect(canonical(from)).toBe(to);
    expect(canonical(to)).toBe(to);
    // What the main process accepts (SettingsStore).
    expect(to).toMatch(/^\w+(\*\d*\.?\d+)?(\+\w+(\*\d*\.?\d+)?){1,3}$/);
  });

  it.each([
    'af_heart',
    'a+b+c+d+e',
    'a+a',
    'a*0+b',
    'a*101+b',
    'a*-1+b',
    'a*1e1+b',
    'a*+b',
    'a+',
    '',
    `a+${'b'.repeat(199)}`,
  ])('refuses %s', (expression) => {
    expect(parseBlend(expression)).toBeNull();
  });

  it('describes the mix', () => {
    const names: Record<string, string> = { a: 'Heart', b: 'Adam' };
    expect(describeBlend(parseBlend('a*3+b*2')!, (id) => names[id]!)).toBe('Heart 60 % · Adam 40 %');
  });
});

describe('weights', () => {
  it('gives the others the rest, in proportion', () => {
    expect(setWeight([50, 50], 0, 70)).toEqual([70, 30]);
    expect(setWeight([40, 40, 20], 0, 70)).toEqual([70, 20, 10]);
    expect(setWeight([40, 40, 20], 1, 95)).toEqual([5, 90, 5]);
  });

  it('always adds up to 100 in steps of 5, at least 5 each', () => {
    for (const start of [[50, 50], [90, 5, 5], [35, 30, 35], [85, 5, 5, 5], [10, 20, 30, 40]]) {
      for (let i = 0; i < start.length; i++) {
        for (let w = 0; w <= 100; w += 5) {
          const out = setWeight(start, i, w);
          expect(out.reduce((a, b) => a + b)).toBe(100);
          expect(out.every((x) => x >= 5 && x % 5 === 0)).toBe(true);
        }
      }
    }
    expect(spreadWeights([1, 1, 1])).toEqual([35, 35, 30]);
    expect(spreadWeights([0.999, 0.0005, 0.0005])).toEqual([90, 5, 5]);
  });
});
