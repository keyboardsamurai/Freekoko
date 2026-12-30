import { DEFAULT_MODEL, makeVoiceRef, parseVoiceRef } from '@shared/voiceRef';
import { describeBlend, parseBlend } from './blend';
import type { VoiceBlend } from '@shared/types';
import type { ModelInfo, ModelParam, ParamValue, VoiceInfo, VoiceRef } from './types';

export interface VoiceCatalog {
  models: ModelInfo[];
  voices: VoiceInfo[];
}

export const refOf = (v: VoiceInfo): VoiceRef => makeVoiceRef(v.model, v.id);

// --- Blends ------------------------------------------------------------

const blendTerms = (model: string, id: string) => (model === DEFAULT_MODEL ? parseBlend(id) : null);

/** No engine voice has a "+" in its id, so the id alone tells. */
export const isBlend = (v: VoiceInfo) => blendTerms(v.model, v.id) !== null;

/** The voices that can go into a blend. */
export const blendableVoices = (voices: VoiceInfo[]) =>
  voices.filter((v) => v.model === DEFAULT_MODEL && !isBlend(v));

/** The catalogue with exactly these blends at its end. A blend sounds like, and
 * so is listed as, the language of its first voice. */
export function withBlends({ models, voices }: VoiceCatalog, blends: VoiceBlend[]): VoiceCatalog {
  const own = voices.filter((v) => !isBlend(v));
  const parts = new Map(blendableVoices(own).map((v) => [v.id, v]));
  // Without voices the catalogue counts as empty; blends alone don't change that.
  if (!parts.size) return { models, voices: own };
  const added = new Map<string, VoiceInfo>();
  for (const { name, expression } of blends) {
    const terms = parseBlend(expression);
    if (!terms || added.has(expression)) continue;
    const first = parts.get(terms[0]!.id);
    added.set(expression, {
      id: expression,
      model: DEFAULT_MODEL,
      name,
      language: first?.language ?? 'en-US',
      languageName: first?.languageName ?? 'American English',
      ...(first?.gender ? { gender: first.gender } : {}),
      description: describeBlend(terms, (id) => parts.get(id)?.name ?? id),
    });
  }
  return { models, voices: [...own, ...added.values()] };
}

/** The blends a catalogue lists, as they are saved. */
export const blendsIn = ({ voices }: VoiceCatalog): VoiceBlend[] =>
  voices.filter(isBlend).map((v) => ({ name: v.name, expression: v.id }));

// --- Display -----------------------------------------------------------

const baseLanguage = (language: string) => language.split('-')[0]!.toLowerCase();

/** "American", "British", "German". */
export const accentOf = ({ language, languageName }: VoiceInfo): string =>
  languageName.replace(/ English$/, '') || language;

/** People know a model by what it speaks; its real name is only in About. */
const FAMILIES: Record<string, string> = { [DEFAULT_MODEL]: 'English', 'kartoffel-nano': 'German' };

/** "English": the short name of a model's voices, for "English voices". */
export const familyOf = (modelId: string, model?: ModelInfo): string =>
  FAMILIES[modelId] ?? model?.name ?? modelId;

const LANGUAGES: Record<string, string> = { [DEFAULT_MODEL]: 'en', 'kartoffel-nano': 'de' };

/** For the `lang` of a text that the voice speaks; also for a voice that the
 * catalogue doesn't know (yet). */
export const langOf = ({ voices }: VoiceCatalog, ref: VoiceRef): string | undefined =>
  voices.find((v) => refOf(v) === ref)?.language ?? LANGUAGES[parseVoiceRef(ref).model];

/** A language in its own words, to search for: "en" → "English", "de" → "Deutsch". */
function languageLabel(base: string): string {
  const name = new Intl.DisplayNames([base], { type: 'language' }).of(base) ?? base;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export interface ResolvedVoice {
  ref: VoiceRef;
  /** Undefined when the catalogue doesn't know the voice (or its model). */
  voice?: VoiceInfo;
  model?: ModelInfo;
  /** Voice name; when unknown, what a blend is made of, or the bare id. */
  name: string;
  /** See `familyOf`. */
  family: string;
  /** "American"; the family when the voice is unknown. */
  secondary: string;
}

/** Labels for a ref. Always renderable, also for voices that no longer exist. */
export function resolveVoice({ models, voices }: VoiceCatalog, ref: VoiceRef): ResolvedVoice {
  const id = parseVoiceRef(ref);
  const voice = voices.find((v) => v.model === id.model && v.id === id.voice);
  const model = models.find((m) => m.id === id.model);
  const family = familyOf(id.model, model);
  const nameOf = (voiceId: string) =>
    voices.find((v) => v.model === id.model && v.id === voiceId)?.name ?? voiceId;
  // A blend that was deleted or changed since.
  const terms = voice ? null : blendTerms(id.model, id.voice);
  return {
    ref,
    voice,
    model,
    name: terms ? describeBlend(terms, nameOf) : nameOf(id.voice),
    family,
    secondary: voice ? accentOf(voice) : family,
  };
}

// --- Order -------------------------------------------------------------

const byQuality = (a: VoiceInfo, b: VoiceInfo) =>
  (a.quality ?? 'Z').localeCompare(b.quality ?? 'Z');

/**
 * Orders by language, then quality A before B, then female before male, then
 * name; voices without quality or gender come last.
 */
export function sortVoices(voices: VoiceInfo[]): VoiceInfo[] {
  return [...voices].sort(
    (a, b) =>
      a.language.localeCompare(b.language) ||
      byQuality(a, b) ||
      (a.gender ?? 'Z').localeCompare(b.gender ?? 'Z') ||
      a.name.localeCompare(b.name)
  );
}

/** Groups voices by language, in `sortVoices` order. */
export function groupVoices(
  voices: VoiceInfo[]
): { language: string; languageName: string; voices: VoiceInfo[] }[] {
  return [...groupBy(sortVoices(voices), (v) => v.language)].map(([language, list]) => ({
    language,
    languageName: list[0]!.languageName || language,
    voices: list,
  }));
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

// --- Filters -----------------------------------------------------------

/** 'all' or a base language such as 'en'. */
export type LanguageScope = string;
export type GenderFilter = 'Any' | 'Female' | 'Male' | 'Other';

export function languageScopes({ voices }: VoiceCatalog): { id: LanguageScope; label: string }[] {
  const bases = new Set(voices.map((v) => baseLanguage(v.language)));
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  return [
    { id: 'all', label: 'All' },
    ...[...bases].map((id) => ({ id, label: names.of(id) ?? id })),
  ];
}

const inScope = (scope: LanguageScope) => (v: VoiceInfo) =>
  scope === 'all' || baseLanguage(v.language) === scope;

const hasGender = (gender: GenderFilter) => (v: VoiceInfo) =>
  gender === 'Any' || (v.gender ?? 'Other') === gender;

/**
 * The filters to show and apply. A remembered choice the catalogue doesn't
 * offer (German before the German model has loaded) counts as no filter.
 */
export function resolveFilters(
  catalog: VoiceCatalog,
  wanted: { scope: LanguageScope | null; gender: GenderFilter }
) {
  const scopes = languageScopes(catalog);
  const scope = scopes.find((s) => s.id === wanted.scope)?.id ?? 'all';
  const genders: GenderFilter[] = ['Any', 'Female', 'Male'];
  if (catalog.voices.some((v) => inScope(scope)(v) && !v.gender)) genders.push('Other');
  const gender = genders.includes(wanted.gender) ? wanted.gender : 'Any';
  return { scopes, scope, genders, gender };
}

/** The remembered filters, less those that would hide the current voice: opening
 * the picker and pressing Return must not change it. */
export function filtersFor(
  { voices }: VoiceCatalog,
  current: VoiceRef,
  wanted: { scope: LanguageScope | null; gender: GenderFilter }
) {
  const voice = voices.find((v) => refOf(v) === current);
  if (!voice) return wanted;
  return {
    // Also a scope that isn't on offer yet: its voices may arrive any moment.
    scope: inScope(wanted.scope ?? 'all')(voice) ? wanted.scope : 'all',
    gender: hasGender(wanted.gender)(voice) ? wanted.gender : ('Any' as const),
  };
}

// --- Popover sections --------------------------------------------------

export interface VoiceOption {
  /** Unique in the list; a voice can appear in several sections. */
  key: string;
  /** Position in `options`. */
  index: number;
  ref: VoiceRef;
  voice: VoiceInfo;
  /** Text after the name; may be empty. */
  detail: string;
  /** The model is still loading: show the voice disabled. */
  loading: boolean;
  /** A blend with a voice the running server doesn't have: also disabled. */
  unavailable: boolean;
}

export interface VoiceSection {
  id: string;
  title: string;
  /** Set on the per-model sections, blends and search results. */
  count?: number;
  options: VoiceOption[];
}

export interface SectionInput {
  catalog: VoiceCatalog;
  /** Whether the catalogue comes from the running server. */
  live: boolean;
  scope: LanguageScope | null;
  gender: GenderFilter;
  query: string;
  favourites: VoiceRef[];
  recents: VoiceRef[];
  /** The voice in use; never left out by `showAll`. */
  current: VoiceRef;
  /** List a model with recommended voices in full, not only those. */
  showAll: boolean;
}

/** Whether `query` is in the text, at the start of a word: "male" is not in "female". */
function hasWordStart(text: string, query: string): boolean {
  for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]!)) return true;
  }
  return false;
}

/** Sections in display order, and all their options for keyboard navigation. */
export function buildSections(input: SectionInput): {
  sections: VoiceSection[];
  options: VoiceOption[];
  /** Models of which only the recommended voices are listed. */
  collapsed: { family: string; count: number }[];
} {
  const { catalog, live } = input;
  const { scope, gender } = resolveFilters(catalog, input);
  const ofGender = catalog.voices.filter(hasGender(gender));
  const visible = ofGender.filter(inScope(scope));
  const modelById = new Map(catalog.models.map((m) => [m.id, m]));
  const family = (id: string) => familyOf(id, modelById.get(id));

  const sections: VoiceSection[] = [];
  const options: VoiceOption[] = [];
  const collapsed: { family: string; count: number }[] = [];
  const known = new Set(blendableVoices(catalog.voices).map((v) => v.id));
  const isBroken = (v: VoiceInfo) =>
    !!blendTerms(v.model, v.id)?.some((term) => !known.has(term.id));
  const add = (
    id: string,
    title: string,
    voices: VoiceInfo[],
    detail: (v: VoiceInfo) => string,
    counted = false
  ) => {
    if (!voices.length) return;
    const own = voices.map((voice, i) => ({
      key: `${id}/${refOf(voice)}`,
      index: options.length + i,
      ref: refOf(voice),
      voice,
      detail: detail(voice),
      loading: live && modelById.get(voice.model)?.loaded === false,
      unavailable: live && isBroken(voice),
    }));
    options.push(...own);
    sections.push({ id, title, options: own, ...(counted ? { count: own.length } : {}) });
  };

  const fullDetail = (v: VoiceInfo) =>
    [accentOf(v), v.description ?? v.gender].filter(Boolean).join(' · ');
  const modelIds = (voices: VoiceInfo[]) => [
    ...new Set([...modelById.keys(), ...voices.map((v) => v.model)]),
  ];
  const inGroup = (voices: VoiceInfo[]) => sortVoices(voices).sort(byQuality);

  const query = input.query.trim().toLowerCase();
  // A search spans all languages.
  if (query) {
    const matches = (v: VoiceInfo) =>
      [
        v.name,
        v.id,
        v.description,
        v.language,
        v.languageName,
        languageLabel(baseLanguage(v.language)),
        v.gender,
        `${family(v.model)} voices`,
        v.model,
        modelById.get(v.model)?.name,
      ].some((field) => field && hasWordStart(field.toLowerCase(), query));
    const found = ofGender.filter(matches);
    for (const id of modelIds(found)) {
      const voices = found.filter((v) => v.model === id && !isBlend(v));
      add(`results/${id}`, `${family(id)} voices`, inGroup(voices), fullDetail, true);
    }
    add('results/blends', 'Blends', found.filter(isBlend), fullDetail, true);
    return { sections, options, collapsed };
  }

  const byRef = new Map(visible.map((v) => [refOf(v), v]));
  const pick = (refs: VoiceRef[]) => refs.flatMap((ref) => byRef.get(ref) ?? []);
  add('favourites', 'Favourites', pick(input.favourites), fullDetail);
  add('recent', 'Recent', pick(input.recents), fullDetail);

  add('blends', 'Blends', visible.filter(isBlend), (v) => v.description ?? '', true);

  const isRecommended = (v: VoiceInfo) => !!v.recommended;
  for (const id of modelIds(visible)) {
    add(
      `recommended/${id}`,
      `${family(id)} voices · Recommended`,
      visible.filter((v) => v.model === id && isRecommended(v)),
      (v) => v.description ?? ''
    );
  }

  const current = byRef.get(input.current);
  for (const id of modelIds(visible)) {
    const voices = visible.filter((v) => v.model === id && !isBlend(v));
    const hidesCurrent = current?.model === id && !isRecommended(current);
    if (!input.showAll && !hidesCurrent && voices.some(isRecommended)) {
      if (!voices.every(isRecommended)) collapsed.push({ family: family(id), count: voices.length });
      continue;
    }
    const mixed = new Set(voices.map((v) => v.language)).size > 1;
    for (const g of ['Female', 'Male', 'Other']) {
      add(
        `all/${id}/${g}`,
        `${family(id)} voices · ${g}`,
        inGroup(voices.filter((v) => (v.gender ?? 'Other') === g)),
        (v) => [mixed && accentOf(v), v.description].filter(Boolean).join(' · '),
        true
      );
    }
  }
  return { sections, options, collapsed };
}

// --- Default voice -----------------------------------------------------

export interface DefaultVoice {
  /** The voice to use; '' until the setting has been read. */
  ref: VoiceRef;
  /** The saved voice, when `ref` replaces it or nothing can. */
  missing?: VoiceRef;
}

/**
 * The saved voice, unless the running server shows that it doesn't exist. A
 * cached catalogue, or a model that is still loading, proves nothing.
 */
export function resolveDefaultVoice(
  { models, voices }: VoiceCatalog,
  live: boolean,
  saved: VoiceRef | null
): DefaultVoice {
  const ref = saved ?? '';
  const model = models.find((m) => m.id === parseVoiceRef(ref).model);
  if (!saved || !live || model?.loaded === false || voices.some((v) => refOf(v) === ref)) {
    return { ref };
  }
  const usable = voices.filter((v) => models.find((m) => m.id === v.model)?.loaded !== false);
  const fallback =
    usable.find((v) => v.model === model?.id && v.id === model.defaultVoice) ?? usable[0];
  return { ref: fallback ? refOf(fallback) : ref, missing: ref };
}

// --- Model parameters --------------------------------------------------

function isValidParam(param: ModelParam, value: unknown): value is ParamValue {
  if (param.kind === 'enum') return typeof value === 'string' && !!param.options?.includes(value);
  return (
    typeof value === 'number' &&
    value >= (param.min ?? -Infinity) &&
    value <= (param.max ?? Infinity)
  );
}

/** A value for each of the model's parameters: the stored one if it is still
 * valid, else the default. Stored values the model doesn't declare are dropped. */
export function effectiveParams(
  model: ModelInfo | undefined,
  stored: Record<string, ParamValue> = {}
): Record<string, ParamValue> {
  return Object.fromEntries(
    (model?.params ?? []).map((p) => {
      const value = stored[p.id];
      return [p.id, isValidParam(p, value) ? value : p.default];
    })
  );
}
