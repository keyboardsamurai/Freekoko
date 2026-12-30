import type { ModelInfo, VoiceInfo } from './types';
import type { VoiceCatalog } from './voiceCatalog';

/** Test data: the voices the app ships with, 18 Kokoro and 74 Kartoffel. */
const GRADE_A =
  'af_alloy af_bella af_heart af_nicole af_nova af_sarah af_sky am_adam am_michael bf_alice bm_daniel';

const kokoroVoice = (id: string): VoiceInfo => ({
  id,
  model: 'kokoro',
  name: id.charAt(3).toUpperCase() + id.slice(4),
  language: id.startsWith('a') ? 'en-US' : 'en-GB',
  languageName: id.startsWith('a') ? 'American English' : 'British English',
  gender: id.charAt(1) === 'f' ? 'Female' : 'Male',
  quality: GRADE_A.includes(id) ? 'A' : 'B',
});

const DESCRIPTIONS: Record<string, string> = {
  m10: 'Deep male',
  f01: 'Clear female',
  m22: 'Casual male',
  f29: 'Warm storyteller',
  m07: 'Male narrator',
  s01: 'News anchor',
};

const kartoffelVoice = (id: string): VoiceInfo => ({
  id,
  model: 'kartoffel-nano',
  name: `${{ f: 'Female', m: 'Male', s: 'Voice' }[id.charAt(0)]} ${id.slice(1)}`,
  language: 'de-DE',
  languageName: 'German',
  ...(id.startsWith('f') ? { gender: 'Female' as const } : {}),
  ...(id.startsWith('m') ? { gender: 'Male' as const } : {}),
  ...(DESCRIPTIONS[id] ? { description: DESCRIPTIONS[id], recommended: true } : {}),
});

export const kokoroVoices = (
  'af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river ' +
  'af_sarah af_sky am_adam am_echo am_michael bf_alice bf_emma bm_daniel bm_george'
)
  .split(' ')
  .map(kokoroVoice);

export const kartoffelVoices = (
  'f01 f02 f03 f04 f05 f06 f07 f11 f12 f13 f14 f15 f16 f18 f19 f20 f21 f24 f25 f26 f27 f28 ' +
  'f29 f30 f31 f32 m02 m03 m04 m06 m07 m08 m09 m10 m11 m12 m13 m14 m15 m16 m17 m20 m21 m22 ' +
  'm24 m25 m26 m27 m29 m30 m32 s01 s02 s03 s04 s05 s06 s07 s08 s09 s10 s11 s12 s13 s14 s15 ' +
  's16 s17 s18 s19 s20 s21 s22 s23'
)
  .split(' ')
  .map(kartoffelVoice);

export const kokoro: ModelInfo = {
  id: 'kokoro',
  name: 'Kokoro',
  sampleRate: 24000,
  defaultVoice: 'af_heart',
  params: [],
  loaded: true,
};

export const kartoffel: ModelInfo = {
  id: 'kartoffel-nano',
  name: 'Kartoffel TinyVoca Nano',
  sampleRate: 24000,
  defaultVoice: 'm10',
  params: [
    {
      id: 'emotion',
      label: 'Emotion',
      kind: 'enum',
      options: ['neutral', 'angry', 'happy', 'sad'],
      default: 'neutral',
    },
    { id: 'strength', label: 'Emotion strength', kind: 'number', min: 0, max: 1, step: 0.05, default: 1 },
  ],
  loaded: true,
};

export const fullCatalog: VoiceCatalog = {
  models: [kokoro, kartoffel],
  voices: [...kokoroVoices, ...kartoffelVoices],
};
