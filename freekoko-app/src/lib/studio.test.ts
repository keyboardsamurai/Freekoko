import { describe, expect, it } from 'vitest';
import {
  blockKey,
  blockParams,
  detectSpeakers,
  isStale,
  MAX_BLOCK_CHARS,
  parseScript,
  planBlock,
  scriptTitle,
  speakersOf,
  type StudioBlock,
} from './studio';
import { fullCatalog } from './voiceCatalog.fixture';

describe('parseScript', () => {
  it.each<[string, string, [string, string][]]>([
    ['two speakers', 'Anna: Hello.\nBen: Hi.', [['Anna', 'Hello.'], ['Ben', 'Hi.']]],
    ['continuation line', 'Anna: Hello.\nHow are you?', [['Anna', 'Hello.\nHow are you?']]],
    ['blank line inside a block', 'Anna: One.\n\nTwo.\nBen: Hi.', [['Anna', 'One.\n\nTwo.'], ['Ben', 'Hi.']]],
    ['blank lines between speakers', 'Anna: Hi.\n\n\nBen: Hi.\n\n', [['Anna', 'Hi.'], ['Ben', 'Hi.']]],
    ['leading prose', 'It was late.\n\nAnna: Hi.', [['Narrator', 'It was late.'], ['Anna', 'Hi.']]],
    ['name on its own line', 'Anna:\nHello.', [['Anna', 'Hello.']]],
    ['same speaker twice', 'Anna: A\nAnna: B', [['Anna', 'A'], ['Anna', 'B']]],
    ['parenthetical', 'Anna (whispering): Psst.', [['Anna', 'Psst.']]],
    ['umlaut, digits and punctuation', "Jörg 2: Ja.\nDr. O'Neil-Fox: No.", [['Jörg 2', 'Ja.'], ["Dr. O'Neil-Fox", 'No.']]],
    ['a digit first', '1st Officer: Aye.', [['1st Officer', 'Aye.']]],
    ['Windows line ends', 'Anna: A\r\nBen: B\r\n', [['Anna', 'A'], ['Ben', 'B']]],
    ['time', '10:30 is late.\n10: 30 too', [['Narrator', '10:30 is late.\n10: 30 too']]],
    ['URL', 'Anna: See\nhttps://example.com/a: b', [['Anna', 'See\nhttps://example.com/a: b']]],
    ['colon without a space', 'Anna:Hello', [['Narrator', 'Anna:Hello']]],
    ['long prose with a colon', 'There was only one thing left to do: run.', [['Narrator', 'There was only one thing left to do: run.']]],
    ['prose with other punctuation', 'Well, listen: run.', [['Narrator', 'Well, listen: run.']]],
    ['30 characters are a name', `${'a'.repeat(30)}: x`, [['a'.repeat(30), 'x']]],
    ['31 are not', `${'a'.repeat(31)}: x`, [['Narrator', `${'a'.repeat(31)}: x`]]],
    ['a speaker without text', 'Anna:\n\nBen: Hi.', [['Ben', 'Hi.']]],
    ['nothing', ' \n\n', []],
    ['diarisation labels', 'SPEAKER_01: hello\nSPEAKER_02: hi', [['SPEAKER_01', 'hello'], ['SPEAKER_02', 'hi']]],
    ['an ampersand', 'Anna & Ben: both', [['Anna & Ben', 'both']]],
    ['emphasis', '**Ben:** a\n**Ben**: b\n_Ben_: c\n**Ben** (softly): d\n__Ben (softly):__ *e*', [['Ben', 'a'], ['Ben', 'b'], ['Ben', 'c'], ['Ben', 'd'], ['Ben', '*e*']]],
    ['an indented line', '  Anna: Hi.', [['Anna', 'Hi.']]],
  ])('%s', (_name, script, expected) => {
    expect(parseScript(script).map((b) => [b.speaker, b.text])).toEqual(expected);
  });

  it('counts the speakers it finds, and keeps the lines of a false one as text', () => {
    const script = 'Anna: Listen.\nThe reason is simple: money\nBen: Oh.\nAnna: Yes.';
    expect(detectSpeakers(script)).toEqual([
      { name: 'Anna', lines: 2, phrase: false },
      { name: 'The reason is simple', lines: 1, phrase: true },
      { name: 'Ben', lines: 1, phrase: false },
    ]);
    expect(parseScript(script, new Set(['The reason is simple']))).toEqual([
      { speaker: 'Anna', text: 'Listen.\nThe reason is simple: money' },
      { speaker: 'Ben', text: 'Oh.' },
      { speaker: 'Anna', text: 'Yes.' },
    ]);
  });

  it('takes names that differ only in case for one speaker, in the usual spelling', () => {
    const script = 'ANNA: a\nAnna: b\nBen: c\nAnna: d';
    expect(detectSpeakers(script).map((s) => [s.name, s.lines])).toEqual([['Anna', 3], ['Ben', 1]]);
    expect(speakersOf(parseScript(script))).toEqual(['Anna', 'Ben']);
    expect(parseScript(script, new Set(['anna']))[0]).toEqual({
      speaker: 'Narrator',
      text: 'ANNA: a\nAnna: b',
    });
  });

  it.each([
    ['He said: no', true],
    ['He said: no\nHe said: yes', false],
    ['Note: x', false],
    ['Anna Smith: x', false],
    ['Jörg 2: x', false],
  ])('%j reads as a phrase: %s', (script, phrase) => {
    expect(detectSpeakers(script)[0]!.phrase).toBe(phrase);
  });

  it.each([
    ['spaces', `${' '.repeat(200_000)}1`],
    ['spaces after a name', `Anna${' '.repeat(200_000)}1`],
    ['spaces after the colon', `Anna:${' '.repeat(200_000)}x\u2028`],
    ['asterisks', `${'*'.repeat(200_000)}1`],
    ['underscores', `Anna${'_'.repeat(200_000)}1`],
    ['an open bracket', `Anna (${'* '.repeat(100_000)}`],
  ])('takes linear time for a long run of %s', (_name, line) => {
    const start = performance.now();
    detectSpeakers(line);
    // Quadratic, this takes many seconds.
    expect(performance.now() - start).toBeLessThan(2000); // room for a slow CI runner
  });

  it('splits a text too long for one request, losing nothing', () => {
    const sentence = 'The quick brown fox. ';
    const blocks = parseScript(`Anna: ${sentence.repeat(900)}`);
    expect(blocks.length).toBe(3);
    expect(blocks.every((b) => b.speaker === 'Anna' && b.text.length <= MAX_BLOCK_CHARS)).toBe(true);
    expect(blocks.every((b) => b.text.endsWith('fox.'))).toBe(true);
    expect(blocks.map((b) => b.text).join(' ')).toBe(sentence.repeat(900).trim());
    const emoji = `a${'😀'.repeat(MAX_BLOCK_CHARS)}`;
    const pieces = parseScript(emoji).map((b) => b.text);
    expect(pieces.join('')).toBe(emoji);
    expect(pieces.every((p) => p.isWellFormed())).toBe(true);
  });
});

describe('blockKey and isStale', () => {
  const key = (text = 'Hi', voice = 'kokoro:a', speed = 1, params = {}) =>
    blockKey({ text }, voice, speed, params);

  it('changes with everything that is heard, and only with that', () => {
    const base = key();
    expect(key()).toBe(base);
    expect(key(' Hi\n')).toBe(base);
    const others = [key('Ho'), key('Hi', 'kokoro:b'), key('Hi', 'kokoro:a', 1.1), key('Hi', 'kokoro:a', 1, { x: 1 })];
    expect(new Set([base, ...others]).size).toBe(5);
    expect(key('Hi', 'v', 1, { a: 1, b: 2 })).toBe(key('Hi', 'v', 1, { b: 2, a: 1 }));
  });

  it('changes with the pronunciations in the text, case and all, in any order', () => {
    const words = (...pairs: [string, string][]) =>
      blockKey({ text: 'Nginx and SQL' }, 'v', 1, {}, pairs.map(([from, to]) => ({ from, to })));
    const base = words();
    expect(words(['Redis', 'x'], ['nginx', 'x'])).toBe(base);
    const one = words(['SQL', 'sequel']);
    expect(new Set([base, one, words(['SQL', 'es queue ell'])]).size).toBe(3);
    expect(words(['SQL', 'a'], ['Nginx', 'b'])).toBe(words(['Nginx', 'b'], ['SQL', 'a']));
  });

  it.each([
    ['fresh', { itemId: 'i', key: 'k' }, ['i'], false],
    ['never generated', undefined, ['i'], true],
    ['changed', { itemId: 'i', key: 'old' }, ['i'], true],
    ['recording gone', { itemId: 'i', key: 'k' }, [], true],
  ])('%s', (_name, audio, ids, stale) => {
    expect(isStale({ audio }, 'k', new Set(ids))).toBe(stale);
  });
});

describe('planBlock', () => {
  const block: StudioBlock = {
    id: '1',
    speaker: ' Anna ',
    text: 'Hallo ',
    params: { emotion: 'happy', strength: 1, bogus: 3 },
  };
  const context = {
    cast: [{ name: 'Anna', voice: 'kartoffel-nano:f01' }],
    catalog: fullCatalog,
    defaultVoice: 'kokoro:af_heart',
    speed: 1.2,
    pronunciations: [],
  };

  it('uses the cast voice and only the settings its model has', () => {
    expect(planBlock(block, context).request).toEqual({
      text: 'Hallo',
      model: 'kartoffel-nano',
      voice: 'f01',
      speed: 1.2,
      params: { emotion: 'happy' },
    });
  });

  it('finds the voice whatever the case of the name', () => {
    expect(planBlock({ ...block, speaker: 'ANNA' }, context).voice).toBe('kartoffel-nano:f01');
  });

  it('falls back to the default voice, which has no settings', () => {
    const { request, voice } = planBlock({ ...block, speaker: 'Ben' }, context);
    expect(voice).toBe('kokoro:af_heart');
    expect(request).toMatchObject({ model: 'kokoro', voice: 'af_heart', params: {} });
  });

  it('has the same key whether or not the model is known yet', () => {
    const plain = { ...block, params: { emotion: 'happy' } };
    const empty = { ...context, catalog: { models: [], voices: [] } };
    expect(planBlock(plain, empty).key).toBe(planBlock(plain, context).key);
    expect(blockParams({}, 'x:y', empty.catalog)).toEqual({});
  });
});

it('titles a script and lists its speakers', () => {
  expect(scriptTitle([{ text: ' ' }, { text: 'One two\nthree four five six seven' }])).toBe(
    'One two three four five six'
  );
  expect(scriptTitle([])).toBe('');
  expect(speakersOf([{ speaker: 'B' }, { speaker: 'A ' }, { speaker: 'A' }, { speaker: '' }])).toEqual(['B', 'A']);
});
