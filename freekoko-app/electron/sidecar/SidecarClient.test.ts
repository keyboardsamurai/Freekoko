import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { encodeWav } from '../history/wavEncode';
import {
  fetchModels,
  fetchTTS,
  fetchTTSPlan,
  fetchTTSStream,
  fetchVoices,
  SidecarHttpError,
} from './SidecarClient';

function makeResponse(
  body: BodyInit | null,
  opts: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(body, {
    status: opts.status ?? 200,
    headers: opts.headers,
  });
}

describe('SidecarClient.fetchTTS', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('posts JSON to /tts and returns wavBuffer + headers', async () => {
    const wav = new Uint8Array([1, 2, 3, 4]);
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(wav, {
        headers: {
          'content-type': 'audio/wav',
          'x-freekoko-voice': 'af_heart',
          'x-freekoko-duration-ms': '123',
          'x-freekoko-sample-count': '48000',
        },
      })
    );

    const res = await fetchTTS(5002, { text: 'hi', voice: 'af_heart', speed: 1.0 });

    expect(fetch).toHaveBeenCalledTimes(1);
    const call = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe('http://127.0.0.1:5002/tts');
    expect(call[1].method).toBe('POST');
    expect(call[1].headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(call[1].body)).toEqual({
      text: 'hi',
      voice: 'af_heart',
      speed: 1.0,
    });
    expect(res.wavBuffer.length).toBe(4);
    expect(res.sampleCount).toBe(48000);
    expect(res.voice).toBe('af_heart');
    expect(res.durationMs).toBeGreaterThan(0);
  });

  it('reads the sample rate from the WAV header, else falls back to 24000', async () => {
    const wav = encodeWav(new Float32Array(4), 44100);
    const notRiff = Buffer.from(wav);
    notRiff.write('JUNK', 0, 'latin1');
    const rates: number[] = [];
    for (const body of [wav, notRiff, wav.subarray(0, 27)]) {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        makeResponse(new Uint8Array(body))
      );
      rates.push((await fetchTTS(5002, { text: 'hi', voice: 'v', speed: 1 })).sampleRate);
    }
    expect(rates).toEqual([44100, 24000, 24000]);
  });

  it('throws SidecarHttpError with the parsed error code on non-2xx', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(
        JSON.stringify({
          error: 'voice_not_found',
          message: "Voice 'zz_nope' is not available.",
        }),
        {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }
      )
    );

    await expect(
      fetchTTS(5002, { text: 'hi', voice: 'zz_nope', speed: 1.0 })
    ).rejects.toMatchObject({
      name: 'SidecarHttpError',
      code: 'voice_not_found',
      status: 400,
    });
  });

  it('falls back to wall-clock duration when header is absent', async () => {
    const wav = new Uint8Array([0, 0, 0, 0]);
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(wav, { headers: { 'content-type': 'audio/wav' } })
    );
    const res = await fetchTTS(5002, { text: 'hi', voice: 'v', speed: 1 });
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    expect(res.voice).toBe('v'); // fallback to request voice
  });

  it('wraps generic non-JSON error bodies as SidecarHttpError', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse('oops', {
        status: 500,
        headers: { 'content-type': 'text/plain' },
      })
    );
    try {
      await fetchTTS(5002, { text: 'hi', voice: 'v', speed: 1 });
      expect.unreachable('fetchTTS should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(SidecarHttpError);
      expect((err as SidecarHttpError).status).toBe(500);
    }
  });
});

describe('SidecarClient.fetchTTSPlan', () => {
  const req = { text: 'Hi.', voice: 'v', speed: 1 };
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the request to /tts/plan', async () => {
    const plan = { chunks: [{ index: 0, start: 0, end: 3 }] };
    fetchMock.mockResolvedValueOnce(makeResponse(JSON.stringify(plan)));
    expect(await fetchTTSPlan(5002, req)).toEqual(plan);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:5002/tts/plan');
    expect(JSON.parse(init.body)).toEqual(req);
  });

  it('rejects a 404 from an older sidecar and a body without chunks', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse('', { status: 404 }));
    await expect(fetchTTSPlan(5002, req)).rejects.toMatchObject({ status: 404 });
    fetchMock.mockResolvedValueOnce(makeResponse('{}'));
    await expect(fetchTTSPlan(5002, req)).rejects.toThrow(/no chunks/);
  });

  it('gives up on the caller\'s abort and on its own timeout', async () => {
    fetchMock.mockImplementation(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        })
    );
    const ctrl = new AbortController();
    const aborted = fetchTTSPlan(5002, req, ctrl.signal);
    ctrl.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    await expect(fetchTTSPlan(5002, req, undefined, 5)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('SidecarClient.fetchVoices', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('parses flat array responses and maps languageName', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(
        JSON.stringify([
          {
            id: 'af_heart',
            name: 'Heart',
            language: 'en-US',
            gender: 'Female',
            quality: 'A',
            available: true,
          },
          {
            id: 'bm_george',
            name: 'George',
            language: 'en-GB',
            gender: 'Male',
            quality: 'B',
            available: true,
          },
        ]),
        { headers: { 'content-type': 'application/json' } }
      )
    );
    const voices = await fetchVoices(5002, 'kokoro');
    expect(voices).toHaveLength(2);
    expect(voices[0]).toEqual({
      id: 'af_heart',
      model: 'kokoro',
      name: 'Heart',
      language: 'en-US',
      languageName: 'American English',
      gender: 'Female',
      quality: 'A',
    });
  });

  it('queries the given model and keeps voices without gender or quality', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(
        JSON.stringify([
          {
            id: 'm10',
            name: 'M10',
            language: 'de-DE',
            gender: null,
            quality: null,
            description: 'calm',
            recommended: true,
            available: true,
          },
          { id: 'm11', name: 'M11', language: 'de-DE' },
          { id: 'm12', name: 'M12', language: 'de-DE', available: false },
        ])
      )
    );
    const voices = await fetchVoices(5002, 'kartoffel-nano');
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      'http://127.0.0.1:5002/voices?model=kartoffel-nano'
    );
    const common = { model: 'kartoffel-nano', language: 'de-DE', languageName: 'German' };
    expect(voices).toEqual([
      { ...common, id: 'm10', name: 'M10', description: 'calm', recommended: true },
      { ...common, id: 'm11', name: 'M11' },
    ]);
  });

  it('tolerates a { voices: [...] } envelope shape', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(
        JSON.stringify({
          voices: [
            {
              id: 'af_heart',
              name: 'Heart',
              language: 'en-US',
              gender: 'Female',
              quality: 'A',
            },
          ],
          total: 1,
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    );
    const voices = await fetchVoices(5002, 'kokoro');
    expect(voices).toHaveLength(1);
    expect(voices[0].id).toBe('af_heart');
  });

  it('throws SidecarHttpError on HTTP error', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(
        JSON.stringify({ error: 'model_not_loaded', message: 'loading' }),
        { status: 503, headers: { 'content-type': 'application/json' } }
      )
    );
    await expect(fetchVoices(5002, 'kokoro')).rejects.toMatchObject({
      name: 'SidecarHttpError',
      code: 'model_not_loaded',
      status: 503,
    });
  });
});

describe('SidecarClient.fetchModels', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the models reported by GET /models', async () => {
    const models = [
      { id: 'kokoro', name: 'Kokoro', sampleRate: 24000, defaultVoice: 'af_heart', params: [], loaded: true },
    ];
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse(JSON.stringify(models))
    );
    expect(await fetchModels(5002)).toEqual(models);
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      'http://127.0.0.1:5002/models'
    );
  });

  it('rejects a non-array payload', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse('{}'));
    await expect(fetchModels(5002)).rejects.toThrow(/array/);
  });
});

describe('SidecarClient.fetchTTSStream', () => {
  const u32 = (...values: number[]) => {
    const b = Buffer.alloc(4 * values.length);
    values.forEach((v, i) => b.writeUInt32BE(v, 4 * i));
    return b;
  };
  const preamble = Buffer.concat([Buffer.from('FKST'), u32(24000, 2, 0)]);
  const frame = (i: number) => Buffer.concat([u32(i, 4), Buffer.alloc(4)]);
  const receive = (...parts: Buffer[]) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.concat(parts))));
    return fetchTTSStream(
      5002,
      { text: 'a', voice: 'v', speed: 1 },
      () => undefined,
      new AbortController().signal
    );
  };
  afterEach(() => vi.unstubAllGlobals());

  it('takes a stream for complete only with every chunk that was announced', async () => {
    expect((await receive(preamble, frame(0), frame(1))).chunks).toHaveLength(2);
    for (const parts of [[], [preamble], [preamble, frame(0)], [preamble, frame(1)]]) {
      await expect(receive(...parts)).rejects.toThrow('stream_incomplete');
    }
  });
});
