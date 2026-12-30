import { describe, expect, it } from 'vitest';
import type { VoiceInfo } from './types';
import {
  accentOf,
  buildSections,
  effectiveParams,
  filtersFor,
  groupVoices,
  languageScopes,
  resolveDefaultVoice,
  resolveFilters,
  resolveVoice,
  sortVoices,
  withBlends,
  type SectionInput,
} from './voiceCatalog';
import {
  fullCatalog,
  kartoffel,
  kartoffelVoices,
  kokoro,
  kokoroVoices,
} from './voiceCatalog.fixture';

function v(opts: Partial<VoiceInfo> & Pick<VoiceInfo, 'id' | 'name'>): VoiceInfo {
  return {
    model: 'kokoro',
    language: 'en-US',
    languageName: 'American English',
    gender: 'Female',
    quality: 'A',
    ...opts,
  };
}
const ids = (voices: VoiceInfo[]) => voices.map((x) => x.id);

it('the fixture has the real catalogue shape', () => {
  expect(kokoroVoices).toHaveLength(18);
  expect(kartoffelVoices).toHaveLength(74);
  expect(new Set(ids(fullCatalog.voices)).size).toBe(92);
  expect(kartoffelVoices.filter((x) => x.recommended)).toHaveLength(6);
});

describe('sortVoices', () => {
  it('sorts quality A before B within a language', () => {
    const out = sortVoices([
      v({ id: '1', name: 'Bella', quality: 'B' }),
      v({ id: '2', name: 'Heart', quality: 'A' }),
    ]);
    expect(ids(out)).toEqual(['2', '1']);
  });

  it('sorts female before male within the same quality', () => {
    const out = sortVoices([
      v({ id: 'm', name: 'Adam', gender: 'Male' }),
      v({ id: 'f', name: 'Heart', gender: 'Female' }),
    ]);
    expect(ids(out)).toEqual(['f', 'm']);
  });

  it('sorts voices without quality or gender last', () => {
    const out = sortVoices([
      v({ id: 'none', name: 'A', quality: undefined, gender: undefined }),
      v({ id: 'b', name: 'B', quality: 'B', gender: 'Male' }),
      v({ id: 'a', name: 'C' }),
    ]);
    expect(ids(out)).toEqual(['a', 'b', 'none']);
  });

  it('groups by language before applying quality/gender rules', () => {
    const out = sortVoices([
      v({ id: 'us', name: 'Adam', language: 'en-US' }),
      v({ id: 'gb', name: 'Alice', language: 'en-GB', quality: 'B' }),
    ]);
    expect(ids(out)).toEqual(['gb', 'us']);
  });

  it('orders ungraded voices female, male, ungendered, each by number', () => {
    const out = ids(sortVoices([...kartoffelVoices].reverse()));
    expect(out.slice(0, 2)).toEqual(['f01', 'f02']);
    expect(out.slice(26, 28)).toEqual(['m02', 'm03']);
    expect(out.slice(51)).toEqual(ids(kartoffelVoices.slice(51)));
  });

  it('does not change its input', () => {
    const input = [v({ id: 'b', name: 'B' }), v({ id: 'a', name: 'A' })];
    sortVoices(input);
    expect(ids(input)).toEqual(['b', 'a']);
  });
});

describe('groupVoices', () => {
  it('returns groups in sorted language order, each with sorted voices', () => {
    const groups = groupVoices(fullCatalog.voices);
    expect(groups.map((g) => [g.language, g.languageName, g.voices.length])).toEqual([
      ['de-DE', 'German', 74],
      ['en-GB', 'British English', 4],
      ['en-US', 'American English', 14],
    ]);
    expect(ids(groups[2]!.voices).slice(5, 10)).toEqual([
      'af_sarah',
      'af_sky',
      'am_adam',
      'am_michael',
      'af_aoede',
    ]);
  });

  it('falls back to the language code', () => {
    expect(groupVoices([v({ id: 'a', name: 'A', languageName: '' })])[0]!.languageName).toBe('en-US');
  });
});

describe('labels', () => {
  it.each([
    ['en-US', 'American English', 'American'],
    ['en-GB', 'British English', 'British'],
    ['de-DE', 'German', 'German'],
    ['en', 'English', 'English'],
    ['en-US', '', 'en-US'],
  ])('accent of %s, %s is %s', (language, languageName, accent) => {
    expect(accentOf(v({ id: 'a', name: 'A', language, languageName }))).toBe(accent);
  });

  it('resolves a ref to names', () => {
    expect(resolveVoice(fullCatalog, 'kokoro:af_heart')).toMatchObject({
      name: 'Heart',
      family: 'English',
      secondary: 'American',
      voice: { id: 'af_heart' },
      model: { id: 'kokoro' },
    });
    expect(resolveVoice(fullCatalog, 'af_heart').name).toBe('Heart');
    expect(resolveVoice(fullCatalog, 'kartoffel-nano:m10').secondary).toBe('German');
  });

  it('falls back to ids for an unknown voice, and an unknown model', () => {
    expect(resolveVoice(fullCatalog, 'kokoro:gone')).toMatchObject({
      name: 'gone',
      secondary: 'English',
      voice: undefined,
    });
    expect(resolveVoice({ models: [], voices: [] }, 'x:y')).toMatchObject({
      name: 'y',
      family: 'x',
      secondary: 'x',
      model: undefined,
    });
  });
});

describe('filters', () => {
  it('derives language scopes from the voices', () => {
    expect(languageScopes(fullCatalog)).toEqual([
      { id: 'all', label: 'All' },
      { id: 'en', label: 'English' },
      { id: 'de', label: 'Deutsch' },
    ]);
  });

  it('offers Other only where the scope has voices without a gender', () => {
    const genders = (scope: string) =>
      resolveFilters(fullCatalog, { scope, gender: 'Any' }).genders;
    expect(genders('all')).toEqual(['Any', 'Female', 'Male', 'Other']);
    expect(genders('de')).toContain('Other');
    expect(genders('en')).toEqual(['Any', 'Female', 'Male']);
  });

  it('ignores remembered choices that are not on offer', () => {
    expect(resolveFilters(fullCatalog, { scope: 'en', gender: 'Other' }).gender).toBe('Any');
    const english = { models: [kokoro], voices: kokoroVoices };
    expect(resolveFilters(english, { scope: 'de', gender: 'Male' })).toMatchObject({
      scope: 'all',
      gender: 'Male',
    });
    expect(resolveFilters(fullCatalog, { scope: null, gender: 'Any' }).scope).toBe('all');
  });

  it('gives up only what would hide the current voice', () => {
    const wanted = { scope: 'de', gender: 'Male' as const };
    expect(filtersFor(fullCatalog, 'kartoffel-nano:m02', wanted)).toEqual(wanted);
    expect(filtersFor(fullCatalog, 'kartoffel-nano:f02', wanted)).toEqual({
      scope: 'de',
      gender: 'Any',
    });
    expect(filtersFor(fullCatalog, 'kokoro:am_adam', wanted)).toEqual({
      scope: 'all',
      gender: 'Male',
    });
    // The German voices are still to come, and must not take over then.
    const english = { models: [kokoro], voices: kokoroVoices };
    expect(filtersFor(english, 'kokoro:af_heart', wanted).scope).toBe('all');
    expect(filtersFor(fullCatalog, 'kokoro:gone', wanted)).toEqual(wanted);
  });
});

describe('buildSections', () => {
  const build = (input: Partial<SectionInput> = {}) =>
    buildSections({
      catalog: fullCatalog,
      live: true,
      scope: 'all',
      gender: 'Any',
      query: '',
      favourites: [],
      recents: [],
      current: '',
      showAll: true,
      ...input,
    });
  const titles = (input?: Partial<SectionInput>) =>
    build(input).sections.map((s) => (s.count === undefined ? s.title : `${s.title} (${s.count})`));

  it('lists sections in order, with counts for the model groups', () => {
    expect(titles({ favourites: ['kokoro:af_heart'], recents: ['kartoffel-nano:m10'] })).toEqual([
      'Favourites',
      'Recent',
      'German voices · Recommended',
      'English voices · Female (13)',
      'English voices · Male (5)',
      'German voices · Female (26)',
      'German voices · Male (25)',
      'German voices · Other (23)',
    ]);
  });

  it('starts with only the recommended voices of a model that has some', () => {
    const { sections, collapsed } = build({ showAll: false });
    expect(sections.map((s) => s.title)).toEqual([
      'German voices · Recommended',
      'English voices · Female',
      'English voices · Male',
    ]);
    expect(collapsed).toEqual([{ family: 'German', count: 74 }]);
    expect(build({ showAll: false, gender: 'Male' }).collapsed[0]!.count).toBe(25);
    expect(build().collapsed).toEqual([]);
    expect(build({ showAll: false, query: 'german' }).options).toHaveLength(74);
  });

  it('lists all of them when the current voice is not a recommended one', () => {
    const collapsed = (current: string) => build({ showAll: false, current }).collapsed.length;
    expect(collapsed('kartoffel-nano:m10')).toBe(1);
    expect(collapsed('kokoro:af_heart')).toBe(1);
    expect(collapsed('kartoffel-nano:f02')).toBe(0);
  });

  it('keeps the given order of favourites and recents and skips unknown refs', () => {
    const { sections } = build({
      favourites: ['kartoffel-nano:s03', 'kokoro:gone', 'kokoro:af_heart'],
      recents: ['kokoro:bm_daniel', 'kokoro:af_sky'],
    });
    expect(sections[0]!.options.map((o) => o.ref)).toEqual([
      'kartoffel-nano:s03',
      'kokoro:af_heart',
    ]);
    expect(sections[1]!.options.map((o) => o.ref)).toEqual(['kokoro:bm_daniel', 'kokoro:af_sky']);
  });

  it('writes the row details', () => {
    const refs = ['kokoro:af_heart', 'kartoffel-nano:m10', 'kartoffel-nano:s03'];
    const { sections } = build({ favourites: refs });
    const detail = (section: string, ref: string) =>
      sections.find((s) => s.id === section)?.options.find((o) => o.ref === ref)?.detail;
    expect(refs.map((ref) => detail('favourites', ref))).toEqual([
      'American · Female',
      'German · Deep male',
      'German',
    ]);
    expect(detail('recommended/kartoffel-nano', 'kartoffel-nano:m10')).toBe('Deep male');
    expect(detail('all/kokoro/Female', 'kokoro:bf_emma')).toBe('British');
    expect(detail('all/kartoffel-nano/Male', 'kartoffel-nano:m10')).toBe('Deep male');
  });

  it('puts grade A first across variants of a language', () => {
    const females = build().sections.find((s) => s.id === 'all/kokoro/Female')!;
    expect(females.options.map((o) => o.voice.quality).join('')).toBe('AAAAAAAABBBBB');
    expect(females.options[0]!.voice.id).toBe('bf_alice');
  });

  it('applies scope and gender to every section', () => {
    const input = { favourites: ['kokoro:af_heart'], recents: ['kartoffel-nano:m10'] };
    expect(titles({ ...input, scope: 'en', gender: 'Female' })).toEqual([
      'Favourites',
      'English voices · Female (13)',
    ]);
    expect(titles({ ...input, scope: 'de', gender: 'Other' })).toEqual([
      'German voices · Recommended',
      'German voices · Other (23)',
    ]);
  });

  it('numbers the options through all sections, with unique keys', () => {
    const { sections, options } = build({
      favourites: ['kartoffel-nano:m10'],
      recents: ['kartoffel-nano:m10'],
    });
    expect(options).toHaveLength(1 + 1 + 6 + 92);
    expect(options.map((o) => o.index)).toEqual(options.map((_, i) => i));
    expect(new Set(options.map((o) => o.key)).size).toBe(options.length);
    expect(sections.flatMap((s) => s.options)).toEqual(options);
  });

  it('marks voices of a loading model, but only while the server is live', () => {
    const catalog = { ...fullCatalog, models: [kokoro, { ...kartoffel, loaded: false }] };
    const loading = (live: boolean) =>
      build({ catalog, live, recents: ['kokoro:af_heart', 'kartoffel-nano:m10'] })
        .options.slice(0, 2)
        .map((o) => o.loading);
    expect(loading(true)).toEqual([false, true]);
    expect(loading(false)).toEqual([false, false]);
  });

  it('returns nothing for an empty catalogue', () => {
    expect(build({ catalog: { models: [], voices: [] } })).toEqual({
      sections: [],
      options: [],
      collapsed: [],
    });
  });

  describe('search', () => {
    it.each([
      ['name', 'HEART', ['English voices (1)']],
      ['id', 'bm_', ['English voices (2)']],
      ['description', 'storyteller', ['German voices (1)']],
      ['language code', 'en-gb', ['English voices (4)']],
      ['language name', 'german', ['German voices (74)']],
      ['language in its own words', 'deutsch', ['German voices (74)']],
      ['gender', 'female', ['English voices (13)', 'German voices (26)']],
      ['the start of a word only', 'male', ['English voices (5)', 'German voices (25)']],
      ['a later word', 'george', ['English voices (1)']],
      ['family', 'german voices', ['German voices (74)']],
      ['model', 'tinyvoca', ['German voices (74)']],
      ['nothing', 'zzz', []],
    ])('matches by %s', (_field, query, expected) => {
      expect(titles({ query, favourites: ['kokoro:af_heart'] })).toEqual(expected);
    });

    it('spans all languages but keeps to the gender, and ignores blank queries', () => {
      expect(titles({ query: 'heart', scope: 'de' })).toEqual(['English voices (1)']);
      expect(titles({ query: 'heart', gender: 'Male' })).toEqual([]);
      expect(titles({ query: '  ' })).toEqual(titles());
      expect(titles({ query: ' heart ' })).toEqual(['English voices (1)']);
    });
  });
});

describe('resolveDefaultVoice', () => {
  const loadingGerman = {
    models: [kokoro, { ...kartoffel, loaded: false }],
    voices: kokoroVoices,
  };

  it('keeps a saved voice that exists', () => {
    expect(resolveDefaultVoice(fullCatalog, true, 'kartoffel-nano:f02')).toEqual({
      ref: 'kartoffel-nano:f02',
    });
  });

  it("falls back to the model's default and names the missing voice", () => {
    expect(resolveDefaultVoice(fullCatalog, true, 'kartoffel-nano:x99')).toEqual({
      ref: 'kartoffel-nano:m10',
      missing: 'kartoffel-nano:x99',
    });
  });

  it('falls back to the first usable voice when the model has no default to offer', () => {
    expect(resolveDefaultVoice(fullCatalog, true, 'gone:x')).toEqual({
      ref: 'kokoro:af_alloy',
      missing: 'gone:x',
    });
    const reduced = { models: [kokoro], voices: kokoroVoices.slice(0, 3) };
    expect(resolveDefaultVoice(reduced, true, 'kokoro:af_heart').ref).toBe('kokoro:af_alloy');
    const cachedGermanFirst = {
      models: loadingGerman.models,
      voices: [...kartoffelVoices, ...kokoroVoices],
    };
    expect(resolveDefaultVoice(cachedGermanFirst, true, 'gone:x').ref).toBe('kokoro:af_alloy');
  });

  it('does not judge while offline, while the model loads, or before settings are read', () => {
    expect(resolveDefaultVoice(fullCatalog, false, 'gone:x')).toEqual({ ref: 'gone:x' });
    expect(resolveDefaultVoice(loadingGerman, true, 'kartoffel-nano:m10')).toEqual({
      ref: 'kartoffel-nano:m10',
    });
    expect(resolveDefaultVoice(fullCatalog, true, null)).toEqual({ ref: '' });
  });

  it('reports the voice as missing when there is no voice at all', () => {
    expect(resolveDefaultVoice({ models: [], voices: [] }, true, 'a:b')).toEqual({
      ref: 'a:b',
      missing: 'a:b',
    });
  });
});

describe('effectiveParams', () => {
  const defaults = { emotion: 'neutral', strength: 1 };

  it.each([
    ['nothing stored', undefined, defaults],
    ['valid values', { emotion: 'sad', strength: 0 }, { emotion: 'sad', strength: 0 }],
    ['an unknown option', { emotion: 'bored', strength: 0.5 }, { ...defaults, strength: 0.5 }],
    ['out of range', { emotion: 'happy', strength: 1.5 }, { emotion: 'happy', strength: 1 }],
    ['below range', { strength: -0.1 }, defaults],
    ['wrong types', { emotion: 1, strength: '0.5' }, defaults],
    ['not a number', { strength: NaN }, defaults],
    ['undeclared parameters', { pitch: 3 }, defaults],
  ])('%s', (_name, stored, expected) => {
    expect(effectiveParams(kartoffel, stored)).toEqual(expected);
  });

  it('is empty for a model without parameters, or no model', () => {
    expect(effectiveParams(kokoro, { emotion: 'sad' })).toEqual({});
    expect(effectiveParams(undefined)).toEqual({});
  });
});

describe('blends', () => {
  const WARM = { name: 'Warm', expression: 'af_heart*0.6+am_adam*0.4' };
  const BRITISH = { name: 'Brit', expression: 'bm_george*0.5+gone*0.5' };
  const REF = `kokoro:${WARM.expression}`;
  const catalog = withBlends(fullCatalog, [WARM, BRITISH]);
  const build = (input: Partial<SectionInput> = {}) =>
    buildSections({
      catalog,
      live: true,
      scope: 'all',
      gender: 'Any',
      query: '',
      favourites: [],
      recents: [],
      current: '',
      showAll: true,
      ...input,
    }).sections;
  const section = (sections: ReturnType<typeof build>, title: string) =>
    sections.find((s) => s.title === title)?.options.map((o) => o.voice.name);

  it('become voices with the language and gender of their first term', () => {
    expect(catalog.voices.slice(92)).toEqual([
      {
        id: WARM.expression,
        model: 'kokoro',
        name: 'Warm',
        language: 'en-US',
        languageName: 'American English',
        gender: 'Female',
        description: 'Heart 60 % · Adam 40 %',
      },
      expect.objectContaining({
        language: 'en-GB',
        gender: 'Male',
        description: 'George 50 % · gone 50 %',
      }),
    ]);
  });

  it('replaces the ones listed before, and skips duplicates and invalid ones', () => {
    const next = withBlends(catalog, [
      { ...WARM, name: 'New' },
      WARM,
      { name: 'Bad', expression: 'af_heart*0+am_adam' },
    ]);
    expect(next.voices.slice(92).map((x) => x.name)).toEqual(['New']);
    expect(withBlends(catalog, [])).toEqual(fullCatalog);
  });

  it('resolve like any voice, also as the default', () => {
    expect(resolveVoice(catalog, REF)).toMatchObject({ name: 'Warm', secondary: 'American' });
    expect(resolveDefaultVoice(catalog, true, REF)).toEqual({ ref: REF });
  });

  it('describes one that is not saved (any more)', () => {
    expect(resolveVoice(fullCatalog, REF)).toMatchObject({
      name: 'Heart 60 % · Adam 40 %',
      secondary: 'English',
      voice: undefined,
    });
    expect(resolveDefaultVoice(fullCatalog, true, REF)).toEqual({
      ref: 'kokoro:af_heart',
      missing: REF,
    });
    // Only Kokoro blends.
    expect(resolveVoice(fullCatalog, 'kartoffel-nano:m10+m11').name).toBe('m10+m11');
  });

  it('get a section of their own, and stay out of the model sections', () => {
    const all = build();
    expect(section(all, 'Blends')).toEqual(['Warm', 'Brit']);
    expect(section(all, 'English voices · Female')).not.toContain('Warm');
    expect(section(build({ gender: 'Male' }), 'Blends')).toEqual(['Brit']);
    expect(section(build({ scope: 'de' }), 'Blends')).toBeUndefined();
    const used = build({ favourites: [REF], recents: [REF] });
    expect(section(used, 'Favourites')).toEqual(['Warm']);
    expect(section(used, 'Recent')).toEqual(['Warm']);
  });

  it('are found by name and by the voices in them', () => {
    expect(build({ query: 'warm' }).map((s) => s.title)).toEqual([
      'German voices',
      'Blends',
    ]);
    expect(section(build({ query: 'adam' }), 'Blends')).toEqual(['Warm']);
  });

  it('are unavailable when the running server lacks one of their voices', () => {
    const broken = (live: boolean) =>
      build({ live })
        .find((s) => s.id === 'blends')!
        .options.map((o) => o.unavailable);
    expect(broken(true)).toEqual([false, true]);
    expect(broken(false)).toEqual([false, false]);
  });
});
