import type { HealthResponse, ModelInfo, TtsRequest, VoiceInfo } from '../types';
import { DEFAULT_SAMPLE_RATE } from '../types';
import type { PlanChunk } from '../audio/segments';

const DEFAULT_HEALTH_TIMEOUT_MS = 1_500;
const DEFAULT_CATALOGUE_TIMEOUT_MS = 3_000;
const DEFAULT_PLAN_TIMEOUT_MS = 5_000;
const DEFAULT_TTS_TIMEOUT_MS = 120_000;

function timedAbort(timeoutMs: number): {
  controller: AbortController;
  cancel: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
  return { controller, cancel: () => clearTimeout(timer) };
}

/**
 * Error thrown by sidecar HTTP calls. Carries the parsed error JSON
 * (if any) so callers can branch on `error` codes like `voice_not_found`.
 */
export class SidecarHttpError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(message: string, opts: { code: string; status: number; details?: unknown }) {
    super(message);
    this.name = 'SidecarHttpError';
    this.code = opts.code;
    this.status = opts.status;
    this.details = opts.details;
  }
}

export async function fetchHealth(
  port: number,
  timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS
): Promise<HealthResponse> {
  const { controller, cancel } = timedAbort(timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok && res.status !== 503) {
      throw new Error(`health_unexpected_status_${res.status}`);
    }
    const json = (await res.json()) as HealthResponse;
    return json;
  } finally {
    cancel();
  }
}

/** GET a catalogue endpoint, mapping non-2xx to `SidecarHttpError`. */
async function getJson(
  port: number,
  route: string,
  fallbackCode: string,
  timeoutMs: number
): Promise<unknown> {
  const { controller, cancel } = timedAbort(timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      throw new SidecarHttpError(errJson.message ?? `${fallbackCode}_${res.status}`, {
        code: errJson.error ?? fallbackCode,
        status: res.status,
      });
    }
    return await res.json();
  } finally {
    cancel();
  }
}

export async function fetchModels(
  port: number,
  timeoutMs = DEFAULT_CATALOGUE_TIMEOUT_MS
): Promise<ModelInfo[]> {
  const json = await getJson(port, '/models', 'models_failed', timeoutMs);
  if (!Array.isArray(json)) throw new Error('GET /models did not return an array');
  return json as ModelInfo[];
}

export async function fetchVoices(
  port: number,
  model: string,
  timeoutMs = DEFAULT_CATALOGUE_TIMEOUT_MS
): Promise<VoiceInfo[]> {
  const json = await getJson(
    port,
    `/voices?model=${encodeURIComponent(model)}`,
    'voices_failed',
    timeoutMs
  );
  // Sidecar returns a flat array; tolerate a legacy `{voices, total}` shape too.
  const arr: unknown = Array.isArray(json)
    ? json
    : (json as { voices?: unknown }).voices ?? [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((raw) => normalizeVoice(raw, model))
    .filter((v): v is VoiceInfo => v != null);
}

function normalizeVoice(raw: unknown, model: string): VoiceInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id : null;
  const name = typeof o.name === 'string' ? o.name : null;
  const language = typeof o.language === 'string' ? o.language : null;
  if (!id || !name || !language || o.available === false) return null;
  return {
    id,
    model,
    name,
    language,
    languageName:
      typeof o.languageName === 'string' ? o.languageName : languageDisplayName(language),
    ...(o.gender === 'Female' || o.gender === 'Male' ? { gender: o.gender } : {}),
    ...(o.quality === 'A' || o.quality === 'B' ? { quality: o.quality } : {}),
    ...(typeof o.description === 'string' ? { description: o.description } : {}),
    ...(typeof o.recommended === 'boolean' ? { recommended: o.recommended } : {}),
  };
}

const LANG_DISPLAY: Record<string, string> = {
  'en-US': 'American English',
  'en-GB': 'British English',
  'es-ES': 'Spanish (Spain)',
  'it-IT': 'Italian',
  'pt-BR': 'Portuguese (Brazil)',
  'fr-FR': 'French',
  'de-DE': 'German',
  'ja-JP': 'Japanese',
  'zh-CN': 'Chinese (Simplified)',
};

function languageDisplayName(lang: string): string {
  return LANG_DISPLAY[lang] ?? lang;
}

export interface FetchTtsResult {
  wavBuffer: Buffer;
  contentType: string;
  /** HTTP round-trip wall time measured on the client. */
  durationMs: number;
  /** Sample count reported by the server (mono). Best-effort. */
  sampleCount: number;
  sampleRate: number;
  /** Voice actually used (echoed by server). */
  voice: string;
}

export interface FetchTtsOptions {
  timeoutMs?: number;
}

/** Rate from a WAV header, or 0 when the buffer isn't one. */
function wavSampleRate(wav: Buffer): number {
  return wav.length >= 28 && wav.toString('latin1', 0, 4) === 'RIFF'
    ? wav.readUInt32LE(24)
    : 0;
}

/**
 * Calls POST /tts. Returns the raw WAV bytes plus headers reported by the
 * server. Throws `SidecarHttpError` on non-2xx responses so the IPC layer
 * can turn `voice_not_found` / `text_too_long` etc. into user-facing errors.
 */
export async function fetchTTS(
  port: number,
  req: TtsRequest,
  opts: FetchTtsOptions = {}
): Promise<FetchTtsResult> {
  const started = Date.now();
  const { controller, cancel } = timedAbort(opts.timeoutMs ?? DEFAULT_TTS_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/tts`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'audio/wav',
      },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        details?: unknown;
      };
      throw new SidecarHttpError(errJson.message ?? res.statusText, {
        code: errJson.error ?? 'unknown',
        status: res.status,
        details: errJson.details,
      });
    }
    const ab = await res.arrayBuffer();
    const wavBuffer = Buffer.from(ab);
    const durationMs = Number(res.headers.get('x-freekoko-duration-ms') ?? '0') ||
      (Date.now() - started);
    const sampleCount = Number(res.headers.get('x-freekoko-sample-count') ?? '0');
    const sampleRate = wavSampleRate(wavBuffer) || DEFAULT_SAMPLE_RATE;
    const voice = res.headers.get('x-freekoko-voice') ?? req.voice;
    return {
      wavBuffer,
      contentType: res.headers.get('content-type') ?? 'audio/wav',
      durationMs,
      sampleCount,
      sampleRate,
      voice,
    };
  } finally {
    cancel();
  }
}

export interface TtsPlan {
  /** One entry per frame `/tts/stream` sends for the same request. */
  chunks: PlanChunk[];
}

/**
 * POST /tts/plan: how the sidecar will split `req.text`, without synthesising.
 * A sidecar that predates the route answers 404, thrown like any HTTP error.
 */
export async function fetchTTSPlan(
  port: number,
  req: TtsRequest,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_PLAN_TIMEOUT_MS
): Promise<TtsPlan> {
  const { controller, cancel } = timedAbort(timeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/tts/plan`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      throw new SidecarHttpError(errJson.message ?? `plan_failed_${res.status}`, {
        code: errJson.error ?? 'plan_failed',
        status: res.status,
      });
    }
    const plan = (await res.json()) as TtsPlan | null;
    if (!Array.isArray(plan?.chunks)) throw new Error('POST /tts/plan returned no chunks');
    return plan;
  } finally {
    cancel();
    signal?.removeEventListener('abort', abort);
  }
}

// ---------------------------------------------------------------------------
// Streaming TTS — POST /tts/stream
// ---------------------------------------------------------------------------

/**
 * One PCM frame parsed off the wire. `pcm` is the raw Float32 LE byte
 * payload (length is always a multiple of 4). The chunk index is
 * 0-based; total chunks comes from the preamble.
 */
export interface StreamFrame {
  chunkIndex: number;
  totalChunks: number;
  sampleRate: number;
  pcm: Uint8Array;
}

export interface StreamResult {
  sampleRate: number;
  totalChunks: number;
  /**
   * The raw PCM payloads of every chunk that made it across the wire,
   * in `chunkIndex` order. Element `i` is the bytes from frame `i`.
   * Length may be < `totalChunks` if the stream was aborted between
   * frames (the consumer is responsible for noting that).
   */
  chunks: Uint8Array[];
}

const STREAM_MAGIC = Buffer.from('FKST', 'ascii');
const PREAMBLE_BYTES = 16;
const FRAME_HEADER_BYTES = 8;

/**
 * State machine that turns a stream of arbitrary-sized byte chunks into
 * `StreamFrame` events. Tolerates split boundaries: the preamble may be
 * split across reads, the 8-byte frame header may be split, and the PCM
 * payload may be chunked mid-sample. Buffer is carried over between
 * `push()` calls; `flush()` returns whatever is left for end-of-stream
 * sanity checks.
 */
export class StreamFrameParser {
  private buf: Buffer = Buffer.alloc(0);
  private state: 'awaiting_preamble' | 'awaiting_frame_header' | 'awaiting_pcm' =
    'awaiting_preamble';
  private sampleRate = 0;
  private totalChunks = 0;
  private currentChunkIndex = 0;
  private currentPcmLen = 0;

  push(chunk: Uint8Array, onFrame: (f: StreamFrame) => void): void {
    if (chunk.byteLength > 0) {
      this.buf = this.buf.length === 0
        ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.concat([this.buf, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)]);
    }
    // Drain as many frames as the buffer allows. Each iteration must
    // either consume bytes (advance state) or break (need more data).
    while (true) {
      if (this.state === 'awaiting_preamble') {
        if (this.buf.length < PREAMBLE_BYTES) return;
        if (this.buf.subarray(0, 4).compare(STREAM_MAGIC) !== 0) {
          throw new Error('stream_bad_magic');
        }
        this.sampleRate = this.buf.readUInt32BE(4);
        this.totalChunks = this.buf.readUInt32BE(8);
        // bytes 12..16 reserved
        this.buf = this.buf.subarray(PREAMBLE_BYTES);
        this.state = 'awaiting_frame_header';
        continue;
      }
      if (this.state === 'awaiting_frame_header') {
        if (this.buf.length < FRAME_HEADER_BYTES) return;
        this.currentChunkIndex = this.buf.readUInt32BE(0);
        this.currentPcmLen = this.buf.readUInt32BE(4);
        this.buf = this.buf.subarray(FRAME_HEADER_BYTES);
        this.state = 'awaiting_pcm';
        continue;
      }
      // awaiting_pcm
      if (this.buf.length < this.currentPcmLen) return;
      const pcmBuf = this.buf.subarray(0, this.currentPcmLen);
      // Hand the renderer a Uint8Array view over its own backing memory
      // (so structured-clone copies just the frame's bytes, not the
      // entire rolling buffer). `Buffer` IS a `Uint8Array` but we
      // explicitly construct a tight view to make that intent clear.
      const pcm = new Uint8Array(pcmBuf.buffer, pcmBuf.byteOffset, pcmBuf.byteLength);
      // Detach the consumed slice from the rolling buffer.
      const tail = this.buf.subarray(this.currentPcmLen);
      this.buf = Buffer.from(tail);
      onFrame({
        chunkIndex: this.currentChunkIndex,
        totalChunks: this.totalChunks,
        sampleRate: this.sampleRate,
        pcm,
      });
      this.state = 'awaiting_frame_header';
      this.currentPcmLen = 0;
    }
  }

  /** True once the preamble has been fully consumed. */
  get hasPreamble(): boolean {
    return this.state !== 'awaiting_preamble';
  }

  get preambleSampleRate(): number {
    return this.sampleRate;
  }

  get preambleTotalChunks(): number {
    return this.totalChunks;
  }

  /** Returns the leftover bytes — should be zero at clean EOF. */
  remainingBytes(): number {
    return this.buf.length;
  }
}

/**
 * Calls POST /tts/stream and incrementally parses the binary wire
 * protocol. `onFrame` fires once per chunk in arrival order. Resolves
 * with the assembled chunk list on EOF; rejects on abort, network
 * error, or non-2xx response (carrying the same `SidecarHttpError`
 * mapping as `fetchTTS`).
 */
export async function fetchTTSStream(
  port: number,
  req: TtsRequest,
  onFrame: (frame: StreamFrame) => void,
  signal: AbortSignal
): Promise<StreamResult> {
  const res = await fetch(`http://127.0.0.1:${port}/tts/stream`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/octet-stream',
    },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      details?: unknown;
    };
    throw new SidecarHttpError(errJson.message ?? res.statusText, {
      code: errJson.error ?? 'unknown',
      status: res.status,
      details: errJson.details,
    });
  }
  if (!res.body) {
    throw new Error('stream_no_body');
  }

  const reader = res.body.getReader();
  const parser = new StreamFrameParser();
  const chunks: Uint8Array[] = [];
  let lastSampleRate = 0;
  let lastTotalChunks = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      parser.push(value, (frame) => {
        lastSampleRate = frame.sampleRate;
        lastTotalChunks = frame.totalChunks;
        // Place by index so callers see chunks in canonical order even
        // if the server ever interleaves (today it doesn't, but the
        // parser doesn't enforce that).
        chunks[frame.chunkIndex] = frame.pcm;
        onFrame(frame);
      });
    }
    // An end without an error is no proof that everything came.
    if (chunks.filter(Boolean).length < (lastTotalChunks || parser.preambleTotalChunks) || !parser.hasPreamble) {
      throw new Error('stream_incomplete', { cause: { code: 'STREAM_INCOMPLETE' } });
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }

  return {
    sampleRate: lastSampleRate || parser.preambleSampleRate,
    totalChunks: lastTotalChunks || parser.preambleTotalChunks,
    chunks,
  };
}
