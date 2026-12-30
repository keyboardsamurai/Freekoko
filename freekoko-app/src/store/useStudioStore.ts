import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';
import type { AppSettings, Pronunciation } from '@shared/types';
import { friendlyError } from '../lib/errors';
import { generateTTS, getAllSettings, isIpcError, onSettingsChanged } from '../lib/ipc';
import {
  DEFAULT_SPEAKER,
  isStale,
  MAX_BLOCK_CHARS,
  MAX_BLOCKS,
  MAX_NAME_CHARS,
  planBlock,
  resolveScriptVoice,
  speakersOf,
  type CastEntry,
  type StudioBlock,
  type StudioContext,
} from '../lib/studio';
import type { ParamValue, VoiceRef } from '../lib/types';
import { debouncedStorage, isRecord } from './storage';
import { useCatalogStore } from './useCatalogStore';
import { useHistoryStore } from './useHistoryStore';
import { useVoiceStore } from './useVoiceStore';

export const MAX_GAP_MS = 5000;
const DEFAULT_GAP_MS = 300;
/** Speakers that left the script keep their voice, but not without end. */
const MAX_CAST = 500;
const SAVE_DELAY_MS = 300;

/** What the `defaultSpeed` setting allows. */
const isSpeed = (v: unknown): v is number => typeof v === 'number' && v >= 0.5 && v <= 2;

type Saved = Pick<StudioState, 'blocks' | 'cast' | 'speed' | 'defaultVoice' | 'gapMs'>;

interface StudioState {
  blocks: StudioBlock[];
  /** Voices the user chose; any other speaker has the script's default voice. */
  cast: CastEntry[];
  /** The script's own speed and default voice, taken from the app's defaults when
   * it is created: those change with every use of Generate, and a script must
   * not. Null until the defaults are known. */
  speed: number | null;
  defaultVoice: VoiceRef | null;
  /** Silence between blocks in an export. */
  gapMs: number;

  // --- Not saved
  /** Mirrors of the settings; null until they have been read. */
  appSpeed: number | null;
  pronunciations: Pronunciation[] | null;
  /** The last save failed: the disk quota is used up. */
  unsaved: boolean;
  running: boolean;
  /** Stop was pressed; the current block still finishes. */
  stopping: boolean;
  currentBlockId: string | null;
  /** Blocks of this run that are over, and all of them. */
  progress: { done: number; total: number };
  /** Why a block could not be generated, as a sentence, by block id. */
  errors: Record<string, string>;
  /** Why the whole run ended early. */
  runError: string | null;
  /** How the last run ended, as a sentence; the shell announces it. */
  outcome: string;

  /** Replaces the script; the cast stays for the next one. */
  setScript: (blocks: { speaker: string; text: string }[]) => void;
  /** Adds a block at the end and returns its id; null when the script is full. */
  addBlock: () => string | null;
  updateBlock: (id: string, patch: Partial<Pick<StudioBlock, 'speaker' | 'text'>>) => void;
  setParam: (id: string, param: string, value: ParamValue) => void;
  moveBlock: (id: string, by: -1 | 1) => void;
  removeBlock: (id: string) => void;
  /** Null goes back to the default voice. */
  setVoice: (name: string, voice: VoiceRef | null) => void;
  setDefaultVoice: (voice: VoiceRef) => void;
  setSpeed: (speed: number) => void;
  setGap: (ms: number) => void;
  /** Generates every block that needs it, in order. */
  generateAll: () => Promise<void>;
  /** Generates one block, even if its recording is up to date. */
  regenerate: (id: string) => Promise<void>;
  stop: () => void;
}

const clampGap = (ms: number) => Math.round(Math.min(MAX_GAP_MS, Math.max(0, ms)));

// --- Reading what was saved --------------------------------------------------

const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function readBlock(v: Record<string, unknown>): StudioBlock | null {
  if (!isText(v.id) || typeof v.speaker !== 'string' || typeof v.text !== 'string') return null;
  const block: StudioBlock = {
    id: v.id,
    speaker: v.speaker.slice(0, MAX_NAME_CHARS),
    text: v.text.slice(0, MAX_BLOCK_CHARS),
  };
  if (isRecord(v.params)) {
    block.params = Object.fromEntries(
      Object.entries(v.params).filter(
        (e): e is [string, ParamValue] => typeof e[1] === 'string' || Number.isFinite(e[1])
      )
    );
  }
  const { audio } = v;
  if (isRecord(audio) && isText(audio.itemId) && isText(audio.key)) {
    block.audio = { itemId: audio.itemId, key: audio.key };
  }
  return block;
}

const uniqueBy = <T>(items: T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

function readSaved(saved: unknown): Saved {
  const v = isRecord(saved) ? saved : {};
  return {
    blocks: uniqueBy(
      list(v.blocks).flatMap((b) => readBlock(b) ?? []),
      (b) => b.id
    ).slice(0, MAX_BLOCKS),
    cast: uniqueBy(
      list(v.cast).flatMap(({ name, voice }) =>
        isText(name) && name.trim() && isText(voice) ? { name: name.trim(), voice } : []
      ),
      (c) => c.name
    ).slice(-MAX_CAST),
    speed: isSpeed(v.speed) ? v.speed : null,
    defaultVoice: isText(v.defaultVoice) ? v.defaultVoice : null,
    gapMs:
      typeof v.gapMs === 'number' && Number.isFinite(v.gapMs) ? clampGap(v.gapMs) : DEFAULT_GAP_MS,
  };
}

/** `storage.ts` only logs a failed write. A script is work that can't be redone
 * by clicking, so read it back and let the view say so. */
function checkedStorage(): PersistStorage<Saved> {
  const storage = debouncedStorage<Saved>(SAVE_DELAY_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    ...storage,
    setItem: (name, value) => {
      void storage.setItem(name, value);
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const saved = await storage.getItem(name);
        const unsaved = JSON.stringify(saved?.state) !== JSON.stringify(value.state);
        // Setting state saves again, so only when it changes.
        if (unsaved !== useStudioStore.getState().unsaved) useStudioStore.setState({ unsaved });
      }, SAVE_DELAY_MS + 100);
    },
  };
}

// --- The store -----------------------------------------------------------------

/** What decides how blocks sound right now; null until it is all known. */
export function studioContext(
  {
    cast,
    speed,
    defaultVoice: chosen,
    pronunciations,
  }: Pick<StudioState, 'cast' | 'speed' | 'defaultVoice' | 'pronunciations'>,
  { catalog, live }: Pick<ReturnType<typeof useCatalogStore.getState>, 'catalog' | 'live'>
): StudioContext | null {
  const defaultVoice = resolveScriptVoice(catalog, live, chosen).ref;
  return defaultVoice && speed !== null && pronunciations !== null
    ? { cast, catalog, defaultVoice, speed, pronunciations }
    : null;
}

const currentContext = () => studioContext(useStudioStore.getState(), useCatalogStore.getState());

const blocksText = (n: number) => `${n} ${n === 1 ? 'block' : 'blocks'}`;

/** What the shell says about a run: that it started, and how it ended. */
export const studioAnnouncement = ({
  running,
  progress,
  outcome,
}: Pick<StudioState, 'running' | 'progress' | 'outcome'>): string =>
  running ? `Generating ${blocksText(progress.total)}` : outcome;

const without = (errors: Record<string, string>, id: string) => {
  if (!(id in errors)) return errors;
  const { [id]: _gone, ...rest } = errors;
  return rest;
};

export const useStudioStore = create<StudioState>()(
  persist(
    (set, get) => {
      /** Changes one block; every other keeps its identity, so its row doesn't render. */
      const patch = (id: string, change: (block: StudioBlock) => StudioBlock) =>
        set(({ blocks }) => ({ blocks: blocks.map((b) => (b.id === id ? change(b) : b)) }));
      /** An edit by the user: an old failure says nothing about the new block. */
      const edit = (id: string, change: (block: StudioBlock) => StudioBlock) => {
        patch(id, change);
        set(({ errors }) => ({ errors: without(errors, id) }));
      };

      /** One run at a time. Lives here, so leaving the view doesn't end it. */
      const run = async (ids: string[]) => {
        if (get().running || ids.length === 0) return;
        set({
          running: true,
          stopping: false,
          runError: null,
          outcome: '',
          progress: { done: 0, total: ids.length },
        });
        let generated = 0;
        let failed = 0;
        try {
          for (const [done, id] of ids.entries()) {
            if (get().stopping) break;
            // Read again each time: the script can be edited during a run.
            const block = get().blocks.find((b) => b.id === id);
            const context = currentContext();
            set({ progress: { done, total: ids.length } });
            if (!context || !block?.text.trim()) continue;
            set(({ errors }) => ({ currentBlockId: id, errors: without(errors, id) }));

            const { voice, key, request } = planBlock(block, context);
            const res = await generateTTS(request);
            if (!isIpcError(res)) {
              // Only streams report `tts:done`, so the shell doesn't add this one.
              useHistoryStore.getState().add(res.item);
              useVoiceStore.getState().markUsed(voice);
              patch(id, (b) => ({ ...b, audio: { itemId: res.item.id, key } }));
              generated++;
            } else if (res.error === 'server_not_running') {
              set({ runError: `Generation stopped. ${friendlyError(res.error)}` });
              break;
            } else if (get().blocks.some((b) => b.id === id)) {
              const message = friendlyError(res.error, request.model);
              set(({ errors }) => ({ errors: { ...errors, [id]: message } }));
              failed++;
            }
          }
        } finally {
          const { runError, stopping } = get();
          set({
            running: false,
            stopping: false,
            currentBlockId: null,
            outcome:
              runError ??
              `${stopping ? 'Stopped. ' : ''}${blocksText(generated)} generated${failed ? `, ${failed} failed` : ''}`,
          });
        }
      };

      /** For a script that is being created. */
      const appDefaults = () => ({
        speed: get().appSpeed,
        defaultVoice: useVoiceStore.getState().defaultVoice,
      });

      return {
        blocks: [],
        cast: [],
        speed: null,
        defaultVoice: null,
        gapMs: DEFAULT_GAP_MS,
        appSpeed: null,
        pronunciations: null,
        unsaved: false,
        running: false,
        stopping: false,
        currentBlockId: null,
        progress: { done: 0, total: 0 },
        errors: {},
        runError: null,
        outcome: '',

        setScript: (blocks) =>
          set({
            ...appDefaults(),
            blocks: blocks
              .slice(0, MAX_BLOCKS)
              .map(({ speaker, text }) => ({ id: crypto.randomUUID(), speaker, text })),
            errors: {},
            runError: null,
          }),
        addBlock: () => {
          const { blocks } = get();
          if (blocks.length >= MAX_BLOCKS) return null;
          const id = crypto.randomUUID();
          const speaker = blocks.at(-1)?.speaker ?? DEFAULT_SPEAKER;
          set({
            ...(blocks.length === 0 && appDefaults()),
            blocks: [...blocks, { id, speaker, text: '' }],
          });
          return id;
        },
        updateBlock: (id, { speaker, text }) =>
          edit(id, (b) => ({
            ...b,
            speaker: (speaker ?? b.speaker).slice(0, MAX_NAME_CHARS),
            text: (text ?? b.text).slice(0, MAX_BLOCK_CHARS),
          })),
        setParam: (id, param, value) =>
          edit(id, (b) => ({ ...b, params: { ...b.params, [param]: value } })),
        moveBlock: (id, by) => {
          const blocks = [...get().blocks];
          const from = blocks.findIndex((b) => b.id === id);
          const to = from + by;
          if (from < 0 || to < 0 || to >= blocks.length) return;
          [blocks[from], blocks[to]] = [blocks[to]!, blocks[from]!];
          set({ blocks });
        },
        removeBlock: (id) =>
          set(({ blocks, errors }) => ({
            blocks: blocks.filter((b) => b.id !== id),
            errors: without(errors, id),
          })),
        setVoice: (name, voice) =>
          set(({ cast, blocks, errors }) => {
            const others = cast.filter((c) => c.name !== name);
            const mine = blocks.filter((b) => b.speaker.trim() === name);
            return {
              cast: voice ? [...others, { name, voice }].slice(-MAX_CAST) : others,
              errors: mine.reduce((left, b) => without(left, b.id), errors),
            };
          }),
        setDefaultVoice: (defaultVoice) =>
          set(({ cast, blocks, errors }) => ({
            defaultVoice,
            errors: blocks
              .filter((b) => !cast.some((c) => c.name === b.speaker.trim()))
              .reduce((left, b) => without(left, b.id), errors),
          })),
        setSpeed: (speed) => {
          if (isSpeed(speed)) set({ speed });
        },
        setGap: (ms) => {
          if (Number.isFinite(ms)) set({ gapMs: clampGap(ms) });
        },

        generateAll: async () => {
          const context = currentContext();
          if (!context || !useHistoryStore.getState().loaded) return;
          const ids = new Set(useHistoryStore.getState().items.map((i) => i.id));
          await run(
            get()
              .blocks.filter((b) => b.text.trim() && isStale(b, planBlock(b, context).key, ids))
              .map((b) => b.id)
          );
        },
        regenerate: async (id) => {
          if (currentContext()) await run([id]);
        },
        stop: () => {
          if (get().running) set({ stopping: true });
        },
      };
    },
    {
      name: 'freekoko.studio',
      storage: checkedStorage(),
      partialize: ({ blocks, cast, speed, defaultVoice, gapMs }) => ({
        blocks,
        cast,
        speed,
        defaultVoice,
        gapMs,
      }),
      merge: (saved, current) => ({ ...current, ...readSaved(saved) }),
    }
  )
);

/** Every speaker the user has named or cast. */
export const knownSpeakers = (blocks: StudioBlock[], cast: CastEntry[]): string[] => [
  ...new Set([...speakersOf(blocks), ...cast.map((c) => c.name)]),
];

/** Feeds the settings and the history into the store. The view calls it once. */
export function followStudioInputs(): () => void {
  // Without it, every block would look not generated.
  void useHistoryStore.getState().loadHistory();
  getAllSettings()
    .catch((): Partial<AppSettings> => ({}))
    .then(({ defaultSpeed = 1, defaultVoice = null, pronunciations = [] }) =>
      useStudioStore.setState((s) => {
        // A change that arrived in the meantime is newer.
        const appSpeed = s.appSpeed ?? defaultSpeed;
        return {
          appSpeed,
          pronunciations: s.pronunciations ?? pronunciations,
          // A script created before now, or saved before it had its own.
          speed: s.speed ?? appSpeed,
          defaultVoice:
            s.defaultVoice ?? useVoiceStore.getState().defaultVoice ?? defaultVoice,
        };
      })
    );
  return onSettingsChanged(({ defaultSpeed, pronunciations }) =>
    useStudioStore.setState({ appSpeed: defaultSpeed, pronunciations })
  );
}
