import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { isIpcError, listHistory, setSettings } from '../lib/ipc';
import type { AppSettings, IpcError, ParamValue, VoiceRef } from '../lib/types';
import { refOf, type GenderFilter, type LanguageScope, type VoiceCatalog } from '../lib/voiceCatalog';
import { isRecord, safeStorage } from './storage';

const MAX_RECENTS = 5;
/** What the main process stores before anyone has chosen a voice. */
const FACTORY_VOICE = makeVoiceRef(DEFAULT_MODEL, 'af_heart');
const GERMAN_VOICE = makeVoiceRef('kartoffel-nano', 'm10');

interface VoiceState {
  /** Mirror of the `defaultVoice` setting; null until it has been read. */
  defaultVoice: VoiceRef | null;
  /** A voice was chosen or used here, so the first-run rule is off. Settings
   * can't tell: the main process writes the factory voice on first launch. */
  voiceDecided: boolean;
  /** This is a first launch on a German system; see `loadDefaultVoice`. */
  firstGermanRun: boolean;
  /** In the order they were added. */
  favourites: VoiceRef[];
  /** Most recent first. */
  recents: VoiceRef[];
  /** Null until the first launch has settled it. */
  scope: LanguageScope | null;
  gender: GenderFilter;
  /** Stored values by model and parameter id; read via `effectiveParams`. */
  params: Record<string, Record<string, ParamValue>>;

  toggleFavourite: (ref: VoiceRef) => void;
  /** The voice was used to generate; a preview doesn't count. */
  markUsed: (ref: VoiceRef) => void;
  setScope: (scope: LanguageScope) => void;
  setGender: (gender: GenderFilter) => void;
  setParam: (modelId: string, paramId: string, value: ParamValue) => void;
}

const GENDERS: GenderFilter[] = ['Any', 'Female', 'Male', 'Other'];

const strings = (v: unknown, fallback: string[]): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : fallback;

const isParamValue = (v: unknown): v is ParamValue =>
  typeof v === 'string' || typeof v === 'number';

function readParams(saved: unknown): VoiceState['params'] {
  if (!isRecord(saved)) return {};
  return Object.fromEntries(
    Object.entries(saved)
      .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
      .map(([model, values]) => [
        model,
        Object.fromEntries(
          Object.entries(values).filter((e): e is [string, ParamValue] => isParamValue(e[1]))
        ),
      ])
  );
}

export const useVoiceStore = create<VoiceState>()(
  persist(
    (set) => ({
      defaultVoice: null,
      voiceDecided: false,
      firstGermanRun: false,
      favourites: [],
      recents: [],
      scope: null,
      gender: 'Any',
      params: {},

      toggleFavourite: (ref) =>
        set(({ favourites }) => ({
          favourites: favourites.includes(ref)
            ? favourites.filter((f) => f !== ref)
            : [...favourites, ref],
        })),
      markUsed: (ref) =>
        set(({ recents }) => ({
          recents: [ref, ...recents.filter((r) => r !== ref)].slice(0, MAX_RECENTS),
          voiceDecided: true,
        })),
      setScope: (scope) => set({ scope }),
      setGender: (gender) => set({ gender }),
      setParam: (modelId, paramId, value) =>
        set(({ params }) => ({
          params: { ...params, [modelId]: { ...params[modelId], [paramId]: value } },
        })),
    }),
    {
      name: 'freekoko.voices',
      storage:
        safeStorage<
          Pick<VoiceState, 'voiceDecided' | 'favourites' | 'recents' | 'scope' | 'gender' | 'params'>
        >(),
      partialize: ({ voiceDecided, favourites, recents, scope, gender, params }) => ({
        voiceDecided,
        favourites,
        recents,
        scope,
        gender,
        params,
      }),
      merge: (saved, current) => {
        if (!isRecord(saved)) return current;
        return {
          ...current,
          voiceDecided:
            typeof saved.voiceDecided === 'boolean' ? saved.voiceDecided : current.voiceDecided,
          favourites: strings(saved.favourites, current.favourites),
          recents: strings(saved.recents, current.recents),
          scope: typeof saved.scope === 'string' ? saved.scope : current.scope,
          gender: GENDERS.find((g) => g === saved.gender) ?? current.gender,
          params: readParams(saved.params),
        };
      },
    }
  )
);

/** Makes a voice the default everywhere. If saving fails, the choice still
 * holds until the app quits; the error is returned, never thrown. */
export async function saveDefaultVoice(
  ref: VoiceRef,
  more: Partial<AppSettings> = {}
): Promise<AppSettings | IpcError> {
  useVoiceStore.setState({ defaultVoice: ref, voiceDecided: true });
  try {
    return await setSettings({ defaultVoice: ref, ...more });
  } catch (err) {
    return { error: 'ipc_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

const mayBeFirstGermanRun = ({ defaultVoice, voiceDecided }: VoiceState) =>
  !voiceDecided && defaultVoice === FACTORY_VOICE && /^de(-|$)/i.test(navigator.language);

/** Takes over the setting as the main process has it. */
export const receiveDefaultVoice = (ref: VoiceRef) =>
  useVoiceStore.setState({ defaultVoice: ref });

/** At launch: takes over the setting and settles whether this is a first run. */
export async function loadDefaultVoice(ref: VoiceRef) {
  receiveDefaultVoice(ref);
  if (mayBeFirstGermanRun(useVoiceStore.getState())) {
    // Anyone with a recording has been using the factory voice, not just got it.
    const history = await listHistory({ limit: 1 });
    // Unknown; ask again at the next launch.
    if (isIpcError(history)) return;
    if (history.length) useVoiceStore.setState({ voiceDecided: true });
  }
  const state = useVoiceStore.getState();
  const firstGermanRun = mayBeFirstGermanRun(state);
  useVoiceStore.setState({ firstGermanRun });
  if (state.scope === null) state.setScope(firstGermanRun ? 'de' : 'all');
}

/** First run on a German system: switch to the German voice once it can speak.
 * Saving marks the voice as decided, so this happens only once. */
export function applyFirstRunVoice({ models, voices }: VoiceCatalog, live: boolean) {
  const state = useVoiceStore.getState();
  if (!live || !state.firstGermanRun || !mayBeFirstGermanRun(state)) return;
  const voice = voices.find((v) => refOf(v) === GERMAN_VOICE);
  if (voice && models.some((m) => m.id === voice.model && m.loaded)) {
    void saveDefaultVoice(GERMAN_VOICE);
  }
}
