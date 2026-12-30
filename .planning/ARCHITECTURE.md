# freekoko — Architecture Blueprint
**Version:** 1.0  
**Date:** 2026-04-14  
**Status:** Authoritative design document. Sections 1 to 5 were brought in line with the code on 2026-12-29 (second engine, redesigned app; later the voice-layer release, `.planning/PRD-voice-layer.md`) and again on 2026-12-30 (UX and security fixes, `.planning/PLAN-ux-security.md`). Section 6 is the original phase plan, kept as history; its task lists are not maintained.

---

## 0. Grounding: What We Know From the Upstream Codebase

Key facts extracted from `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/`:

| Fact | Source | Value |
|---|---|---|
| Primary inference API | `Shared/KokoroEngine.swift:282` | `actor KokoroEngine.generateAudio(text:voiceId:speed:) async throws -> [Float]` |
| Audio sample rate | `Shared/Constants.swift:78` | 24000 Hz, mono |
| Max token count | `LocalPackages/.../KokoroTTS.swift:383` | 510 tokens (~400 English chars) |
| Model file | `Shared/KokoroEngine.swift:167` | `kokoro-v1_0.safetensors` |
| Voice embedding formats | `Shared/KokoroEngine.swift:195–260` | `voices/*.safetensors` (preferred), `voices.npz`, `voices/*.npy` |
| Voice count | `Shared/Constants.swift:119–169` | 36 voices across 5 languages |
| Platform | `LocalPackages/kokoro-ios/Package.swift:8` | macOS 15+, Apple Silicon (MLX) |
| WAV encoding pattern | `KokoroVoice/VoiceManager.swift:202–238` | RIFF header + Int16 PCM, 16-bit, little-endian |
| Language detection | `Shared/KokoroEngine.swift:71–80` | Voice prefix: `a`→en-US, `b`→en-GB, `e`→es-ES, `i`→it-IT, `p`→pt-BR |
| Config file | `LocalPackages/kokoro-ios/Resources/config.json` | Loaded via `Bundle.module` inside KokoroSwift |
| Engine concurrency | `Shared/KokoroEngine.swift:114` | Swift `actor` — serializes all `generateAudio` calls |

`KokoroEngine` already handles all concurrency correctly. The sidecar wraps it, never duplicates it.

The second engine, `kartoffel-nano`, is described in §2.10 and in `freekoko-sidecar/NOTES.md` §7 and §8.

---

## 1. Directory Layout

```
freekoko/
├── Makefile                          ← top-level orchestration
├── NOTICE.md                         ← third-party licences, shipped in the .app
├── .planning/                        ← this document, PRDs
├── scripts/                          ← download-models.sh, fetch-onnxruntime.sh, SHA-256 manifests
├── models/kartoffel-nano/            ← git-ignored: config.json, acoustic.onnx, vocoder.onnx,
│                                       dizione/{built,data}/
├── upstream-kokoro/                  ← vendored and patched (KokoroEngine, KokoroSwift, MisakiSwift)
│   └── Resources/                    ← git-ignored Kokoro weights and voices/
├── freekoko-sidecar/
│   ├── Package.swift
│   ├── Vendor/onnxruntime.xcframework  ← git-ignored, from scripts/fetch-onnxruntime.sh
│   ├── Packages/Dizione/             ← German text frontend, own tests and golden fixtures
│   ├── Packages/AudioExport/         ← WAVs to M4B/M4A/FLAC/WAV (`encode`)
│   ├── Packages/DocExtract/          ← EPUB/PDF to chapters (`extract`)
│   ├── Sources/FreekokoSidecar/
│   │   ├── FreekokoSidecarMain.swift ← subcommands, arguments, start-up, signals
│   │   ├── Server.swift              ← routes, request log, connection limits
│   │   ├── FrontDoor.swift           ← Host, Origin, Content-Type; request deadline, stalled readers
│   │   ├── Handlers/                 ← TTS, OpenAI, Voices, Models, Health
│   │   ├── Audio/                    ← WAVEncoder, TextChunker, SpeechPlan, Pronunciations
│   │   ├── Engine/                   ← TTSEngine (protocol), EngineWrapper (registry),
│   │   │   │                           KokoroTTSEngine, VoiceBlend
│   │   │   └── Kartoffel/            ← KartoffelEngine, ORTSession
│   │   ├── Logging/JSONLogger.swift
│   │   └── Utilities/JSONResponse.swift
│   └── Tests/FreekokoSidecarTests/
└── freekoko-app/
    ├── electron/                     ← main process
    │   ├── main.ts, preload.ts
    │   ├── question.ts, runningWork.ts, quit.ts  ← questions, and when to ask
    │   ├── log.ts, setAside.ts       ← the only log; damaged files
    │   ├── appMenu.ts, contextMenu.ts, dockIcon.ts
    │   ├── windowBounds.ts, crashLoopGuard.ts, appearance.ts, platform.ts
    │   └── sidecar/ store/ history/ audio/ tray/ ipc/ speak/ export/ import/
    ├── shared/                       ← types.ts (IPC contract), voiceRef.ts, ports.ts, shortcuts.ts
    ├── src/                          ← renderer: App.tsx, views/, components/, hooks/, store/,
    │                                   lib/, styles/
    ├── build/                        ← after-pack.cjs, entitlements.mac.plist
    └── resources/                    ← tray/ (icons), cli/freekoko (shell script)
```

### Upstream dependency strategy

`upstream-kokoro/` is a **vendored copy with local patches**, not a submodule; the patches are listed in the root `CLAUDE.md`. `freekoko-sidecar/Package.swift` references it as `.package(path: "../upstream-kokoro")`. The KokoroVoice Xcode app target and the AudioUnit extension are never linked — only the `KokoroVoiceShared` target (containing `KokoroEngine`, `Constants`, `VoiceConfiguration`) and the `KokoroSwift` library (MLX inference) are linked. Model weights in `upstream-kokoro/Resources/` are git-ignored and downloaded separately via `make download-models`.

---

## 2. Swift Sidecar Design

### 2.1 HTTP Library: Hummingbird 2

**Decision: Hummingbird 2.** Not SwiftNIO directly, not Vapor.

Hummingbird 2 is a complete rewrite built on Swift structured concurrency — its request handlers are `async` functions with no `EventLoopFuture` bridging required. This aligns perfectly with `KokoroEngine`'s `actor` isolation: the handler awaits the actor directly, Swift's cooperative scheduler manages the rest. Vapor adds ORM, templating, and session infrastructure that is dead weight for a 3-endpoint CLI server. Writing SwiftNIO HTTP framing by hand requires 500+ lines of boilerplate for correct chunked encoding and keep-alive handling. Hummingbird 2 adds approximately 200KB to the compiled binary and accepts connections within 50ms of startup.

`freekoko-sidecar/Package.swift` depends on `../upstream-kokoro` (`KokoroVoiceShared`), `Packages/Dizione`, `Packages/AudioExport`, `Packages/DocExtract`, Hummingbird, swift-argument-parser, and the binary target `Vendor/onnxruntime.xcframework`.

### 2.2 Startup Arguments

```
freekoko-sidecar --resources-dir <PATH> [options]

  --resources-dir <PATH>  Required. Kokoro: kokoro-v1_0.safetensors and voices/
  --models-dir <PATH>     Other models, one subdirectory per model id
                          (<PATH>/kartoffel-nano/). Omitted: they stay unloaded.
  --port <INT>            Default 5002
  --host <ADDR>           Default 127.0.0.1. Loopback addresses only
  --exit-with-parent      Exit as soon as the starting process dies; the app always passes it
  --[no-]log-json         Accepted but has no effect: output is always JSON lines
```

Implemented with `swift-argument-parser` in `FreekokoSidecarMain.swift`. A missing `--resources-dir` or a `--host` that is not loopback is a usage error. The environment variable `FREEKOKO_ORT_THREADS` (1 to 64) overrides the 2 intra-op threads of each ONNX Runtime session.

**Subcommands.** `encode` or `extract` as the first argument runs one job and exits, before any argument parsing or model loading. Results go to stdout as JSON. Exit code 0 is success, 1 a failure, 2 a usage error or invalid manifest; both failures print one `{ "error", "message" }` line. Contracts: `Packages/AudioExport/README.md` and `Packages/DocExtract/README.md`.

### 2.3 Request/Response Schemas

Sources: `Handlers/*.swift`; tests: `TTSHandlerTests`, `TTSStreamHandlerTests`, `ModelAPITests`. All JSON keys are as written here.

**Front door** (`FrontDoor.swift`), before any handler: `Host` must be `localhost`, `127.0.0.0/8` or `[::1]`; an `Origin`, if present, must be an http(s) origin on such a host; a POST must be `application/json`. At most 64 connections are open, and each has 30 s to send a complete request. Details and the reasons: `freekoko-sidecar/NOTES.md` §14.

**POST /tts, POST /tts/stream and POST /tts/plan** take the same JSON body:

```json
{ "text": "Guten Tag.", "model": "kartoffel-nano", "voice": "m10", "speed": 1.0,
  "params": { "emotion": "happy", "strength": 0.8 },
  "pronunciations": [ { "from": "nginx", "to": "engine x", "ignoreCase": true } ] }
```

- `text`: required, not blank after trimming. `/tts` accepts at most 8000 UTF-16 units, before and after pronunciations, a 1 MB body, and 45 minutes of audio; `/tts/stream` and `/tts/plan` have no character limit and accept a 4 MB body. `[pause 0.8s]`, `[pause 500ms]` or `[pause 0.8]` (seconds) is a pause, clamped to 0.1 to 10 s; `/tts` allows 60 s of pauses in total, the other two one hour.
- `model`: optional, default `kokoro`.
- `voice`: optional, a bare id or, for Kokoro, a blend such as `af_heart*0.6+am_adam*0.4` (2 to 4 voices), default the model's `defaultVoice` (`af_heart` for Kokoro, `m10` for Kartoffel).
- `speed`: optional, default 1.0. Outside 0.5 to 2.0 is an error; it is not clamped.
- `params`: optional. Missing entries take the model's default; unknown ids and values out of range are errors.
- `pronunciations`: optional, at most 1000 entries, `from` 1 to 100 and `to` at most 200 UTF-16 units. Whole words only. A chunk may not grow past 4 times the engine's chunk limit.

`/tts` answers `200 audio/wav` (16-bit PCM, mono, the model's sample rate) with 0.15 s of silence between chunks. Headers: `x-freekoko-model`, `x-freekoko-voice`, `x-freekoko-duration-ms`, `x-freekoko-sample-count`. The handler does not notice a client that disconnects (`freekoko-sidecar/NOTES.md` §8).

`/tts/stream` answers `200 application/octet-stream` with the headers `x-freekoko-model`, `x-freekoko-voice`, `x-freekoko-total-chunks` and `x-freekoko-sample-rate`:

```
Preamble (16 B): "FKST" | u32BE sampleRate | u32BE totalChunks | u32BE 0
Per chunk:       u32BE chunkIndex | u32BE pcmByteLen | Float32 LE PCM (speech only, no silence)
```

An error after the 200 can only break off the response. A text with a single speech chunk is therefore synthesised before the header is sent, so its failure still gets a status code. A pause is a frame of zeros, 0.3 s shorter than requested (at least 0.05 s), because the client adds 0.15 s on either side.

`/tts/plan` synthesises nothing and answers with the chunks the stream would send:

```json
{ "model": "kokoro", "sampleRate": 24000, "gapMs": 150,
  "chunks": [ { "index": 0, "start": 0, "end": 118 },
              { "index": 1, "start": 119, "end": 131, "pauseMs": 800 } ] }
```

`start` and `end` are UTF-16 offsets into `text` as sent, `end` exclusive. The number of chunks equals the stream's `totalChunks`.

**POST /v1/audio/speech and GET /v1/models** follow OpenAI's API: `{ model, input, voice, response_format, speed }`. Formats, aliases and the `mp3` fallback: `freekoko-sidecar/NOTES.md` §11. Errors under `/v1` use OpenAI's envelope with the codes below. No route sends CORS headers.

Errors are JSON, `{ "error": code, "message": text, "details"?: object }`:

| Status | `error` | When | `details` |
|---|---|---|---|
| 403 | `forbidden_origin` | `Host` or `Origin` is not loopback | |
| 415 | `unsupported_media_type` | A POST that is not `application/json` | |
| 429 | `server_busy` | 32,000 units of text are being synthesised already; with `Retry-After: 10` | |
| 400 | `invalid_json` | Body unreadable, too large, or a field of the wrong type | |
| 400 | `model_not_found` | Unknown `model`, also on `/voices` | `model` |
| 503 | `model_not_loaded` | The model is still loading or failed to load | |
| 400 | `text_empty` | Blank text | |
| 400 | `text_too_long` | Over 8000 UTF-16 units; `/tts` and `/v1/audio/speech` | `length` |
| 400 | `audio_too_long` | More than 45 minutes of audio; `/tts` and `/v1/audio/speech` | |
| 400 | `voice_not_found` | The model has no such loaded voice | `voice` |
| 400 | `invalid_voice` | Bad blend, or a blend for a model that cannot mix voices | |
| 400 | `invalid_speed` | Outside 0.5 to 2.0 | `speed` |
| 400 | `invalid_param` | Unknown parameter or value not allowed; `pronunciations` over a limit; too much pause (`text`) | `param` |
| 400 | `unsupported_format` | `/v1/audio/speech` only | |
| 400 | `text_unpronounceable` | Only pauses and punctuation, or the only speech chunk has nothing to pronounce, such as `***` | |
| 500 | `synthesis_failed` | Any other engine error | |

An answer may take as long as it needs; only sending the request has a deadline. The app uses `/tts` for voice previews only and gives up on them after 120 s.

**GET /models** lists every registered model, loaded or not:

```json
[ { "id": "kartoffel-nano", "name": "Kartoffel TinyVoca Nano", "sampleRate": 24000,
    "defaultVoice": "m10", "loaded": true,
    "params": [
      { "id": "emotion", "label": "Emotion", "kind": "enum",
        "options": ["neutral", "angry", "happy", "sad"], "default": "neutral" },
      { "id": "strength", "label": "Emotion strength", "kind": "number",
        "min": 0, "max": 1, "step": 0.05, "default": 1 } ] } ]
```

**GET /voices** returns a bare array: Kokoro's whole static catalogue, where `available` says whether the embedding was loaded.

```json
[ { "id": "af_heart", "name": "Heart", "language": "en-US", "gender": "Female",
    "quality": "A", "available": true, "model": "kokoro" } ]
```

**GET /voices?model=<id>** returns only the voices that model can synthesise (none while it is not loaded). `gender` and `quality` may be `null`; `description` and `recommended` appear only when set.

**GET /health**

```json
{ "status": "ok", "model_loaded": true, "voice_count": 18, "uptime_seconds": 142.5,
  "models": [ { "id": "kokoro", "loaded": true, "voice_count": 18 },
              { "id": "kartoffel-nano", "loaded": false, "voice_count": 0 } ] }
```

The top-level fields describe Kokoro only (counts here are examples). Status 200 when Kokoro is loaded, otherwise 503 with `"status": "loading"`; the state of other models never changes it.

### 2.4 WAV Encoder

`Audio/WAVEncoder.swift` is a pure Swift implementation with no AVFoundation dependency. AVFoundation requires Objective-C runtime initialization and framework linking that is inappropriate for a CLI tool. The implementation follows the exact pattern proven in `KokoroVoice/VoiceManager.swift:202–238`:

1. Clamp each `Float` sample to `[-1.0, 1.0]`.
2. Multiply by 32767.0 and truncate to `Int16`.
3. Write 44-byte RIFF header: `RIFF` chunk (file size as `UInt32 LE`), `WAVE` FourCC, `fmt ` subchunk (audio format=1/PCM, channels=1, sampleRate and byteRate from the engine's rate (24000 and 48000 for both current engines), blockAlign=2, bitsPerSample=16), `data` subchunk header with sample byte count.
4. Append all `Int16` samples as little-endian bytes using `withUnsafeBytes`.
5. Return `Data`.

A 10-second clip at 24kHz = 480,000 bytes (~470KB). Fits in memory without streaming write for v1.

### 2.5 Text Chunking

Each engine declares `maxChunkChars`: 400 for Kokoro, which stays below its 510-token limit for English prose, and 200 for Kartoffel (about 12 s of speech).

`Audio/TextChunker.swift`:

1. Return nothing for blank input, and one chunk if the text fits the limit.
2. Find sentences with `NLTokenizer(unit: .sentence)` and accumulate them up to 95% of the limit.
3. Split a sentence over the limit after the last comma or semicolon before it, else at the last space, else hard at the limit.

`Audio/SpeechPlan.swift` cuts the text at pause markup, runs the chunker on the rest and records each chunk's source range. All four synthesis routes use it. `Audio/Pronunciations.swift` then changes the text of each chunk; one that outgrows the engine's limit is split and joined again into one buffer.

Each speech chunk is one `synthesize` call. `/tts` puts 0.15 s of silence between chunks; `/tts/stream` leaves that to the client (see §2.3). Both engines split a chunk that has too many tokens internally (§2.10).

### 2.6 Concurrency Model

Every engine is a Swift `actor`, so calls to one engine are serialised. Requests to the same engine queue and have no deadline. Text that is synthesised before the answer starts (`/tts`, `/v1/audio/speech`, the single chunk of `/tts/stream`) is limited to 32,000 units in progress; beyond that the answer is `server_busy` at once. Two engines can run at the same time, Kokoro on the GPU and Kartoffel on the CPU.

`/health`, `/models`, `/voices` and request validation read a snapshot held by `EngineWrapper` and never wait for a busy engine. Decoding, planning and encoding run on worker threads of their own, large jobs apart from small ones, so `/health` answers meanwhile.

`/tts` finishes even when the client disconnects. `/tts/stream` notices a disconnect when it next writes and stops. Engines check `Task.checkCancellation()` on entry, so a request cancelled while queued never starts inference.

### 2.7 Log Format

`JSONLogger` writes one JSON object per line to stdout, always:

```
{"ts":"2026-12-29T10:23:41.123Z","level":"info","msg":"model_loaded","model":"kokoro","duration_ms":812,"voice_count":18}
{"ts":"2026-12-29T10:24:10.312Z","level":"info","msg":"request_complete","method":"POST","path":"/tts","status":200,"duration_ms":312}
```

Fixed fields: `ts` (ISO 8601, ms, UTC), `level`, `msg` (the event name). `path` is that of the route, or `NotFound`, never what the client sent. Libraries such as Hummingbird log plain text to stderr; §3.7 describes how the app classifies those lines.

### 2.8 Graceful Shutdown

SIGTERM and SIGINT are handled by a `DispatchSource` that logs `signal_received` and `shutdown_complete` and calls `_exit(0)`; `exit` would tear down MLX while a thread still computes, and crash. In-flight requests are not drained (`freekoko-sidecar/NOTES.md` §5). Electron sends SIGTERM and, after 5 s, SIGKILL.

### 2.9 Start-up Sequence

1. Temporary audio files of earlier runs, older than an hour, are removed. Kokoro loads from `--resources-dir`. Failure logs `model_load_failed` and exits non-zero.
2. `KartoffelEngine` is registered, unloaded, so `/models` lists it from the start.
3. The server binds. Until then connections are refused, so clients do not normally see Kokoro as `loading`.
4. `onServerRunning` starts `EngineWrapper.loadAdditionalModels` in the background, which loads each other engine from `<models-dir>/<engine id>/`. A missing directory or load error logs `model_load_failed`; that model stays unloaded and answers 503, and nothing else is affected. There is no retry until the sidecar restarts.

### 2.10 Engine Seam

`Engine/TTSEngine.swift` is the only interface between handlers and models. An engine declares `id`, `name`, `sampleRate`, `defaultVoice`, `maxChunkChars` and `params`, and implements `load`, `isLoaded`, `voices`, `accepts(voice:loaded:)` (default: the voice is in the list; Kokoro also takes blends) and `synthesize` (one chunk in, one mono Float32 buffer out). `EngineWrapper` is the registry. It reads `isLoaded()` and `voices()` once after `load`, so neither may change later.

Rules for an engine:

- Return exactly one non-empty buffer per chunk: the stream has already announced its chunk count.
- Throw `NothingToPronounceError` for a chunk without speech. The handler turns it into 0.1 s of silence, or into 400 `text_unpronounceable` if it is the only speech chunk. No text may cause any other error.
- `params` arrives validated and complete.

To add an engine: implement the protocol, register it in `FreekokoSidecarMain.swift`, put its assets in `models/<id>/`, and extend the download script and `extraResources`. The app needs no change to list its voices and parameters.

| | `kokoro` | `kartoffel-nano` |
|---|---|---|
| Runtime | MLX, GPU | ONNX Runtime 1.32.0, static, CPU, 2 threads per session |
| Text frontend | MisakiSwift | `Packages/Dizione` |
| Voices | Those with an embedding in `voices/` | 74 German: 26 `f…`, 25 `m…`, 23 `s…`, from `config.json` |
| Parameters | none | `emotion`, `strength` |

Kartoffel's graphs do not check their own limits, so the engine splits a chunk over 480 tokens or 3000 frames and joins the parts. Details: `freekoko-sidecar/NOTES.md` §8. Kokoro halves a piece with more than 510 tokens or 1500 predicted frames (§13 there).

---

## 3. Electron App Design

### 3.1 Stack: Electron 34 + TypeScript 5 + React 19 + Vite 6

**Decision: Electron with React.** Not Tauri. Not vanilla HTML.

Tauri v2 requires Rust plugins for anything beyond simple HTTP — process supervision with signal handling, stdout streaming, per-line JSON parsing, and file system operations are trivial in Node.js and complex in Tauri's IPC boundary. Electron's main process runs in Node.js where `child_process.spawn`, `readline`, `fs`, and `net` are all first-class APIs used by the sidecar supervisor. React with Vite produces sub-100ms hot-reload for renderer changes and is the most widely understood frontend stack for open-source contributors. The Electron bundle overhead (~150MB) is immaterial when the model weights alone require ~330MB.

Key package versions (in `freekoko-app/package.json`):
- `electron`: `^34.0.0`
- `react` / `react-dom`: `^19.0.0`
- `typescript`: `^5.5.0`
- `vite`: `^6.0.0`
- `electron-vite`: `^3.1.0` (2.x does not support Vite 6; handles main/preload/renderer build targets in one config)
- `zustand`: `^5.0.0`
- `electron-store`: `^10.0.0`

### 3.2 Process Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     Electron Main Process                        │
│   Node.js 20 — full OS access, no sandbox                      │
│                                                                 │
│  SidecarSupervisor ──► child_process.spawn(freekoko-sidecar)   │
│  SidecarClient     ──► fetch() to localhost:5002               │
│  SettingsStore     ──► electron-store: settings, window bounds│
│  HistoryStore      ──► userData/history/{index.json, *.wav}    │
│  LogCapture        ──► child stdout → ring buffer + log files  │
│  TrayMenu          ──► Tray + ContextMenu, state-driven        │
│  SpeakFeature      ──► shortcuts, tray, freekoko:// links      │
│  encodeRunner      ──► spawn(freekoko-sidecar encode)          │
│  importDocument    ──► freekoko-sidecar extract, textutil      │
│                                                                 │
│  ipcMain.handle() registrations (electron/ipc/handlers.ts)     │
└──────────────────────────────┬──────────────────────────────────┘
              contextBridge    │   (preload.ts)
┌──────────────────────────────▼──────────────────────────────────┐
│                    Renderer Process (React)                       │
│   Chromium sandbox — window.electronAPI.* only                   │
│                                                                  │
│  App.tsx: sidebar + server block, six views, one PlayerBar       │
│  Zustand stores in src/store/ (§3.5)                             │
│  Generate / Studio / Audiobook / History / Logs / Settings       │
└──────────────────────────────────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────┐
│             freekoko-sidecar (Swift binary)                       │
│             HTTP on localhost:5002                                │
└─────────────────────────────────────────────────────────────────┘
```

### 3.3 IPC Channel Registry

`shared/types.ts` is the contract: the `IPC` object holds every channel name (48 invoke, 15 push) and the payload types. `electron/preload.ts` exposes them as `window.electronAPI`, `electron/ipc/handlers.ts` registers the handlers (audiobook, speak, export and import ones live in their own files beside it), and `src/lib/ipc.ts` wraps them for the renderer. Change all of them together. Invoke channels return a success shape or `IpcError` (`{ error, message? }`).

| Invoke (R→M) | Purpose |
|---|---|
| `supervisor:start`, `:stop`, `:restart`, `:status` | Control the sidecar; return `ServerStatus`. `stop` and `restart` ask first if that would end running work, and return the unchanged status when the user cancels |
| `supervisor:start-on-free-port` | Moves the server to the next free port, saves it and starts; `no_free_port` |
| `tts:generate` | One-shot synthesis over the stream path, for Studio blocks: at most 8000 characters, no total deadline, `timeout` when nothing arrives for 5 minutes; saved to history only when complete |
| `tts:generate-stream`, `tts:abort` | Streaming synthesis and its cancellation by `requestId` |
| `tts:voices`, `tts:models` | Voice and model catalogue |
| `tts:preview` | Short sample of a `VoiceRef`, optionally with its own `text`; returns WAV bytes, not saved |
| `speak:take` | → `SpeakRequest \| null`; hands over the pending request once |
| `shortcuts:status` | → `ShortcutStatus`: `off`, `ok` or `failed` per action |
| `shortcuts:set-recording` | `boolean`; `true` unregisters all global shortcuts until `false` |
| `integrations:info` | → `IntegrationsInfo`: API base URL, CLI and Accessibility state |
| `cli:install` | → `CliInstallResult`: `{ path, onPath }` |
| `permissions:accessibility` | `{ prompt? }` → `{ trusted }` |
| `history:export` | `{ id, format }`, format `m4a`, `flac`, `srt` or `vtt` → `ExportResult` |
| `studio:export` | `StudioExportRequest` (`itemIds`, `format`, `title`, `gapMs`) → `ExportResult` |
| `export:cancel` | Stops whichever encode runs, the audiobook's included |
| `document:import` | `{ path?, keep? }`, with a dialog without `path` → `ImportResult`. `keep`: chapter files still in use; without it no old import is removed |
| `dialog:choose-cover` | → `{ path? }` |
| `file:reveal` | `{ path }`; shows the file in Finder |
| `history:list`, `:get`, `:delete`, `:save-wav`, `:read-wav`, `:clear` | History |
| `settings:get`, `:set`, `:get-all`, `:choose-directory`, `:open-path` | Settings; `set` rejects unknown keys and invalid values (`invalid_settings`) |
| `audiobook:choose-files`, `:start`, `:cancel`, `:get-state` | Batch job owned by the main process; one at a time (`job_in_progress`). `start` also takes `titles`, `book` and `replace`, and may answer `replaces` without having done anything (§3.11) |
| `logs:recent`, `logs:clear`, `logs:reveal` | Ring buffer; the log file in Finder |
| `menu:set-state` | `MenuState`: what the menu bar and the menu bar icon's menu may offer, and the running jobs |
| `window:show-main`, `app:get-version`, `app:open-url`, `app:open-notices`, `dialog:confirm`, `dialog:choose` | Window, app, native questions; `choose` returns the button's index, or `null` for Cancel |

| Push (M→R) | Payload |
|---|---|
| `on:server-status` | `ServerStatus` |
| `on:log-line` | `LogEntry` |
| `on:settings-changed` | `AppSettings` |
| `on:tts-progress` | `TtsProgressEvent` |
| `on:tts-chunk`, `on:tts-done`, `on:tts-error` | Streaming, each with a `requestId`. `done` carries `error` when a failure cut the speech short; `error` alone means that nothing was saved |
| `on:audiobook-progress` | `AudiobookProgressEvent`, including the whole `AudiobookState` |
| `on:navigate` | `NavigatePayload` from the tray and the app menu |
| `on:appearance-changed` | `AppearanceInfo`: system accent and a text colour for it |
| `on:speak` | none; the renderer calls `speak:take` |
| `on:player-command` | `PlayerCommand`: `toggle` or `stop` |
| `on:speak-failed` | `SpeakFailure`: `code` and a displayable `message` |
| `on:export-progress` | `ExportProgressEvent`: `fraction` of the finished inputs |
| `on:menu-command` | `MenuCommand`: a menu item that acts on the page |

A `VoiceRef` is `"<model>:<voice>"` (`shared/voiceRef.ts`). `AppSettings.defaultVoice` and `TtsPreviewRequest.voiceRef` are refs. `TtsRequest`, `AudiobookJob` and `HistoryItem` carry the bare voice id plus an optional `model`; missing means `kokoro`, which keeps old history readable. `SettingsStore` migrates a bare `defaultVoice` at start.

### 3.4 Sidecar Supervisor

`electron/sidecar/SidecarSupervisor.ts`, one instance created in `main.ts`. States: `idle`, `starting`, `running`, `stopping`, `crashed`, `port_in_use`, `error`.

| | Packaged | Development |
|---|---|---|
| Binary | `Resources/sidecar/freekoko-sidecar` | xcodebuild's Debug product if present, else `freekoko-sidecar/.build/debug/freekoko-sidecar`; `FREEKOKO_SIDECAR_BIN` overrides |
| `--resources-dir` | `Resources/kokoro` | `upstream-kokoro/Resources` |
| `--models-dir` | `Resources/models` | `models` |

**Health polling** runs only while `starting`: `GET /health` with a 1 s timeout, from every 250 ms up to every 2 s, for at most 30 s. The first `status: "ok"` with `model_loaded` sets `running`. No other model takes part in it.

**Crash recovery:** an unexpected exit restarts the sidecar after 500, 1000, 2000, 5000 and 10000 ms. After 5 restarts within 60 s it stays `crashed` and sets `gaveUp`, which tells waiting work to give up. While `starting`, three signs set `port_in_use`, without a retry: the line `Error: bind(…(errno: 48)` that the server ends with, an unexpected health response, and a `/health` that has been up for longer than the child. Log lines change the state at no other time, because clients can cause them.

**Watchdog:** a server can lose its listener and live on. While `running`, the supervisor opens a TCP connection every 5 s, and every second after a refusal. Three refusals in a row end the server with SIGKILL, and the crash recovery above follows. Time-outs prove nothing and are ignored. After three such kills without 60 s of stable running it gives up; a start by the user begins anew.

**Port:** `setPort` applies to the next start. If the old port was taken, that start happens at once.

**Errors:** in the state `error`, `errorMessage` is a code (`binary_not_found`, `spawn_failed`, `health_probe_timeout`); the detail is in Logs.

**Stop:** SIGTERM, then SIGKILL after 5 s. Stop also cancels a pending crash restart, and a stop during a restart has the last word. The interface stops and restarts through `stopServer` and `restartServer` (`ipc/handlers.ts`), which ask first if work is running.

### 3.5 State Management

**Renderer shell (`src/App.tsx`).** A sidebar with six entries and the server block (state and one button), the content pane with `ShellNotices` above the views and `ShellStatus`, the shell's polite live region, and one `PlayerBar` in a row of its own across the window. A sidebar entry shows a ring while its job runs, then how it ended until the view is opened.

- A view mounts on its first visit and then stays mounted; the inactive ones are `hidden`. Drafts, streams and scroll state survive a switch. Views therefore cannot use unmounting for cleanup, and window-level keys check that their view is showing (`useRunKeys`).
- `PlayerBar` renders the only `AudioPlayer`. It plays live streams and saved recordings and is driven by `usePlayerStore`. Remounting it during a stream would lose the scheduled audio. History Play is ignored while a generation runs.
- The bar says where a clip came from (`origin`) and leads there. It hides once the clip was heard to its end, except in that view, but stays mounted.
- `App.tsx` holds the `onTtsDone` subscription that adds the finished item to `useHistoryStore`.

**Renderer stores (Zustand, `src/store/`):**

| Store | Holds | Persisted in localStorage |
|---|---|---|
| `useAppStore` | Current tab, server status, audiobook job, re-use request, the shell's notices, ended jobs | `freekoko.app`: tab |
| `useCatalogStore` | Models and voices; refreshed while the server runs until every model has loaded | `freekoko.catalog`: last catalogue |
| `useVoiceStore` | Default voice (mirror of the setting), favourites, recents, filters, parameters per model | `freekoko.voices`: all but the default voice |
| `useDraftStore` | Generate text | `freekoko.draft`, debounced |
| `useStudioStore` | Script blocks, cast, speed, default voice, gap | `freekoko.studio` |
| `useAudiobookStore` | List, folder, titles, book details, kind of output, voice, speed, parameters; one Undo | `freekoko.audiobook`, debounced: all but the Undo |
| `useTextSizeStore` | Size of the reading text | `freekoko.text-size` |
| `usePronunciationDraftStore` | Unsaved rows of the pronunciation list | `freekoko.pronunciation-draft`, debounced |
| `usePlayerStore` | Loaded clip and its origin, live stream, progress, segments and current sentence, queue | no |
| `usePreviewStore` | Voice being auditioned | no |
| `useHistoryStore`, `useLogsStore` | History items, up to 2000 log lines | no |

Every persisted store validates the stored value in `merge` and falls back to its defaults. A failed write (quota) is logged, never thrown (`storage.ts`).

**Styling.** `src/styles/index.css` is the only entry point and assigns every file to one of the layers tokens, base, controls, shell, views. `tokens.css` defines light and dark values with `light-dark()`. The system accent arrives over `on:appearance-changed` and overrides the default blue.

**Main process.** `electron/store/SettingsStore.ts` wraps `electron-store` in `userData`. Defaults: port 5002, `defaultVoice` `kokoro:af_heart`, speed 1.0, `autoStartServer` true, `launchOnLogin` false, `outputDir` `~/Music/freekoko` (the suggested folder for saving; created on first use), `shortcuts`, `pronunciations` and `voiceBlends`. A stored value that fails its validator is repaired on load: invalid list entries are dropped, the rest kept. A `config.json` that can't be read is kept as `config.damaged-<time>.json`, and the app starts with defaults. `launchOnLogin` is read from macOS. The file also holds the window bounds and whether closing has been explained, which are not part of `AppSettings`.

**Window lifecycle (`electron/main.ts`).**

- The window opens at launch unless macOS opened the app at login or to speak a link. Every way to open it goes through `showMainWindow()`.
- The Dock icon shows while the window is open, also when it is covered or minimised (`dockIcon.ts`). `LSUIElement` stays true.
- Closing hides the window; the renderer keeps running. The first time, a message says so. Only Quit destroys it. A full-screen window leaves full screen first.
- Bounds are saved 400 ms after a move or resize and on close. On creation they are fitted to a current display (`windowBounds.ts`; minimum 760 × 520, default 960 × 680).
- A crashed renderer is reloaded, at most 3 times in 60 s (`crashLoopGuard.ts`).
- Quit asks if work is running (`quit.ts`), saves open streams, then stops the sidecar. Signals, logout and shutdown quit without a question.
- Questions go through `ask()` in `question.ts`, which shows the window first. Without a visible window macOS would show them synchronously and block the main process.

### 3.6 History Storage

Location: `userData/history/`, fixed; `outputDir` does not change it. `index.json` holds `HistoryItem[]`, newest first, at most 500; each item has a WAV file named in `wavFilename`.

`electron/history/HistoryStore.ts` writes the index atomically (`index.json.tmp`, then rename) and evicts the oldest items over the limit, deleting their WAVs only after the index is written. An index that can't be read is kept as `index.damaged-<time>.json`; one with unusable entries is copied aside before the first write. A stream that ended early, for whatever reason, is saved with `partial: true` if at least one chunk arrived. `model`, `sampleRate` and `params` are optional; items without them are Kokoro at 24000 Hz.

`segments` is optional too: one entry per sentence with its range in the text and its time in the WAV. Main asks `/tts/plan` before a stream, takes each chunk's time from the received lengths plus the gaps, and shares it among the chunk's sentences by length (`audio/segments.ts`). If the plan fails or its length differs from `totalChunks`, the item has no segments. An aborted stream keeps those it received. A malformed `segments` is stripped on load and the item kept.

### 3.7 Log Capture and Rolling Files

`electron/sidecar/LogCapture.ts` reads the sidecar's stdout and stderr line by line. JSON lines keep their fields. For other lines the level comes from the swift-log prefix (`<timestamp> info <label>:`) if there is one; otherwise stderr means `error` and stdout `info`.

Entries go to a ring buffer of 1000, to the renderer (`on:log-line`), and through `electron-log` to `freekoko-sidecar.log` in `app.getPath('logs')`, rotated at 5 MB. The main process logs to `freekoko-main.log` beside it, through `electron/log.ts`: an error is written as its code, or its class and first stack frame, never its message, which can hold a text or a path made from one. Its warnings and errors, and the supervisor's own events (`server_quit`, `port_in_use`, `server_gave_up`, …), also appear in the Logs view.

### 3.8 Tray Menu

`electron/tray/TrayMenu.ts` rebuilds the menu on every `ServerStatus` change. `buildTrayTemplate` is pure and tested. Top to bottom: a disabled status line, the reason the last speak request failed if there is one, a line per running or unseen job that opens its view, Open freekoko, the server actions that apply in this state (Start Server; Stop Server and Restart Server; or Use Another Port and Try Again), Speak Clipboard, Pause/Resume, Stop Speaking, Logs, Settings…, About freekoko, Quit freekoko. Pause/Resume and Stop Speaking are off without a clip.

The menu bar (`electron/appMenu.ts`) is rebuilt when the page reports a new `MenuState`. Its commands reach the page as `on:menu-command`.

Icons: `tray-idle.png` for idle and starting, `tray-running.png` for running and stopping, `tray-error.png` for crashed, port in use and error.

### 3.9 Speak Path

`electron/speak/`. Sources: global shortcuts (speak clipboard, speak selection, toggle, stop), the tray, and `freekoko://speak?text=…&voice=…&speed=…`, `freekoko://toggle`, `freekoko://stop`. `SpeakFeature` turns them into calls; `SpeakService.request` brings the text to the renderer, which owns the only player:

1. **Validate.** Control characters are removed. Limits: 8000 characters from a link, 200,000 from clipboard or selection.
2. **Ensure server.** `idle`, `crashed` and `error` start it; `starting` waits, for up to 90 s. `port_in_use`, `stopping`, a crash loop and the timeout fail.
3. **Pending.** One request is kept, the newest wins. The window is created hidden if there is none and is never shown; a crashed renderer is reloaded. Main sends the bare `on:speak`.
4. **Taken.** The renderer calls `speak:take` on `on:speak` and once on mount, then streams through `tts:generate-stream`. A request not taken within 30 s fails (`window_unavailable`).

Speech from outside replaces what is being generated. If that was the user's own text, the shell says so and offers Generate Again; the part made so far is in History.

A failure beeps, shows its reason in the tray and goes out as `on:speak-failed`. Stop also cancels a request that is still waiting. A link that arrives before start-up is finished is queued.

**Speak selection** needs the Accessibility permission. It saves the clipboard, clears it, posts ⌘C to the frontmost app, reads the result for up to 600 ms and puts the clipboard back. It has no default shortcut. `speakSelection.ts` is self-contained so that it can be removed.

**CLI.** `resources/cli/freekoko` talks to the HTTP API directly, not through this path. `cli:install` links it into the first writable of `/usr/local/bin` and `/opt/homebrew/bin`, else `~/.local/bin`. It replaces only links to a copy of itself.

### 3.10 Export Pipeline

`electron/export/encodeRunner.ts` spawns `<sidecar binary> encode`, writes the manifest to stdin and reads JSON lines. One encode runs at a time across the app: a second call rejects with `export_busy`, or waits if it asks to (the audiobook does). Cancel sends SIGTERM and settles once the child has closed; after 5 s it sends SIGKILL.

- `history:export`: `m4a` and `flac` through the encoder. `srt` and `vtt` are written by `subtitles.ts`, one cue per segment; items without segments fail with `no_segments`.
- `studio:export`: the blocks' WAVs in order with `gapMs` between them, as `wav`, `m4a` or `flac`.

### 3.11 Import and Audiobook

`document:import` (`electron/import/`) reads by extension: `txt` and `md` directly, `docx`, `doc`, `rtf`, `odt`, `html` and `htm` through `/usr/bin/textutil`, `pdf` and `epub` through `freekoko-sidecar extract`. Text without structure is split at "Chapter"/"Kapitel"/"Part"/"Teil" lines, else into parts of about 20,000 characters. Chapters over 30,000 characters are split too, because the job holds a chapter's audio in memory.

Limits: 50 MB for PDF and EPUB, 20 MB for the `textutil` formats, 5 MB for text and Markdown, 5 million characters, 2000 chapters, 60 s. Errors: `import_unsupported`, `import_empty`, `import_no_text`, `import_file_too_large`, `import_too_long`, `import_too_complex`, `import_protected`, `import_damaged`, `import_not_found`, `import_failed`. An EPUB that lacks sections of its reading order is imported without them, and `ImportedBook.missingSections` names them.

Chapters are staged as `userData/imports/<uuid>/NNN_<slug>.txt`, and the job takes those paths like any other text files. Imports older than 7 days are removed at the next import, except those whose chapters are still in use (`keep`).

The audiobook job (`electron/ipc/audiobook.ts`) names files after the chapter titles and skips a chapter only if `<outDir>/.freekoko-audiobook.json` lists its audio with the hash of the same text and synthesis options. Audio found under another name is moved to the new one, or copied if it may belong to another list. If files that hold something else would be replaced, the job does nothing and returns their names in `replaces`; it goes ahead when they come back in `replace`.

**A lost server** does not end the job. It sets `waitingForServer`, waits until the supervisor has the server back and the voice's model is loaded, and starts the chapter again. A chapter that loses the server three times fails (`chapter_stops_server`) and the next one follows. If the user stopped the server or the supervisor gave up, the job ends with `sidecar_unreachable`. Other failures of one chapter: `chapter_changed` (the text is no longer the planned one) and `chapter_in_the_way` (a file took its name since).

**Output.** With `book`, the WAVs go into `<title> chapters/`, and once every file is done or skipped they are bound into one M4B with a chapter per file; `AudiobookState.book` goes from `encoding` to `done` or `error`. An M4B made from other chapters is kept and the new one gets a number. A failed encode leaves the WAVs, so starting the job again repeats only that step.

---

## 4. Views

The original wireframes no longer match the app. Design intent is in `.planning/PRD-redesign-multimodel.md` §5; the code is in `freekoko-app/src/views/`.

- **Generate:** text, voice picker, speed and the parameters of the voice's model. Streams through `tts:generate-stream`; the player bar plays it. While reading along, `components/Reader.tsx` replaces the text field: it shows the clip's text and marks the current sentence, and a click seeks.
- **Studio:** a script of blocks, each with a speaker; the cast maps speakers to voices. Each block is a history item, made again only when its text, voice or options changed. A run that loses the server waits for it and tries the block again, up to three times.
- **Audiobook:** text files or an imported book to numbered WAVs with one voice, optionally bound into one M4B. The list is saved and has its own voice and speed. The job lives in the main process.
- **History:** recordings by day, 50 per page, with a search over their text; play, re-use text, save as WAV, M4A, FLAC, SRT or VTT, delete.
- **Logs:** virtual list with a level filter, following new lines; copy all, show the file in Finder.
- **Settings:** five panes: General (voice and speed, saving, startup), Pronunciation, Shortcuts, Advanced (speech server, other apps and scripts), About. `setTab('settings', section)` opens a section; `server` also selects the port.

**Voice picker** (`components/VoicePicker.tsx`, `lib/voiceCatalog.ts`): a popover with search, language and gender filters, favourites, recents, audition and saved blends (`BlendDialog.tsx`). A search covers all voices and languages; the gender filter still applies. A model with recommended voices lists only those until Show All is pressed. Parameter controls (`ParamField.tsx`) are built from what `/models` reports.

---

## 5. Build and Packaging Pipeline

### 5.1 Root Makefile

See the root `Makefile`; the targets are described in `CLAUDE.md`. Points that matter for the design:

- `sidecar` uses `xcodebuild`, because only that compiles MLX's Metal kernels. It stages the binary and `mlx.metallib` in `.build/arm64-apple-macosx/release/`.
- `sidecar`, `dev` and `test` first run `scripts/fetch-onnxruntime.sh`, because `Package.swift` refers to `Vendor/onnxruntime.xcframework` by path.
- `dmg` fails if a file of either model is missing; `dmg-dir` does not check.
- `download-models` fetches both models, pinned by SHA-256.

### 5.2 Electron Builder Configuration

See `freekoko-app/electron-builder.yml`. `hardenedRuntime` must stay false (R2). `extraResources` maps to `Contents/Resources/`:

| Source | Destination |
|---|---|
| release sidecar binary | `sidecar/freekoko-sidecar` |
| Kokoro weights, `voices/`, `config.json` | `kokoro/` |
| `models/kartoffel-nano/`, files listed one by one | `models/kartoffel-nano/` |
| `NOTICE.md` | `NOTICE.md` |
| `resources/tray/*.png` | `tray/` |
| `resources/cli/freekoko` | `cli/freekoko`, executable |

`protocols` registers the `freekoko` URL scheme.

`build/after-pack.cjs` adds `mlx.metallib` and the Swift resource bundles next to the binary and signs it ad hoc. ONNX Runtime is linked statically and adds no file.

### 5.3 Entitlements

`freekoko-app/build/entitlements.mac.plist`:
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
</dict>
</plist>
```

`allow-jit` is required because MLX uses JIT compilation for GPU kernel fusion. `disable-library-validation` is required because the Swift binary links MLX dylibs that are not Apple-signed. These entitlements make notarization impossible — this is intentional and documented. Users bypass Gatekeeper with `xattr -cr freekoko.app` or via System Settings > Privacy & Security > Open Anyway. The README and the DMG's `install.sh` script must include these instructions.

### 5.4 `electron-vite` Build Targets

`freekoko-app/electron.vite.config.ts` uses `electron-vite` to produce three separate build outputs:
- `out/main/index.js` — main process (Node.js CommonJS, no bundling of `electron` itself)
- `out/preload/index.js` — preload script (Node.js target, `contextIsolation: true`)
- `out/renderer/index.html` — renderer bundle (browser target, React, CSS modules)

`electron-builder` picks up all three via `files: ["out/**/*"]`. Source maps are excluded from the final DMG (`!**/*.map`).

### 5.5 GitHub Actions Release Workflow

`.github/workflows/release.yml` (triggers on `git tag v*`) restores both models from a cache keyed on `scripts/model-checksums*.txt` (or downloads them), fetches ONNX Runtime, builds the sidecar and the DMG, and attaches it to the GitHub Release. `ci.yml` also fetches ONNX Runtime, runs the tests, and builds an unpacked `.app` in which it checks for the sidecar, `mlx.metallib`, `acoustic.onnx` and `NOTICE.md`.

---

## 6. Phase Breakdown

The original plan of April 2026, kept as history.

### P1 — Swift Sidecar MVP
**Goal:** Functional 3-endpoint HTTP API returning real WAV audio from the Kokoro engine.

Deliverables:
- [ ] `freekoko-sidecar/Package.swift` — Hummingbird 2 + swift-argument-parser + upstream-kokoro local path dep
- [ ] `main.swift` — argument parsing, `EngineWrapper.initialize()`, `Server().run()`
- [ ] `Server.swift` — Hummingbird `Application`, route registration for all 3 endpoints
- [ ] `Engine/EngineWrapper.swift` — calls `KokoroEngine.shared.loadModel(from:)` at startup, exposes `isReady`, `availableVoices()`, `generate(text:voice:speed:) async throws -> [Float]`
- [ ] `Audio/WAVEncoder.swift` — pure Swift RIFF encoder, tested
- [ ] `Audio/TextChunker.swift` — NLTokenizer sentence splitting, 400-char target, retry on tooManyTokens
- [ ] `Handlers/TTSHandler.swift` — request decode, validate, chunk, generate, encode, respond
- [ ] `Handlers/VoicesHandler.swift` — return filtered voice list as JSON
- [ ] `Handlers/HealthHandler.swift` — return status JSON, 200/503
- [ ] `Logging/JSONLogger.swift` — newline-delimited JSON output
- [ ] `Tests/WAVEncoderTests.swift` — verify RIFF header bytes, sample count
- [ ] `Tests/TextChunkerTests.swift` — boundary cases: empty string, single long sentence, 8000-char input, URL-heavy text

Acceptance criteria:
- `curl -X POST localhost:5002/tts -H 'Content-Type: application/json' -d '{"text":"Hello world","voice":"af_heart","speed":1.0}' --output test.wav` produces a valid WAV playable in QuickTime
- `curl localhost:5002/voices` returns 36 voices as JSON (or fewer if embeddings are missing)
- `curl localhost:5002/health` returns `{"status":"ok","model_loaded":true,...}`
- 2000-character input generates audio without `tooManyTokens` error
- Unknown voice ID returns 400 JSON error
- Binary exits cleanly on SIGTERM with `shutdown_complete` log line

Can parallelize with: P2 (Electron shell can start against a stub HTTP server)

---

### P2 — Electron Shell
**Goal:** Electron app with working sidecar lifecycle management and IPC skeleton.

Deliverables:
- [ ] `package.json` with all dependencies locked
- [ ] `electron/main.ts` — app init, `app.dock.hide()`, BrowserWindow (lazy, `show: false`), IPC handler registration, `before-quit` cleanup
- [ ] `electron/preload.ts` — `contextBridge.exposeInMainWorld('electronAPI', {...})` exposing all channels
- [ ] `electron/ipc/handlers.ts` — all `ipcMain.handle()` registrations, wired to Supervisor/SettingsStore/HistoryStore
- [ ] `electron/sidecar/SidecarSupervisor.ts` — full spawn/health/backoff/restart/stop implementation
- [ ] `electron/sidecar/SidecarClient.ts` — `fetchTTS()`, `fetchVoices()`, `fetchHealth()` with proper error handling
- [ ] `electron/sidecar/LogCapture.ts` — readline interface, JSON parse, ring buffer, file writer
- [ ] `electron/store/SettingsStore.ts` — electron-store wrapper with typed defaults
- [ ] `electron/tray/TrayMenu.ts` — all 4 state menus, icon switching
- [ ] `src/main.tsx` + `src/App.tsx` — React root with tab shell and `StatusBadge`
- [ ] `src/lib/ipc.ts` — typed invoke/on wrappers
- [ ] `src/store/useAppStore.ts` + `useHistoryStore.ts` + `useLogsStore.ts`
- [ ] `src/hooks/useSidecar.ts` — subscribes to `on:server-status`, updates store

Acceptance criteria:
- `make dev` starts sidecar and Electron app; tray icon appears
- "Start Server" → sidecar spawns → health check succeeds → tray icon turns green
- "Stop Server" → SIGTERM → sidecar exits → tray icon turns grey
- `kill -9 <sidecar_pid>` → supervisor detects exit → restarts within 2 seconds
- `on:server-status` events reach the renderer and update `StatusBadge`
- Logs view shows real sidecar stdout in real time

Can parallelize with: P1 (during P2, stub the sidecar with a canned HTTP server)

---

### P3 — Generate View
**Goal:** Full TTS generation from the GUI, with inline playback and history saving.

Deliverables:
- [ ] `src/views/GenerateView.tsx` — textarea, voice selector, speed slider, Generate button, loading state, progress indicator for multi-chunk
- [ ] `src/components/VoiceSelector.tsx` — `<select>` with `<optgroup>` per language, sorted quality-A first, female before male
- [ ] `src/components/SpeedSlider.tsx` — range input 0.5–2.0, step 0.1, live value display
- [ ] `src/components/AudioPlayer.tsx` — HTML5 `<audio>` element, `src` set to `URL.createObjectURL(blob)` from WAV bytes read via `fs.readFileSync` in main process; clean up blob URL on unmount
- [ ] `tts:generate` IPC handler — calls `SidecarClient.fetchTTS()`, saves WAV via `HistoryStore.add()`, emits `on:tts-progress` per chunk, returns `TtsResult`
- [ ] `electron/history/HistoryStore.ts` — full implementation: UUID generation, WAV write, index prepend, trim to 500, atomic index write

Acceptance criteria:
- Type text, select voice, click Generate — audio plays inline within ~500ms for short phrases on M1
- Generated WAV is saved to `userData/history/`
- Character counter correct; Generate disabled when empty or >8000 chars
- Multi-chunk text shows "Generating… (N of M)" progress
- Voice dropdown correctly grouped and ordered

Can parallelize with: P4 (history view reads from same HistoryStore)

---

### P4 — History and Logs Views
**Goal:** Browse and replay past generations; real-time log streaming.

Deliverables:
- [ ] `src/views/HistoryView.tsx` — paginated list with "Clear All" confirmation
- [ ] `src/components/HistoryItem.tsx` — timestamp, voice badge, text preview, mini audio player, Replay/Re-use/Save/Delete buttons
- [ ] `history:list` + `history:delete` + `history:save-wav` IPC handler implementations
- [ ] "Re-use Text" → navigate to GenerateView with text and voice pre-filled via Zustand action
- [ ] `src/views/LogsView.tsx` — CSS-based virtual scroll (fixed row height, `overflow-y: auto`); auto-scroll behavior
- [ ] `src/components/LogLine.tsx` — level-colored, monospace timestamp column
- [ ] `on:log-line` → `useLogsStore.append()` in `useSidecar.ts` hook
- [ ] Auto-scroll pause: store a `userScrolled: boolean` ref; reset on new log line if ref is false

Acceptance criteria:
- History loads on mount; all entries from `index.json` displayed
- Delete removes WAV file and refreshes list without full remount
- Re-use pre-fills GenerateView correctly
- Logs view auto-scrolls to latest; pauses when user scrolls up; resumes on scroll-to-bottom
- 1000-line ring buffer holds; older lines are dropped silently

Can parallelize with: P5

---

### P5 — Settings, Tray Polish, System Integration
**Goal:** Complete settings persistence, all tray states correct, launch-at-login, macOS version guard.

Deliverables:
- [ ] `src/views/SettingsView.tsx` — full form, save-on-blur, port change warning banner
- [ ] `settings:get` + `settings:set` IPC handlers — persist, broadcast `on:settings-changed`
- [ ] `launchOnLogin` → `app.setLoginItemSettings({ openAtLogin: value })`
- [ ] `autoStartServer` → checked in `main.ts` `app.whenReady()` to auto-call `supervisor.start()`
- [ ] macOS version guard in `main.ts` — check `os.release()` before spawning; show `dialog.showErrorBox` and quit if macOS < 15 (Darwin kernel < 24)
- [ ] Intel Mac guard — check `process.arch !== 'arm64'`; same error dialog
- [ ] About dialog — `dialog.showMessageBox` or rendered in SettingsView
- [ ] Tray error state — permanent error when port_in_use detected; error message shown in tray label

Acceptance criteria:
- All settings persist across app restarts
- Launch-at-login toggle works without additional system config
- Auto-start server triggers within 3 seconds of app launch
- On macOS 14 or Intel: friendly error dialog, app quits cleanly
- Tray shows correct icon and label in all 4 states

Can parallelize with: P4

---

### P6 — Packaging and Distribution
**Goal:** Reproducible DMG build, GitHub Actions release, user-facing documentation.

Deliverables:
- [ ] `electron-builder.yml` — complete, all extraResources verified
- [ ] `resources/entitlements.mac.plist` — JIT + library validation entries
- [ ] App icon set (`AppIcon.icns` with all required sizes: 16, 32, 128, 256, 512, 1024)
- [ ] Tray icon PNGs at 22×22 and 44×44 (Retina) for all 4 states
- [ ] `make dmg` — verified end-to-end on clean macOS 15 arm64 machine
- [ ] `scripts/download-models.sh` — verify or reuse upstream script; add SHA256 checksum verification
- [ ] `.github/workflows/release.yml` — triggered on `v*` tag; runs `make dmg`; uploads DMG artifact
- [ ] `README.md` — prerequisites, `make download-models`, `make dev`, `make dmg`, Gatekeeper bypass, troubleshooting
- [ ] `INSTALL.md` — end-user install: download DMG, drag to Applications, `xattr -cr`, launch

Acceptance criteria:
- DMG produced from a CI runner (GitHub Actions macOS-latest arm64) without manual steps
- Installed app launches, tray icon appears, server starts, TTS generates audio from curl
- All 36 voices available in GUI dropdown
- `xattr -cr freekoko.app` documented in README; app opens after it

Can parallelize with: Nothing — all previous phases must complete first

---

## 7. Risk Register

### R1 — `Bundle.module` fails for CLI executable target
**Severity: Critical**

`KokoroConfig.loadConfig()` calls `Bundle.module.url(forResource:)` which requires a `.bundle` resource directory alongside the executable. For a Swift Package Manager executable target, `Bundle.module` resolves correctly only if the package's resources are embedded in a `.resources` bundle at the same path as the binary. If `freekoko-sidecar` does not correctly inherit the `KokoroSwift` library's `Resources/config.json`, the engine init will crash with a force-unwrap at `KokoroConfig.swift:158`.

**Mitigation:** Verify in P1 by running the compiled binary from an unrelated working directory. If `Bundle.module` fails for the library bundle, set the environment variable `KOKORO_CONFIG_PATH` before spawning (Electron injects it, the sidecar reads it, passes it explicitly to `KokoroConfig.loadConfig()`). A one-line patch to `KokoroConfig.loadConfig()` to check an env var before `Bundle.module` is the fallback. Test this during P1 acceptance.

### R2 — MLX JIT blocked by Electron hardened runtime
**Severity: Critical**

Electron enables macOS hardened runtime by default. MLX's GPU kernel fusion requires JIT (`com.apple.security.cs.allow-jit`). With hardened runtime enabled and the JIT entitlement absent or not applied to the child process, the Swift sidecar crashes on first MLX operation.

**Mitigation:** Set `hardenedRuntime: false` in `electron-builder.yml` (Section 5.2). This is not a workaround — it is the correct setting for an unsigned open-source build that bundles MLX. Document clearly in README: "freekoko is unsigned and requires bypassing Gatekeeper." Monitor Apple's policy changes; if a future macOS requires hardened runtime for child processes to inherit entitlements, evaluate re-entitling the sidecar binary separately rather than the Electron app.

### R3 — Model weights absent at DMG build time
**Severity: High**

`kokoro-v1_0.safetensors` (~165MB) and `voices/*.safetensors` (~165MB) are not in git. If the CI runner builds the DMG without pre-downloading them, `electron-builder` copies empty or missing source paths and produces a DMG that launches but fails TTS with `modelLoadError`. The failure is silent — `electron-builder` does not error on missing `extraResources` sources.

**Mitigation:** `make dmg` checks every model file before packaging. `make dmg-dir` does not, so CI's packaging job downloads the models and checks the packaged app for the Kartoffel model.

### R4 — Long-text latency with no UI feedback
**Severity: Medium**

A 2000-character input produces approximately 5 sequential synthesis calls. On M2 at ~300ms each, that is 1.5 seconds. On M1 under thermal load, potentially 3–4 seconds. The GUI shows no progress during this period, appearing frozen.

**Mitigation:** Generate streams, so speech starts after the first chunk, and the player bar counts the parts. A Studio run shows the block and moves its progress bar while one is being made. An audiobook shows chapter, part and the estimated time left. None of this work has a total deadline.

### R5 — Voice embedding missing for specific voices
**Severity: Medium**

`Constants.availableVoices` defines 36 voices, but `voices/` may contain fewer `.safetensors` files (e.g., user downloads a partial set, or upstream adds voices before the model archive is updated). `GET /voices` returning 36 voices when only 28 embeddings are loaded causes silent 400 errors on voices the GUI claimed were available.

**Mitigation:** `KokoroTTSEngine.voices()` reports only voices whose embedding was loaded, and `TTSHandler` validates against that list. `/voices` without `model` returns the whole catalogue with an `available` flag; `/voices?model=kokoro` returns only usable voices.

### R6 — Sidecar orphaned on Electron force-quit
**Severity: Medium**

If Electron is killed via `kill -9` (force quit, crash), the `before-quit` and `will-quit` handlers never fire. The sidecar continues running as an orphaned process on port 5002, blocking future app launches.

**Mitigation:** The app starts the sidecar with `--exit-with-parent`: it watches its parent and exits as soon as that dies, even by SIGKILL. The supervisor also kills it on `process.on('exit')`. A sidecar started by hand without the flag is not detected as an orphan; it holds the port, which leads to R9.

### R7 — React renderer / main process type drift
**Severity: Medium**

IPC payload types defined in `electron/types.ts` are manually re-declared (or `import type`-d) in the renderer. As the app evolves, these drift: a field added to `TtsResult` in main is not added to the renderer's copy, causing silent `undefined` accesses that TypeScript cannot catch across the process boundary.

**Mitigation:** All shared types live once in `freekoko-app/shared/types.ts`, imported by main, preload and renderer through the `@shared` alias. `npm run typecheck` covers both tsconfigs.

### R8 — macOS version compatibility (macOS 15 hard requirement)
**Severity: Medium**

`LocalPackages/kokoro-ios/Package.swift` targets `.macOS(.v15)`. Users on macOS 13 or 14 will encounter a cryptic crash when the Swift binary loads the `KokoroSwift` framework, not a useful error message.

**Mitigation:** `main.ts` checks `os.release()` before spawning the sidecar. Darwin kernel 24.x = macOS 15; anything below 24 triggers a `dialog.showErrorBox("freekoko requires macOS 15 Sequoia or later. Your Mac is running an older version of macOS.", "")` and calls `app.quit()`. This guard is a P5 acceptance criterion. The README prominently lists the macOS 15 requirement.

### R9 — Port 5002 conflict
**Severity: Low**

Port 5002 may be in use by another process. The sidecar fails to bind, exits with non-zero code, and `SidecarSupervisor` enters an infinite restart loop.

**Mitigation:** The supervisor recognises a taken port only while the server starts and goes to `port_in_use` without retrying (§3.4). **Use Another Port** finds the next free one, saves it and starts the server. Programs that use the API must then be given the new port. What a client sends can't cause this state, because log lines count only during the start.

### R10 — `tooManyTokens` for dense non-Latin text
**Severity: Low**

The 400-character chunk target is calibrated for English. Japanese or Chinese text produces more tokens per character (ideographic characters may expand to multiple phoneme tokens). A 400-character Japanese chunk could exceed 510 tokens.

**Mitigation:** `KokoroTTSEngine` halves a piece that has too many tokens, or too many predicted frames, and joins the results; at depth 8 it gives up on the piece and returns 0.1 s of silence. No Japanese or Chinese voice is offered.

### R11 — Hostile documents
**Severity: Medium**

EPUB, PDF and office files come from anywhere. A ZIP bomb, deeply nested markup or a huge PDF can exhaust memory, hang, or crash the parser.

**Mitigation:** Parsing runs in a child process (`extract` or `textutil`), never in the server or the main process. `DocExtract` limits pages, entries, bytes, nesting, text, time and memory; the app limits file size, output and run time and kills the child after 60 s. Exceeding a limit, or a wrong checksum, is an error, never a shortened book. A section that the file itself lacks is skipped and reported.

### R12 — Web pages can reach localhost and the URL scheme
**Severity: Medium**

The API has no authentication, and any page can send a POST to `127.0.0.1` or open a `freekoko://` link. It can make the Mac compute or speak.

**Mitigation:** The front door refuses a foreign `Host` (a page whose name was made to resolve to 127.0.0.1), a foreign `Origin`, and a POST that is not JSON (§2.3). No endpoint takes a file path and none sends CORS headers, so a page cannot read answers. A link can only speak (8000 characters), toggle and stop; neither its text nor its values are logged. Not tested with real browsers. What a local program can still do is R15.

### R13 — Speak selection touches the clipboard
**Severity: Medium**

The feature empties the clipboard for a moment and restores only text, HTML, RTF and images.

**Mitigation:** It refuses with `clipboard_busy` when the clipboard holds files or nothing it can save. Private formats beside text or an image are given up knowingly, because many apps add some to ordinary text. It never runs twice at once, and restores even when copying fails. It is unbound by default and needs the Accessibility permission. Clipboard managers may still record the change.

### R14 — Behaviour only a packaged build can show
**Severity: Medium**

URL scheme registration, the CLI inside `Contents/Resources`, the `xcodebuild` link with PDFKit and AVFoundation, and the Accessibility grant of an ad-hoc signed app cannot be checked on the development machine, which has no Metal Toolchain.

**Mitigation:** Check them by hand on a CI-built `.app` before a release. The lists are in `.planning/PRD-voice-layer.md` §9 and `freekoko-app/NOTES.md` ("Not verified on the development Mac").

### R15 — A local program can occupy the server
**Severity: Low**

There is no password. A program on this Mac can keep the engine busy, open every connection, or send requests and leave.

**Mitigation:** Connections, the time to send a request, text in progress, the length of an answer, and parallel large jobs are bounded; when all places are taken, a client that has read nothing for 60 s is closed (`freekoko-sidecar/NOTES.md` §14). Abandoned work is bounded, not cancelled, so the server can answer `server_busy` for a while: accepted.

### R16 — A Swift compatibility library missing from the package
**Severity: High**

Xcode 26 and later link `@rpath/libswiftCompatibilitySpan.dylib` into the server (weakly in the release build, strongly in a debug build). The build finds it in the toolchain; macOS 15 has no such file, and Xcode embeds it only into app bundles it builds itself. Without it the server does not start, or ends at the first use of the type.

**Mitigation:** `build/after-pack.cjs` (`bundleRpathDylibs`) copies every `@rpath/*.dylib` the binary names from the toolchain next to the binary. The packaging job of `ci.yml` and `release.yml` check that each one is in the package and then start the packaged binary (`extract` without a file, exit 2) on the `macos-15` runner, the oldest system we support. The release is published only after that step.

---

## 8. Out of Scope for v1

These are explicitly deferred. Including any of them risks missing the P6 shipping milestone.

| Feature | Notes |
|---|---|
| **Voice cloning** | Requires speaker encoder, fine-tuning pipeline, voice management UX. Post-v1. |
| **SSML support** | The upstream `SSMLParser.swift` exists for the AudioUnit extension only. v1 accepts plain text; SSML tags are stripped. |
| **Windows / Linux** | MLX is Apple Silicon only. Out of scope permanently unless the inference backend is replaced with ONNX. |
| **Intel Mac support** | MLX does not run on x86_64. Users on Intel Macs receive a clear error dialog and are directed to the README. Not fixable without an ONNX CPU backend swap. |
| **Auto-updater** | `electron-updater` requires code signing and a release server. Unsigned open-source builds update by downloading a new DMG from GitHub Releases. |
| **Crash reporting / telemetry** | Zero network egress is a core design principle. No Sentry, no analytics, no opt-in telemetry. |
| **Batch API** | `POST /tts/batch` accepting an array of texts. Not in v1; callers make sequential requests. |
| **MP3 and Opus output** | macOS has no MP3 encoder. WAV, M4A, M4B, FLAC and raw AAC are supported. |
| **macOS system TTS integration** | The upstream AudioUnit extension (AVSpeechSynthesisProviderAudioUnit) is not included. freekoko exposes HTTP only. |
| **French, Hindi, Japanese, Mandarin voices** | The PRD mentions these languages; they are not in `Constants.availableVoices` in the current upstream. Freekoko ships whatever voices the upstream library supports; expanding the voice set requires upstream changes. |

---

## Appendix A: Voice Catalog

36 voices from `upstream-kokoro/Shared/Constants.swift:119–169`:

| ID | Name | Language | Gender | Quality |
|---|---|---|---|---|
| af_alloy | Alloy | en-US | Female | A |
| af_aoede | Aoede | en-US | Female | B |
| af_bella | Bella | en-US | Female | A |
| af_heart | Heart | en-US | Female | A |
| af_jessica | Jessica | en-US | Female | B |
| af_kore | Kore | en-US | Female | B |
| af_nicole | Nicole | en-US | Female | A |
| af_nova | Nova | en-US | Female | A |
| af_river | River | en-US | Female | B |
| af_sarah | Sarah | en-US | Female | A |
| af_sky | Sky | en-US | Female | A |
| am_adam | Adam | en-US | Male | A |
| am_echo | Echo | en-US | Male | B |
| am_eric | Eric | en-US | Male | B |
| am_fenrir | Fenrir | en-US | Male | B |
| am_liam | Liam | en-US | Male | B |
| am_michael | Michael | en-US | Male | A |
| am_onyx | Onyx | en-US | Male | B |
| am_puck | Puck | en-US | Male | B |
| am_santa | Santa | en-US | Male | B |
| bf_alice | Alice | en-GB | Female | A |
| bf_emma | Emma | en-GB | Female | B |
| bf_isabella | Isabella | en-GB | Female | B |
| bf_lily | Lily | en-GB | Female | B |
| bm_daniel | Daniel | en-GB | Male | A |
| bm_fable | Fable | en-GB | Male | B |
| bm_george | George | en-GB | Male | B |
| bm_lewis | Lewis | en-GB | Male | B |
| ef_dora | Dora | es-ES | Female | B |
| em_alex | Alex | es-ES | Male | B |
| em_santa | Santa | es-ES | Male | B |
| if_sara | Sara | it-IT | Female | B |
| im_nicola | Nicola | it-IT | Male | B |
| pf_dora | Dora | pt-BR | Female | B |
| pm_alex | Alex | pt-BR | Male | B |
| pm_santa | Santa | pt-BR | Male | B |

Default voice: `af_heart`. Language detection from voice ID prefix: `a`→en-US, `b`→en-GB, `e`→es-ES, `i`→it-IT, `p`→pt-BR (source: `KokoroEngine.swift:71–80`).

---

## Appendix B: Absolute File Path Reference

| Purpose | Absolute Path |
|---|---|
| KokoroEngine actor | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/Shared/KokoroEngine.swift` |
| Voice catalog + constants | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/Shared/Constants.swift` |
| KokoroTTS public API + maxTokenCount | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/LocalPackages/kokoro-ios/Sources/KokoroSwift/TTSEngine/KokoroTTS.swift` |
| WAV encoding reference (VoiceManager) | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/KokoroVoice/VoiceManager.swift` |
| Upstream Package.swift (platform req) | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/LocalPackages/kokoro-ios/Package.swift` |
| Model config JSON | `/Users/tag/Documents/workspace-playground/freekoko/upstream-kokoro/LocalPackages/kokoro-ios/Resources/config.json` |
| Sidecar package root | `/Users/tag/Documents/workspace-playground/freekoko/freekoko-sidecar/Package.swift` |
| Electron app root | `/Users/tag/Documents/workspace-playground/freekoko/freekoko-app/package.json` |
| Root Makefile | `/Users/tag/Documents/workspace-playground/freekoko/Makefile` |
| This document | `/Users/tag/Documents/workspace-playground/freekoko/.planning/ARCHITECTURE.md` |
```

---

To save this document:

```bash
mkdir -p /Users/tag/Documents/workspace-playground/freekoko/.planning
# then paste the content above into the file