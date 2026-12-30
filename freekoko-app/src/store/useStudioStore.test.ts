import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { friendlyError } from '../lib/errors';
import type { HistoryItem, ServerStatus, TtsRequest } from '../lib/types';
import { fullCatalog } from '../lib/voiceCatalog.fixture';
import { useAppStore } from './useAppStore';
import { useCatalogStore } from './useCatalogStore';
import { useHistoryStore } from './useHistoryStore';
import { followStudioInputs, studioAnnouncement, useStudioStore } from './useStudioStore';
import { useVoiceStore } from './useVoiceStore';

const generate = vi.fn();
const listHistory = vi.fn();
let made = 0;
let changeSettings: (s: unknown) => void;

const item = (id: string, text = id): HistoryItem => ({
  id,
  createdAt: '2026-04-15T00:00:00Z',
  text,
  voice: 'af_heart',
  speed: 1,
  sampleCount: 24000,
  durationMs: 1000,
  wavFilename: `${id}.wav`,
  previewText: text,
});
const ok = async (req: TtsRequest) => ({
  ok: true,
  item: item(`item-${++made}`, req.text),
  wavPath: '/x.wav',
});

const studio = () => useStudioStore.getState();
const texts = () => generate.mock.calls.map(([req]) => req.text);
const script = (...lines: string[]) =>
  studio().setScript(lines.map((text) => ({ speaker: 'Anna', text })));

beforeEach(() => {
  localStorage.clear();
  made = 0;
  generate.mockReset().mockImplementation(ok);
  listHistory.mockReset().mockResolvedValue([]);
  useStudioStore.setState({
    ...useStudioStore.getInitialState(),
    appSpeed: 1,
    pronunciations: [],
  });
  useHistoryStore.setState({ ...useHistoryStore.getInitialState(), loaded: true });
  useCatalogStore.setState({ catalog: fullCatalog, live: true });
  useVoiceStore.setState({ ...useVoiceStore.getInitialState(), defaultVoice: 'kokoro:af_heart' });
  window.electronAPI = {
    tts: { generate },
    history: { list: listHistory },
    settings: { getAll: async () => ({ defaultSpeed: 1.5 }) },
    onSettingsChanged: (cb: typeof changeSettings) => {
      changeSettings = cb;
      return () => undefined;
    },
  } as unknown as Window['electronAPI'];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('generateAll', () => {
  it('generates the blocks in order and keeps each as a recording', async () => {
    script('One', ' ', 'Two');
    studio().setVoice('Anna', 'kartoffel-nano:f01');
    await studio().generateAll();
    expect(texts()).toEqual(['One', 'Two']);
    expect(generate.mock.calls[0]![0]).toEqual({
      text: 'One',
      model: 'kartoffel-nano',
      voice: 'f01',
      speed: 1,
      params: {},
    });
    expect(studio().blocks.map((b) => b.audio?.itemId)).toEqual(['item-1', undefined, 'item-2']);
    expect(useHistoryStore.getState().items.map((i) => i.id)).toEqual(['item-2', 'item-1']);
    expect(studio()).toMatchObject({ running: false, currentBlockId: null });
  });

  it('skips fresh blocks; does changed ones and those whose recording is gone', async () => {
    script('One', 'Two', 'Three');
    await studio().generateAll();
    generate.mockClear();
    await studio().generateAll();
    expect(generate).not.toHaveBeenCalled();

    studio().updateBlock(studio().blocks[1]!.id, { text: 'Two!' });
    useHistoryStore.setState((s) => ({ items: s.items.filter((i) => i.id !== 'item-3') }));
    await studio().generateAll();
    expect(texts()).toEqual(['Two!', 'Three']);

    generate.mockClear();
    studio().setSpeed(1.3);
    await studio().generateAll();
    expect(texts()).toEqual(['One', 'Two!', 'Three']);
  });

  it('goes on after a failed block and says why it failed', async () => {
    script('One', 'Two', 'Three');
    generate.mockImplementationOnce(async () => ({ error: 'timeout' }));
    await studio().generateAll();
    const [one, two, three] = studio().blocks;
    expect(studio().errors).toEqual({ [one!.id]: friendlyError('timeout') });
    expect([one, two, three].map((b) => !!b!.audio)).toEqual([false, true, true]);
    studio().updateBlock(one!.id, { text: 'Uno' });
    expect(studio().errors).toEqual({});
  });

  describe('without the server', () => {
    const status = (state: ServerStatus['state'], gaveUp?: boolean) =>
      useAppStore.setState({ status: { state, port: 5002, gaveUp } });
    const LOST = { error: 'tts_failed' };
    beforeEach(() => {
      vi.useFakeTimers();
      status('running');
    });

    it('goes on by itself with the same block once it is back', async () => {
      script('One', 'Two', 'Three');
      generate.mockImplementationOnce(ok).mockImplementationOnce(async () => {
        status('crashed');
        return LOST;
      });
      const run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(3000);
      expect(studio()).toMatchObject({ running: true, waiting: true, currentBlockId: null });
      expect(texts()).toEqual(['One', 'Two']);
      status('running');
      await vi.advanceTimersByTimeAsync(300);
      await run;
      expect(texts()).toEqual(['One', 'Two', 'Two', 'Three']);
      expect(studio()).toMatchObject({
        errors: {},
        runError: null,
        runFailed: false,
        waiting: false,
        outcome: '3 blocks generated',
      });
    });

    it('waits for the German voices, too, which load after a restart', async () => {
      script('One');
      generate
        .mockResolvedValueOnce(LOST)
        .mockResolvedValueOnce({ error: 'model_not_loaded' });
      const run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(7000);
      await run;
      expect(studio()).toMatchObject({ errors: {}, outcome: '1 block generated' });
    });

    it.each([
      ['the user stops it', 'idle' as const, undefined],
      ['it keeps quitting', 'crashed' as const, true],
    ])('ends with a message that stays when %s', async (_, state, gaveUp) => {
      script('One', 'Two', 'Three');
      generate.mockImplementationOnce(ok).mockImplementation(async () => {
        status(state, gaveUp);
        return { error: 'server_not_running' };
      });
      const run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(1500);
      await run;
      expect(texts()).toEqual(['One', 'Two']);
      expect(studio().runError).toMatch(/^Generation stopped .* Click Generate All to continue\.$/);
      expect(studio()).toMatchObject({ errors: {}, running: false, runFailed: true });
    });

    it('survives a restart by the user, which passes through "idle"', async () => {
      script('One');
      generate.mockImplementationOnce(async () => {
        status('idle');
        return LOST;
      });
      const run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(500);
      status('starting');
      await vi.advanceTimersByTimeAsync(5000);
      status('running');
      await vi.advanceTimersByTimeAsync(300);
      await run;
      expect(studio()).toMatchObject({ runError: null, outcome: '1 block generated' });
    });

    it('gives up on a block that loses it each time, and ends if the next does, too', async () => {
      script('One', 'Two', 'Three');
      generate.mockImplementation(async (req) => (req.text === 'One' ? LOST : ok(req)));
      let run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(25_000);
      await run;
      expect(texts()).toEqual(['One', 'One', 'One', 'One', 'Two', 'Three']);
      expect(studio().errors).toEqual({
        [studio().blocks[0]!.id]: expect.stringMatching(/^This block failed several times\./),
      });

      script('One', 'Two', 'Three');
      generate.mockReset().mockResolvedValue(LOST);
      run = studio().generateAll();
      await vi.advanceTimersByTimeAsync(60_000);
      await run;
      expect(generate).toHaveBeenCalledTimes(8);
      expect(studio().runError).not.toBeNull();
    });
  });

  it('stops between blocks and keeps the one it was on', async () => {
    script('One', 'Two');
    let finish!: () => void;
    generate.mockImplementationOnce(
      (req) => new Promise((resolve) => (finish = () => resolve(ok(req))))
    );
    const run = studio().generateAll();
    expect(studio()).toMatchObject({ running: true, currentBlockId: studio().blocks[0]!.id });
    studio().stop();
    expect(studio()).toMatchObject({ running: true, stopping: true });
    finish();
    await run;
    expect(texts()).toEqual(['One']);
    expect(studio().blocks[0]!.audio?.itemId).toBe('item-1');
    expect(studio()).toMatchObject({ running: false, stopping: false });
  });

  it('runs once at a time', async () => {
    script('One', 'Two');
    await Promise.all([
      studio().generateAll(),
      studio().generateAll(),
      studio().regenerate(studio().blocks[1]!.id),
    ]);
    expect(texts()).toEqual(['One', 'Two']);
  });

  it('leaves a block changed when it was edited or removed meanwhile', async () => {
    script('One', 'Two');
    const [one, two] = studio().blocks;
    generate.mockImplementationOnce(async (req) => {
      studio().updateBlock(one!.id, { text: 'Uno' });
      studio().removeBlock(two!.id);
      return ok(req);
    });
    await studio().generateAll();
    expect(texts()).toEqual(['One']);
    await studio().generateAll();
    expect(texts()).toEqual(['One', 'Uno']);
  });

  it('waits until the recordings are known', async () => {
    useStudioStore.setState({ appSpeed: null, pronunciations: null });
    useHistoryStore.setState({ loaded: false });
    script('One');
    await studio().generateAll();
    expect(generate).not.toHaveBeenCalled();
    followStudioInputs();
    await vi.waitFor(() => expect(studio()).toMatchObject({ speed: 1.5, pronunciations: [] }));
    await studio().generateAll();
    expect(generate.mock.calls[0]![0].speed).toBe(1.5);
  });

  it('does not take a failed history for an empty one', async () => {
    useHistoryStore.setState({ loaded: false });
    listHistory.mockResolvedValue({ error: 'ipc_failed' });
    followStudioInputs();
    await vi.waitFor(() => expect(useHistoryStore.getState().error).not.toBeNull());
    expect(useHistoryStore.getState().loaded).toBe(false);
    // Whichever view gets through next, Studio knows.
    listHistory.mockResolvedValue([]);
    await useHistoryStore.getState().loadHistory();
    expect(useHistoryStore.getState().loaded).toBe(true);
  });

  it('does only the blocks a changed pronunciation is heard in', async () => {
    script('One', 'Two');
    await studio().generateAll();
    generate.mockClear();
    followStudioInputs();
    changeSettings({ defaultSpeed: 1, pronunciations: [{ from: 'Two', to: 'Too' }] });
    await studio().generateAll();
    expect(texts()).toEqual(['Two']);
  });

  it('is announced once at the start and once at the end', async () => {
    script('One', 'Two', 'Three');
    const said: string[] = [];
    const off = useStudioStore.subscribe((s) => {
      const text = studioAnnouncement(s);
      if (text && text !== said.at(-1)) said.push(text);
    });
    generate.mockImplementationOnce(async () => ({ error: 'timeout' }));
    await studio().generateAll();
    off();
    expect(said).toEqual(['Generating 3 blocks', '2 blocks generated, 1 failed']);
  });
});

describe("the script's own speed and default voice", () => {
  const useGenerate = () => {
    changeSettings({ defaultSpeed: 1.2, pronunciations: [] });
    useVoiceStore.setState({ defaultVoice: 'kokoro:am_adam' });
  };

  it('come from the defaults when it is created, and stay when those change', async () => {
    followStudioInputs();
    script('One');
    await studio().generateAll();
    useGenerate();
    await studio().generateAll();
    expect(texts()).toEqual(['One']);
    expect(studio()).toMatchObject({ speed: 1, defaultVoice: 'kokoro:af_heart' });

    script('New');
    expect(studio()).toMatchObject({ speed: 1.2, defaultVoice: 'kokoro:am_adam' });
    script();
    changeSettings({ defaultSpeed: 0.8, pronunciations: [] });
    studio().addBlock();
    expect(studio().speed).toBe(0.8);
    studio().setSpeed(1.4);
    studio().addBlock();
    expect(studio().speed).toBe(1.4);
  });

  it('are adopted once by a script saved without them', async () => {
    localStorage.setItem(
      'freekoko.studio',
      JSON.stringify({
        state: { blocks: [{ id: 'a', speaker: 'Anna', text: 'Hi' }], speed: 9, defaultVoice: 4 },
        version: 0,
      })
    );
    useStudioStore.setState({ appSpeed: null });
    await useStudioStore.persist.rehydrate();
    expect(studio()).toMatchObject({ speed: null, defaultVoice: null });
    followStudioInputs();
    await vi.waitFor(() =>
      expect(studio()).toMatchObject({ speed: 1.5, defaultVoice: 'kokoro:af_heart' })
    );
    useGenerate();
    expect(studio()).toMatchObject({ speed: 1.5, defaultVoice: 'kokoro:af_heart' });
  });

  it('keep a blend that was edited since', async () => {
    script('One');
    studio().setDefaultVoice('kokoro:af_heart*0.5+af_sky*0.5');
    await studio().generateAll();
    expect(generate.mock.calls[0]![0].voice).toBe('af_heart*0.5+af_sky*0.5');
  });
});

it('regenerates one fresh block', async () => {
  script('One', 'Two');
  await studio().generateAll();
  await studio().regenerate(studio().blocks[0]!.id);
  expect(texts()).toEqual(['One', 'Two', 'One']);
  expect(studio().blocks[0]!.audio?.itemId).toBe('item-3');
});

it('adds, moves and removes blocks', () => {
  script('One', 'Two');
  const id = studio().addBlock()!;
  expect(studio().blocks.at(-1)).toEqual({ id, speaker: 'Anna', text: '' });
  studio().moveBlock(id, 1);
  studio().moveBlock(id, -1);
  expect(studio().blocks.map((b) => b.text)).toEqual(['One', '', 'Two']);
  studio().removeBlock(id);
  expect(studio().blocks.map((b) => b.text)).toEqual(['One', 'Two']);
  script(...Array.from({ length: 600 }, () => 'x'));
  expect(studio().blocks).toHaveLength(500);
  expect(studio().addBlock()).toBeNull();
});

describe('a text too long for one block', () => {
  const LONG = 'The quick brown fox. '.repeat(450).trim(); // 9449 characters

  it('goes on in new blocks with the same speaker and settings, losing nothing', () => {
    script('One', 'Two');
    const { id } = studio().blocks[0]!;
    studio().setParam(id, 'emotion', 'sad');
    const ids = studio().updateBlock(id, { text: LONG });
    const { blocks } = studio();
    expect(blocks.map((b) => b.id).slice(0, 2)).toEqual(ids);
    expect(blocks).toHaveLength(3);
    expect(`${blocks[0]!.text} ${blocks[1]!.text}`).toBe(LONG);
    expect(blocks[1]).toMatchObject({ speaker: 'Anna', params: { emotion: 'sad' } });
    studio().undo();
    expect(studio().blocks.map((b) => b.text)).toEqual(['One', 'Two']);
  });

  it('cannot be taken back over a later edit', () => {
    script('One');
    const ids = studio().updateBlock(studio().blocks[0]!.id, { text: LONG });
    studio().updateBlock(ids[1]!, { text: 'New' });
    expect(studio().undoable).toBeNull();
  });

  it('is refused as a whole when the script has no room', () => {
    script(...Array.from({ length: 500 }, () => 'x'));
    const { id } = studio().blocks[0]!;
    expect(studio().updateBlock(id, { text: LONG })).toEqual([]);
    expect(studio().blocks).toHaveLength(500);
    expect(studio().blocks[0]!.text).toBe('x');
    expect(studio().errors[id]).toContain('was not added');
  });

  it('does not count spaces at the end, which are not sent', () => {
    script('One');
    const text = `${'x'.repeat(8000)} `;
    expect(studio().updateBlock(studio().blocks[0]!.id, { text })).toHaveLength(1);
    expect(studio().blocks[0]!.text).toBe(text);
  });
});

describe('renaming a speaker', () => {
  const cast = () => studio().cast;
  beforeEach(() => {
    studio().setScript([
      { speaker: 'Anna', text: 'One' },
      { speaker: 'Ben', text: 'Two' },
      { speaker: 'ANNA', text: 'Three' },
    ]);
    studio().setVoice('Anna', 'kokoro:af_sky');
  });
  const speakers = () => studio().blocks.map((b) => b.speaker);

  it('changes all of their blocks and keeps the voice and the recordings', async () => {
    await studio().generateAll();
    generate.mockClear();
    studio().setVoice('Annabel', 'kokoro:am_adam'); // left from another script
    studio().renameSpeaker('Anna', ' Annabel ');
    expect(speakers()).toEqual(['Annabel', 'Ben', 'Annabel']);
    expect(cast()).toEqual([{ name: 'Annabel', voice: 'kokoro:af_sky' }]);
    await studio().generateAll();
    expect(generate).not.toHaveBeenCalled();
    studio().renameSpeaker('Annabel', '  ');
    expect(speakers()).toEqual(['Annabel', 'Ben', 'Annabel']);
  });

  it('to a name in use merges the two, once undoable', () => {
    studio().setVoice('Ben', 'kokoro:am_adam');
    studio().renameSpeaker('Anna', 'ben');
    expect(speakers()).toEqual(['Ben', 'Ben', 'Ben']);
    expect(cast()).toEqual([{ name: 'Ben', voice: 'kokoro:am_adam' }]);
    studio().updateBlock(studio().blocks[0]!.id, { text: 'Edited' });
    studio().undo();
    expect(speakers()).toEqual(['Anna', 'Ben', 'ANNA']);
    expect(studio().blocks[0]!.text).toBe('Edited');
    expect(cast()).toContainEqual({ name: 'Anna', voice: 'kokoro:af_sky' });
  });
});

describe('undo', () => {
  it('brings a block back where it was and keeps later edits', () => {
    script('One', 'Two', 'Three');
    const [one, two] = studio().blocks;
    studio().removeBlock(two!.id);
    studio().updateBlock(one!.id, { text: 'Uno' });
    studio().removeBlock(studio().addBlock()!); // empty: not worth the Undo
    studio().undo();
    expect(studio().blocks.map((b) => b.text)).toEqual(['Uno', 'Two', 'Three']);
    studio().undo();
    expect(studio().blocks).toHaveLength(3);
  });

  it('waits for room in a full script', () => {
    script(...Array.from({ length: 500 }, (_, i) => `x${i}`));
    studio().removeBlock(studio().blocks[0]!.id);
    const id = studio().addBlock()!;
    studio().undo();
    expect(studio().blocks).toHaveLength(500);
    studio().removeBlock(id);
    studio().undo();
    expect(studio().blocks[0]!.text).toBe('x0');
  });

  it('brings a script back with its speed and voice, until the next one', () => {
    script('One');
    studio().setSpeed(1.4);
    studio().setDefaultVoice('kokoro:am_adam');
    const { blocks } = studio();
    studio().setScript([]);
    expect(studio().speed).toBe(1);
    studio().undo();
    expect(studio()).toMatchObject({ blocks, speed: 1.4, defaultVoice: 'kokoro:am_adam' });
    studio().setScript([]);
    studio().addBlock();
    expect(studio().undoable).toBeNull();
  });
});

describe('saving', () => {
  const load = async (state: unknown) => {
    localStorage.setItem('freekoko.studio', JSON.stringify({ state, version: 0 }));
    await useStudioStore.persist.rehydrate();
    const { blocks, cast, gapMs } = studio();
    return { blocks, cast, gapMs };
  };

  it.each([null, 7, [], { blocks: 'x', cast: {}, gapMs: 'y' }, { gapMs: null }])(
    'falls back to an empty script for %j',
    async (junk) => {
      expect(await load(junk)).toEqual({ blocks: [], cast: [], gapMs: 300 });
    }
  );

  it('keeps the valid fields and drops the rest', async () => {
    const block = { id: 'a', speaker: 'Anna', text: 'Hi' };
    const loaded = await load({
      blocks: [
        { ...block, params: { emotion: 'sad', strength: 0.5, no: {}, nil: null }, audio: { itemId: 'i', key: 'k' }, extra: 1 },
        { ...block, id: 'b', text: 'x'.repeat(9000), params: [], audio: { itemId: 4, key: 'k' } },
        { ...block, id: 'a', text: 'same id' },
        { ...block, id: 'c', speaker: 5 },
        { speaker: 'Anna', text: 'no id' },
        null,
      ],
      cast: [{ name: 'Anna', voice: 'kokoro:a' }, { name: ' ', voice: 'v' }, { name: 'Ben', voice: 1 }],
      gapMs: 99_999,
      running: true,
    });
    expect(loaded.blocks.map((b) => b.id)).toEqual(['a', 'b']);
    expect(loaded.blocks[1]).toEqual({ ...block, id: 'b', text: 'x'.repeat(8000) });
    expect(loaded.cast).toEqual([{ name: 'Anna', voice: 'kokoro:a' }]);
    expect(loaded.gapMs).toBe(5000);
    expect(studio().running).toBe(false);
    const first = await load({
      blocks: [{ ...block, params: { emotion: 'sad', no: {} }, audio: { itemId: 'i', key: 'k', x: 1 } }],
    });
    expect(first.blocks).toEqual([
      { ...block, params: { emotion: 'sad' }, audio: { itemId: 'i', key: 'k' } },
    ]);
    const many = Array.from({ length: 600 }, (_, i) => ({ ...block, id: `b${i}` }));
    expect((await load({ blocks: many })).blocks).toHaveLength(500);
  });

  it('notices when the script could not be saved, and when it could again', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    script('One');
    await vi.advanceTimersByTimeAsync(2000);
    expect(studio().unsaved).toBe(true);
    vi.unstubAllGlobals();
    studio().setGap(10);
    await vi.advanceTimersByTimeAsync(2000);
    expect(studio().unsaved).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(localStorage.getItem('freekoko.studio')).toContain('One');
  });
});
