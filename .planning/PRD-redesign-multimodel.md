# PRD: UI redesign and multi-model support (Kartoffel-TinyVoca-Nano first)

| | |
|---|---|
| Status | Approved by owner 2026-12-29; implementation in progress (lanes in section 6.1) |
| Date | 2026-12-29 |
| Scope | `freekoko-app/` (full renderer redesign, window model, IPC additions), `freekoko-sidecar/` (engine seam, second engine), `scripts/`, `Makefile`, packaging |
| Platform | macOS 15+, Apple Silicon only |
| Supersedes | Nothing. `.planning/ARCHITECTURE.md` stays the source of truth for supervisor lifecycle and the stream wire format; update it as milestones land (section 9.4). |

## 0. How to use this document

This PRD is written so an implementing agent needs no further research. Decisions are made; where the owner may want to overrule one, it is listed in section 8 with the default this document assumes.

Confidence markers on facts:

- **[V]** verified by reading the file, inspecting the artefact, or checking the live source on 2026-12-29.
- **[I]** inference from verified facts; not tested.
- **[T]** third-party claim, not re-verified.

Rules that override anything below if they conflict: the invariants in the repo `CLAUDE.md` (hardened runtime off, `LSUIElement`, tray PNGs in `extraResources`, `mlx.metallib` and Swift bundles next to the sidecar, static MLX linking, local-only networking, no dependency that needs a signing certificate, `shared/types.ts` additive only, IPC channels kept in sync across `shared/types.ts`, `preload.ts`, `src/lib/ipc.ts`).

Paths are relative to the repo root unless they start with `src/` or `electron/`, which are relative to `freekoko-app/`.

---

## 1. Summary

Two changes, designed together because the second forces the first:

1. **Multi-model.** The sidecar hosts N engines behind one HTTP API. The first new engine is the German model Kartoffel-TinyVoca-Nano (74 voices, emotion control). Kokoro stays the default and every existing API call keeps its exact behaviour.
2. **UI redesign.** The window becomes a native-feeling Mac utility: sidebar navigation, system appearance and accent, state that survives view switches and window close, one audio player, in-window server control, and a voice picker that works for 92 voices across two models.

### Goals

- G1. A German speaker can pick a German voice, set an emotion, generate, stream, save and batch-convert, with the same reliability as Kokoro today.
- G2. `POST /tts` and `POST /tts/stream` without a `model` field are byte-compatible with today.
- G3. Adding a third model later means: one Swift type conforming to `TTSEngine`, one asset manifest, one `extraResources` entry. No renderer changes for a model whose parameters fit the typed-parameter schema.
- G4. No draft, stream or job UI is lost by switching views or closing the window.
- G5. The app follows system light/dark and accent, and every status is expressed in words with an action.
- G6. All feature inventory in section 5.5 is preserved.

### Non-goals

- Model download manager. Both models ship in the DMG.
- Unloading models or making Kokoro optional. Kokoro remains a hard dependency of sidecar start-up.
- German UI localisation, auto-detecting the text language, a theme switcher.
- A UI, animation or icon library. Plain CSS with tokens.
- Seeking during streaming, or any change to the stream wire format.
- Notarisation or hardened runtime.
- Waveform display, history search, drag-to-reorder, tray job progress.
- Voice cloning, or the larger Kartoffel siblings (Small, Piko).

---

## 2. Decisions at a glance

| # | Decision | Reason |
|---|---|---|
| D1 | Kartoffel runs through **ONNX Runtime, statically linked, CPU provider**, using the author's published graphs. Fallback: port the network to MLX Swift from `model.safetensors`. A half-day spike (M0) decides. | Lowest parity risk; the model had four releases in eight days, so consuming a graph contract beats re-porting internals. |
| D2 | The German G2P (`dizione`) is **ported to Swift** as its own SwiftPM target. Fallback: host the existing TypeScript port in system JavaScriptCore. | No Python at runtime; no Swift or C German G2P with this phone set exists; espeak-ng is GPL and the model was trained on dizione phones. |
| D3 | Model id is `kartoffel-nano`; Kokoro is `kokoro`. | Siblings exist (Small, Piko); the suffix costs nothing. |
| D4 | HTTP stays additive: optional `model` and `params` on the TTS routes, new `GET /models`, `GET /voices?model=`. Omitted `model` means Kokoro. | G2. |
| D5 | Extra parameters are described by the sidecar as a typed list (`enum` or `number`), rendered generically by the app. Speed stays a first-class field with the global range 0.5 to 2.0. | G3 without a plugin system. |
| D6 | Kokoro loads eagerly before bind (unchanged). Other engines load in a background task after bind; failure is non-fatal and reported per model. | Keeps the 30 s supervisor health budget and the existing readiness contract. |
| D7 | Selection is **voice-first**. The app identifies a voice by `VoiceRef = "<modelId>:<voiceId>"`; the model is an attribute of the voice, not a mode switch. | Language already determines the model; a mode switch would reconfigure everything beneath it. |
| D8 | The last voice and speed used become the defaults. One source of truth shared by Generate, Audiobook and Settings. | Removes the "picking a voice does not persist" clunk. |
| D9 | Navigation is a 200 px vibrancy sidebar; server status and Start/Stop live at its foot. | Five destinations plus a permanent status block do not fit a segmented control at the minimum width. |
| D10 | The window hides on close; views stay mounted; one `AudioPlayer` is mounted in the shell. | G4, and the player must never remount mid-stream. |
| D11 | Tray click keeps opening the menu. The window opens on manual launch, not on login launch. | Mac convention; fixes "launched and nothing happened". |
| D12 | UI-only state (draft text, last view, favourites, recents, language scope, per-model parameter values, voice catalogue cache) persists in the renderer via zustand `persist` (localStorage). Only `defaultVoice`, `defaultSpeed` and window bounds go through electron-store. | No new IPC for state the main process never reads. |

---

## 3. Current state (facts the plan relies on)

### 3.1 Sidecar [V]

- Routes in `freekoko-sidecar/Sources/FreekokoSidecar/Server.swift:21-32`; bind `127.0.0.1:5002`.
- Request body for both POST routes (`Handlers/TTSHandler.swift:12-16`): `struct TTSRequest: Codable { let text: String; let voice: String?; let speed: Float? }`.
- Validation order (`TTSHandler.swift:301-373`): body size (64 KB `/tts`, 4 MB `/tts/stream`) → 400 `invalid_json`; `engine.isReady()` → 503 `model_not_loaded`; trimmed text empty → 400 `text_empty`; `/tts` only, more than 8000 characters → 400 `text_too_long`; voice (default `af_heart`) not loaded → 400 `voice_not_found`; speed outside 0.5…2.0 → 400 `invalid_speed` (rejected, not clamped).
- Error body: `{"error": code, "message": string, "details"?: {...}}`.
- `POST /tts` → `audio/wav`, 16-bit mono 24 kHz, inter-chunk silence already inserted; headers `x-freekoko-voice`, `x-freekoko-duration-ms`, `x-freekoko-sample-count`.
- `POST /tts/stream` → 16-byte preamble `"FKST" | u32BE sampleRate | u32BE totalChunks | u32BE 0`, then per chunk `u32BE chunkIndex | u32BE pcmByteLen | Float32 LE PCM`, speech only. `totalChunks` is known before synthesis starts.
- `GET /voices` → flat array of all 36 catalogue entries `{id, name, language, gender, quality, available}`. Only 18 (English) are downloaded and shipped.
- `GET /health` → `{status: "ok"|"loading", model_loaded, voice_count, uptime_seconds}`; 200 when ready, else 503.
- `actor EngineWrapper` (`Engine/EngineWrapper.swift`) is a singleton with `initialize(resourcesURL:)`, `isReady()`, `voiceCount()`, `availableVoices()`, `isVoiceAvailable(_:)`, `generate(text:voice:speed:) async throws -> [Float]`. `generate` wraps `KokoroEngine.shared.generateAudio` with `defer { Memory.clearCache() }`.
- Chunking is in the sidecar only: `Audio/TextChunker.swift`, `NLTokenizer(unit: .sentence)` with no language set, 380-character target and 400 hard cap, calibrated to Kokoro's 510-token ceiling.
- Language is never a request field; Kokoro derives it from the first letter of the voice id.
- Model load is eager, before bind (`FreekokoSidecarMain.swift:57-70`); load failure exits 1. Models are never unloaded.
- Asset location: required flag `--resources-dir` pointing at the flat Kokoro directory (`kokoro-v1_0.safetensors`, `voices/*.safetensors`, `config.json`). Supervisor passes `process.resourcesPath/kokoro` packaged, `<repo>/upstream-kokoro/Resources` in dev (`electron/sidecar/SidecarSupervisor.ts:316-322`).
- Hard-coded sample rate or silence: `TTSHandler.swift:61,69,99`, `Audio/WAVEncoder.swift:29`; on the app side `electron/audio/assembleFloat32WithSilence.ts:20` (`INTER_CHUNK_SILENCE_SAMPLES = 3600`), `electron/ipc/handlers.ts:168,412`, `src/views/GenerateView.tsx:24` (`STREAM_SAMPLE_RATE`), `src/components/AudioPlayer.tsx:345`.

### 3.2 App [V]

- `shared/types.ts`: `TtsRequest {text, voice, speed}`, `VoiceInfo {id, name, language, languageName, gender: 'Female'|'Male', quality: 'A'|'B'}`, `AppSettings {port, outputDir, defaultVoice, defaultSpeed, launchOnLogin, autoStartServer}`, `HistoryItem {id, createdAt, text, voice, speed, sampleCount, durationMs, wavFilename, previewText, partial?}`, `AudiobookJob {files, outDir, voice, speed}`.
- `HistoryItem.durationMs` is synthesis wall time, not audio length. `sampleCount` is the assembled WAV's sample count (`handlers.ts:256,418`), so audio length is `sampleCount / sampleRate`.
- `electron/sidecar/SidecarClient.ts:88-113`: `normalizeVoice` drops any voice lacking `gender` in {Female, Male} or `quality` in {A, B}, and discards `available`, so the UI offers 18 voices that fail with `voice_not_found`. `LANG_DISPLAY` already contains `de-DE`.
- `electron/ipc/handlers.ts`: all TTS and audiobook logic lives here (there is no `audiobook.ts`). `tts:generate`, `tts:generate-stream` and `audiobook:start` fall back to `settings.get('defaultVoice')` (lines 228, 291, 502).
- `electron/store/SettingsStore.ts`: defaults `port 5002`, `defaultVoice 'af_heart'`, `defaultSpeed 1.0`, `autoStartServer true`, `launchOnLogin false`, `outputDir <userData>/history`. No version field; missing keys hydrate from defaults; `getAll` returns only keys present in the defaults.
- `electron/history/HistoryStore.ts`: `index.json` is a bare array, newest first, capped at 500. The guard `isHistoryItem` requires the nine non-optional fields and ignores extras; entries failing the guard are dropped and lost on next write. Therefore: add optional fields only, never tighten the guard.
- `src/lib/format.ts:53-99` `parseVoiceId` derives flag, language, gender and name from the Kokoro id prefix; `src/components/HistoryItem.tsx:115` hard-codes quality "A". German ids would render as "Unknown".
- Window (`electron/main.ts:56-88`): 960x680, `titleBarStyle: 'hiddenInset'`, `backgroundColor: '#0f1115'`, no minimum size, no vibrancy, destroyed on close, never shown at launch. Dock hidden. Tray has a context menu only.
- Navigation (`src/App.tsx`): five pill tab buttons; views are conditionally rendered and unmount on switch.
- Styling: `src/styles.css` (1631 lines, global), `src/components/AudioPlayer.css`, `src/components/VoiceSelector.css`. Dark only. No UI libraries; runtime dependencies are `zustand`, `electron-store`, `electron-log`. Electron 34 (Chromium 132), so `light-dark()`, the Popover API and CSS anchor positioning are available.
- CSP: `default-src 'self'`, `img-src 'self' data:`, `media-src 'self' blob:`.

### 3.3 The clunk list this redesign must remove [V unless marked]

1. Switching tabs wipes the Generate draft and result and cuts streaming audio; closing the window does the same.
2. No in-window server control; copy points users at the tray and at a Settings control that does not exist.
3. Raw enums in user copy ("Server is port_in_use.").
4. An Audiobook job loses its UI on tab switch while the main process keeps running.
5. Two audio players (custom in Generate, native Chromium `<audio controls>` in History), two voice pickers, two speed controls, mixed "1.0x" and "1.0×", "Save Audio…" versus "Save As…".
6. The voice picker has no search, filter or audition, opens downward only and overflows the window.
7. Estimate floors at "~1 min" and ignores speed; History shows synthesis time as duration and hard-codes grade "A"; the player label shows the raw voice id; log times are UTC.
8. The Generate heading duplicates the tab; the action button sits far from the text; four accent buttons in Audiobook.
9. `window.confirm` for destructive actions; dark only; fixed accent; no minimum size; no window-state restore; web resize grip.
10. Accessibility: tabs without roles, invalid listbox structure, glyph-only status, no live region, text near 3:1 contrast at 10 to 11 px, reduced-motion handled in two files only.
11. About 15% dead CSS, three copies of a custom checkbox, inconsistent focus rings, eight type sizes, off-grid spacing.

---

## 4. Part A: multi-model

### 4.1 Kartoffel-TinyVoca-Nano fact sheet

**Identity**

- Repo: `https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano`, version v0.3.3. [V]
- **Pin commit `fe5ae11e83c24ca3f5fd30f23a6337f861838108`** (head of `main`, 2026-12-23). Do not pin the tag `v0.3.3`: it resolves to an older commit that predates `onnx/acoustic.onnx`. [V]
- 6,840,488 float32 parameters. German only. 74 voices. Emotions neutral, angry, happy, sad with a strength scalar. [V]
- Output: 24,000 Hz mono, hop 256 samples, 80 mels. Same rate as Kokoro, so no resampling anywhere. [V]
- Licence: CC BY 4.0, stated only in the README front-matter; the repo has no LICENSE file. `dizione` and `tiny_voca` are described as Apache-2.0 (upstream `n4ze3m/dizione`, `n4ze3m/tiny-voca`). [V]
- The lexicon is "built from open German Wiktionary/WikiPron IPA" per `src/tiny_voca/text.py`; Wiktionary is CC BY-SA. Voice and training-data provenance are undocumented. Owner decision (O3, closed): ship under the stated CC BY 4.0 terms with attribution; no author contact needed. [V]
- Author-stated limits: maximum 512 tokens or 3000 frames (32 s) per call, not checked by the graph; batch size 1; keep `noise_scale` at 1.0; strength above 1.0 drifts from the speaker; high voices can sound scratchy with strong emotion. [V]

**Files needed at runtime** (59.97 MB total) [V; SHA-256 of the five large files confirmed against the Hugging Face LFS object ids]

| Source path at the pinned commit | Bytes | SHA-256 |
|---|---:|---|
| `onnx/acoustic.onnx` | 19,452,688 | `70effce44a53b0e4aab14ad5b1acc6ae51ef75a23d94ad6b20d412036ba69824` |
| `onnx/vocoder.onnx` | 8,205,570 | `0c9479aa0824a0d05832cf8700b1c25d11311b0385c23857dc0f3e47ac3637d6` |
| `src/dizione/built/lexicon.tsv` | 29,939,937 | `66a6bca927baf11a6e88f973e447406c472e682c4f10c8cc3a76eba644a56fc0` |
| `src/dizione/built/g2p.npz` | 2,355,356 | `77d482b39199a2a1197904c073c9d62292c6f65a337183627e14dd77db09714b` |
| `config.json` | 2,134 | `ca6caaf9190668cce61acb58a4c2c378d7ea82353f2ef539f125cd376a0df867` (computed locally by the research agent; recompute when writing the manifest) |
| `src/dizione/built/{case_lexicon.tsv, g2p.json, lexicon.json}` | 259 / 1,535 / 238 | compute when writing the manifest |
| `src/dizione/data/{abbreviations, chat, endings, exceptions, function_words, letters, phrases, units}.txt` | 9,249 total | compute when writing the manifest |

`model.safetensors` (27,394,592 bytes, SHA-256 `56690f0fed9dd784bc1ee4770778b3b8d3c2cd6fb480f54b3b98c26271086fbb`) is needed only for the MLX fallback.

Download URL pattern: `https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano/resolve/fe5ae11e83c24ca3f5fd30f23a6337f861838108/<path>`.

**ONNX contract** (both graphs: opset 17, `ai.onnx` only, IR 8, float32, no control flow) [V]

`acoustic.onnx`:

| Name | Direction | dtype | Shape |
|---|---|---|---|
| `tokens`, `stress` | in | int64 | [1, T] |
| `speaker`, `emotion` | in | int64 | [1] |
| `strength`, `speed`, `noise_scale` | in | float32 | [1] |
| `mel` | out | float32 | [1, frames, 80] |
| `f0`, `uv` | out | float32 | [1, frames] |
| `durations` | out | int64 | [1, T] |

`vocoder.onnx`: inputs `mel` [1, frames, 80], `f0` [1, frames], `uv` [1, frames] (float32); output `wave` float32 [1, frames × 256].

- `speaker` is the index of the voice id in the `speakers` array of `config.json`. [V]
- `emotion`: 0 neutral, 1 angry, 2 happy, 3 sad. Neutral adds exactly zero regardless of strength. [V]
- `speed`: frames per token are divided by `speed`, so values above 1 are faster. The graph accepts 0.25 to 4; the product range stays 0.5 to 2.0. [V]
- STFT and iSTFT are inside the vocoder graph as `Conv` and `ConvTranspose`; there is no host-side signal processing except the fade and normalisation below. [V]
- Both graphs draw noise with unseeded `RandomNormalLike`; output is never bit-reproducible. Tests must compare statistically. [V]
- The vocoder's float32 phase accumulator drifts on long utterances ("after ten seconds off by up to 13 cents"). [T] Keeping chunks short bounds it.

**Symbol set** (73 ids, fixed order) [V]

- 0 to 4: `<pad> <bos> <eos> <sp> <unk>`
- 5 to 16: `, . ? ! ; : " ' ( ) — …`
- 17 to 42, consonants: `p b t d k ɡ f v s z ʃ ʒ ç x h pf ts tʃ dʒ m n ŋ l ʁ j w` (`ɡ` is U+0261)
- 43 to 72, vowels: `a ɛ ɪ ɔ ʊ ʏ œ aː eː ɛː iː oː uː yː øː e i o u y ø ə ɐ aɪ aʊ ɔɪ ɑ̃ ɛ̃ ɔ̃ œ̃`
- Stress is a parallel int array: 0 none, 1 primary, 2 secondary.
- Compare phones on Unicode scalars, never Swift `Character`, because of the combining tilde.

**Voices** [V]

- Female (26): f01 f02 f03 f04 f05 f06 f07 f11 f12 f13 f14 f15 f16 f18 f19 f20 f21 f24 f25 f26 f27 f28 f29 f30 f31 f32
- Male (25): m02 m03 m04 m06 m07 m08 m09 m10 m11 m12 m13 m14 m15 m16 m17 m20 m21 m22 m24 m25 m26 m27 m29 m30 m32
- Studio / narrator (23): s01 to s23, gender undocumented.
- Take the authoritative order from `config.json` `speakers`; the lists above are for UI planning.
- Only six have descriptions: `m10` deep male (reference default), `f01` clear female, `m22` casual male, `f29` warm storyteller, `m07` male narrator, `s01` news anchor.
- The sibling model's card excludes `f04` from its "clean voices". See open decision O6.

**Reference pipeline** (`kartoffel_tinyvoca.py`, `synthesize(text, voice="m10", seed=1234, normalize=True, emotion="neutral", strength=1.0, voiced_vowels=True, fade_out_ms=10.0)`) [V]

1. Normalise and phonemise with dizione; tokenise to `ids` and `stress`, framed by `<bos>` and `<eos>`. Host side.
2. Everything from the emotion offsets through duration, prosody, mel and F0 is inside `acoustic.onnx` (including the voiced-vowel clamp and the F0 limits of 50 and 600 Hz).
3. `vocoder.onnx`.
4. Host side: a 10 ms half-cosine fade-out (240 samples), then peak-normalise to 0.92 when the peak exceeds 1e-6.
5. The reference does no chunking; it raises above 3000 frames. The caller must split.

**Performance** Author claims about 15× real time on one CPU thread in PyTorch and 19.3× with the ONNX vocoder; CPU not stated; nothing about Apple Silicon. [V as claims] Measure in M0.

### 4.2 Runtime decision and the M0 spike

**Primary: ONNX Runtime 1.32.0, static, CPU execution provider, called through the C API from Swift.**

Supply-chain facts [V]:

- `github.com/microsoft/onnxruntime-swift-package-manager` returns 404. Do not depend on it or on mirrors of it.
- `github.com/microsoft/onnxruntime` is alive (release `v1.32.0`) but ships no SwiftPM manifest.
- `github.com/csukuangfj/onnxruntime-libs` release `v1.32.0` (builds by the sherpa-onnx maintainer) publishes:
  - `onnxruntime-macos-static-xcframework-1.32.0.xcframework.zip`, 26,714,399 bytes, SHA-256 `878e7d1564abd521ef3354090d391de0843a0a9eb3a71a2618305b7edf121bdf`
  - `onnxruntime-osx-arm64-static_lib-1.32.0.zip`, 22,959,772 bytes, SHA-256 `29a8e32619a9b2b227d4e19429d0c2a50dafa3f1b624b125a63fcab3d162ba7a`

Use the static xcframework as a checksummed SwiftPM binary target in `freekoko-sidecar/Package.swift`:

```swift
.binaryTarget(
  name: "onnxruntime",
  url: "https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.32.0/onnxruntime-macos-static-xcframework-1.32.0.xcframework.zip",
  checksum: "878e7d1564abd521ef3354090d391de0843a0a9eb3a71a2618305b7edf121bdf")
```

Not yet verified: that the zip's layout satisfies SwiftPM (xcframework at archive root, headers and module map present). If it does not, download the `static_lib` zip in a script, verify its SHA, and wrap `libonnxruntime.a` plus headers with `xcodebuild -create-xcframework` into a git-ignored local path target.

The static archive is plain C++ with no Objective-C classes, so the duplicate-MLX-class problem does not apply [I]. It adds no dylib or bundle, so `build/after-pack.cjs` (which rejects `@rpath/*.framework/` load commands) needs no change [I]. Expected binary growth 25 to 35 MB [I].

**M0 spike: go/no-go, half a day.** Add the binary target, load both graphs from a scratch directory, run one utterance with hard-coded token ids, write a WAV.

Go criteria, all required:

1. `swift build` and the `xcodebuild` path used by `make sidecar` both link.
2. `otool -L` on the sidecar shows no new non-system dylib.
3. Launching the sidecar prints no `objc[…]: Class … is implemented in both` line, and Kokoro generation still works in the same process.
4. Binary size delta at most 40 MB.
5. Real-time factor at least 5× for a 10 s utterance on the build machine. Record the factor at 1, 2 and 4 intra-op threads.
6. The sidecar makes no outbound connection while synthesising (the shared 1.32.0 build links CFNetwork and Network; confirm the static link does not use them, for example with `nettop` or Little Snitch during a run).
7. A `make dmg-dir` build, after the ad-hoc signing in `after-pack.cjs`, launches and synthesises.

Local build note: `make sidecar` needs the Metal Toolchain and fails on machines without it. With Swift 6.4 the default SwiftPM build system also tries to compile the `.metal` files, so use `swift build --build-system native` and `swift test --build-system native` in `freekoko-sidecar/` (verified 2026-12-29). That covers criteria 2 to 6 and the SwiftPM half of 1; the `xcodebuild` half of 1 and criterion 7 can only be confirmed in CI.

**Fallback (if any criterion fails): MLX Swift port from `model.safetensors`.** About 600 lines: rotary self-attention plus depthwise Conv1d (k=7) blocks (192 channels, 4 heads, feed-forward 640; encoder 4, prosody 2, acoustic 5 layers), duration and prosody heads, `mel_head` plus a 3-conv postnet fed 8 noise channels, NSF-iSTFTNet vocoder (9 harmonics, upsampling 8× then 4×, Snake-beta resblocks k=3,7 with dilations 1,3,5, iSTFT n_fft 32 hop 8). Notes: `searchsorted` is absent in mlx-swift 0.30.2, so use the count-of-`ends ≤ frame` formulation from the ONNX graph; compute the excitation phase on CPU (Metal has no float64); transpose conv weights to MLX layout; ignore the dead `model.vocoder.*` weights; keep `Memory.clearCache()` per chunk; all MLX engines must share one serial gate. Estimated 4 to 7 days and must be re-ported when the architecture changes. Everything else in this PRD is unchanged under the fallback.

Core ML is rejected: no ONNX front end in current coremltools, dynamic shapes, and the nearest prior art needed fixed-length buckets and a 65 s first-load compile [T].

### 4.3 Sidecar engine seam

New file `Sources/FreekokoSidecar/Engine/TTSEngine.swift`:

```swift
enum ParamValue: Codable, Sendable, Equatable {   // single-value container: JSON string or number
  case string(String), number(Double)
}

struct ModelParam: Codable, Sendable {
  let id: String            // "emotion"
  let label: String         // "Emotion"
  let kind: String          // "enum" | "number"
  let options: [String]?    // enum only
  let min, max, step: Double?   // number only
  let defaultValue: ParamValue  // JSON key "default"
}

struct EngineVoice: Codable, Sendable {
  let id, name, language: String     // language is BCP-47, e.g. "de-DE"
  let gender: String?                // "Female" | "Male" | nil
  let quality: String?               // "A" | "B" | nil
  let description: String?
  let recommended: Bool?
}

protocol TTSEngine: Sendable {
  var id: String { get }
  var name: String { get }
  var sampleRate: Int { get }
  var defaultVoice: String { get }
  var maxChunkChars: Int { get }
  var params: [ModelParam] { get }
  func load(assetsURL: URL) async throws
  func isLoaded() async -> Bool
  func voices() async -> [EngineVoice]      // only voices that can actually be synthesised
  /// One chunk in, mono Float32 PCM at `sampleRate` out.
  func synthesize(text: String, voice: String, speed: Float,
                  params: [String: ParamValue]) async throws -> [Float]
}
```

- `EngineWrapper` keeps its name and singleton (tests bind to it) and becomes the registry: `[String: any TTSEngine]`, `defaultModelID = "kokoro"`, plus `register(_:)` so tests can inject a stub engine without MLX.
- `KokoroTTSEngine` adapts `KokoroEngine.shared`; `Memory.clearCache()` moves inside it. `id "kokoro"`, `name "Kokoro"`, `sampleRate 24000`, `defaultVoice "af_heart"`, `maxChunkChars 400` (target 380 as today), `params []`. Its `voices()` returns only loaded voices.
- `TextChunker.chunk` takes the engine's `maxChunkChars`. The chunk count is still computed before synthesis, so the stream preamble is unchanged. An engine that must split a chunk further does so internally and returns one concatenated buffer.
- Inter-chunk silence becomes `Int((0.15 * Double(sampleRate)).rounded())` in `TTSHandler`. For 24 kHz this is 3600, identical to today.
- Parameter validation is generic, in the handler, before synthesis: unknown id, enum value not in `options`, or number outside `[min, max]` → 400 `invalid_param` with `details.param`. Missing parameters take their defaults. Reject, do not clamp, matching `invalid_speed`.
- Loading: Kokoro exactly as today. After bind, a background `Task` loads every other registered engine whose asset directory exists. A missing directory or a load error logs `model_load_failed` with the model id and leaves that model `loaded: false`; the sidecar keeps running.
- Concurrency: each engine is an actor, so generation is single-flight per engine. Kokoro (GPU) and Kartoffel (CPU) may run concurrently. No cross-engine gate is needed unless the MLX fallback is taken.
- New flag `--models-dir <path>`, optional. Each additional engine loads from `<models-dir>/<model-id>/`. `--resources-dir` keeps meaning the Kokoro directory.

### 4.4 HTTP contract changes (all additive)

| Route | Change |
|---|---|
| `POST /tts`, `POST /tts/stream` | Body gains `model: String?` and `params: {String: String \| Number}?`. Omitted `model` → `kokoro`. Omitted `voice` → that model's `defaultVoice`. Response gains header `x-freekoko-model`. Wire format unchanged. |
| `GET /models` (new) | Array of `{id, name, sampleRate, defaultVoice, params: [ModelParam], loaded}`. |
| `GET /voices` | Without a query: unchanged (all 36 Kokoro entries with `available`), each object gains `model: "kokoro"`. With `?model=<id>`: that model's voices in the same shape plus optional `description` and `recommended`; `gender` and `quality` may be null. Unknown id → 400 `model_not_found`. |
| `GET /health` | Existing keys unchanged (`model_loaded` means the default model). Gains `models: [{id, loaded, voice_count}]`. |

The query-less `/voices` keeps reading Kokoro's static catalogue so its output is unchanged for existing API clients; `?model=<id>` (including `?model=kokoro`) is served from the engine's `voices()` and therefore lists only synthesisable voices, each with `available: true`. The app uses only the `?model=` form.

New error codes: 400 `model_not_found` (`details.model`), 400 `invalid_param` (`details.param`). 503 `model_not_loaded` now also covers a non-default model that is still loading or failed to load.

Kartoffel's `/models` entry:

```json
{ "id": "kartoffel-nano", "name": "Kartoffel TinyVoca Nano", "sampleRate": 24000,
  "defaultVoice": "m10", "loaded": true,
  "params": [
    { "id": "emotion", "label": "Emotion", "kind": "enum",
      "options": ["neutral", "angry", "happy", "sad"], "default": "neutral" },
    { "id": "strength", "label": "Strength", "kind": "number",
      "min": 0, "max": 1, "step": 0.05, "default": 1 }
  ] }
```

Example request: `{"model":"kartoffel-nano","voice":"f29","speed":1.0,"text":"Guten Morgen.","params":{"emotion":"happy","strength":0.8}}`.

### 4.5 `KartoffelEngine`

Location `Sources/FreekokoSidecar/Engine/Kartoffel/`. An actor conforming to `TTSEngine`.

- `load`: read `config.json` (`speakers` order), create two ORT sessions (CPU provider), initialise the G2P. Intra-op thread count is a constant defaulting to 4, overridable with the environment variable `FREEKOKO_ORT_THREADS`; set it from the M0 measurements.
- `voices()`: built from `speakers`. `name` is derived from the prefix: `f` → "Female 01", `m` → "Male 10", `s` → "Studio 01". `gender` is "Female", "Male", or nil for `s`. `language` "de-DE". `quality` nil. `description` and `recommended: true` for the six described voices, with these descriptions: m10 "Deep male", f01 "Clear female", m22 "Casual male", f29 "Warm storyteller", m07 "Male narrator", s01 "News anchor".
- `maxChunkChars`: 200 (target 180). This keeps a chunk near 12 s, well under the 32 s limit, and bounds vocoder phase drift. Treat it as a tuning constant.
- `synthesize`:
  1. G2P the chunk to `ids` and `stress`.
  2. If `ids.count > 480`, split at the punctuation or `<sp>` token nearest the middle and synthesise the halves recursively. Number-heavy text can expand far beyond its character count, so this guard is required.
  3. Run `acoustic.onnx` with `noise_scale = 1.0`, the speaker index, emotion index, strength and speed.
  4. If `sum(durations) > 3000`, split as in step 2 and retry.
  5. Run `vocoder.onnx`.
  6. Apply the 240-sample half-cosine fade-out and normalise the peak to 0.92.
  7. Concatenate sub-pieces without added silence and return.
- Peak normalisation is per synthesised piece, as in the reference. If loudness steps between chunks are audible in long texts, normalise per request instead; verify by listening in M3.
- A voice id not in `speakers` never reaches the engine (the handler validates against `voices()`).

### 4.6 G2P: Swift port of dizione

A standalone local Swift package at `freekoko-sidecar/Packages/Dizione/` (own `Package.swift`, library `Dizione`, test target `DizioneTests`) with no MLX or ORT dependency, so it builds and tests in seconds and independently of the sidecar. The sidecar consumes it with `.package(path: "Packages/Dizione")`. Tests locate the runtime tables through the environment variable `DIZIONE_ASSETS_DIR`, defaulting to `<repo>/models/kartoffel-nano/dizione`, and skip when the directory is absent.

Scope [V]: 12 Python files, 1,771 lines, of which about 1,376 are runtime. Skip `align.py`, `homographs.py`, `__main__.py` (unused English leftovers). Dependencies are the standard library plus numpy for the fallback model only.

Components to port:

| Python | Swift responsibility |
|---|---|
| `symbols.py`, `tables.py` | Symbol table (section 4.1) and loaders for `data/*.txt`. |
| `normalize.py` (507 lines) | About 27 ordered regex passes: numbers, ordinals with case, dates, times, currency, percentages, units, abbreviations, URLs, initialisms. |
| `sentence.py`, `engine.py` | Per-word lookup order: case overrides (`case_lexicon.tsv`, 12 entries), `exceptions.txt`, function words, lexicon, compound and suffix morphology, neural model, letter spelling. |
| `morphology.py` | Compound and suffix splitting. |
| lexicon | `lexicon.tsv` is byte-sorted, lower-case keys, no duplicates, 699,944 lines: memory-map it and binary-search. Do not load it into a dictionary. |
| `g2p.py` | Fallback model, 586,971 parameters: letter embedding 64 with 2 slots per letter, 2 residual convs (k=3), 2-layer BiGRU (hidden 140), 115 outputs, CTC greedy decode. Implement with Accelerate, about 150 lines. `g2p.npz` is an uncompressed zip of `.npy` arrays [I, from its size]; parse it directly. |
| `tiny_voca/text.py` | `phonemize` and `tokenize` producing `ids` and `stress`. |

Porting rules:

- Python `re` and `str` semantics are the main risk: `\w`, `\b`, `\d` and `IGNORECASE` folding differ from ICU, and the unit patterns include `²` and `³`. Port each pass with its own test rather than transliterating patterns.
- Use `GottZ/kartoffel-wasm` (TypeScript; frontend Apache-2.0) as a second reference. It ports exactly this frontend at this revision and reports 0 token differences on 3,942 texts [T].

Parity gate:

- Generate golden fixtures once at development time by running the Python frontend at the pinned commit (isolated environment; it is third-party code) over: the two kartoffel-wasm corpora (`test/corpus/dev.jsonl`, `holdout.jsonl`), a numbers, dates, currency and units set written for this project, and about 10,000 out-of-lexicon words for the fallback model. Commit the fixtures as JSONL (`text`, `ids`, `stress`) under `freekoko-sidecar/Packages/Dizione/Tests/DizioneTests/Fixtures/`.
- Requirement: zero differences in `ids` and `stress` across all fixtures.

Estimate 4 to 6 days including the harness [I]. If parity is not reached within that budget, take the fallback: bundle the kartoffel-wasm frontend as a single JS file, run it in a system `JSContext`, and expose the lexicon lookup to it as a native function so the 30 MB table stays memory-mapped.

### 4.7 Assets, download, packaging, licences

Layout (dev: `<repo>/models/kartoffel-nano/`, git-ignored; packaged: `Contents/Resources/models/kartoffel-nano/`):

```
models/kartoffel-nano/
  config.json
  acoustic.onnx
  vocoder.onnx
  dizione/built/{lexicon.tsv, case_lexicon.tsv, g2p.npz, g2p.json, lexicon.json}
  dizione/data/*.txt
```

- `scripts/model-checksums-kartoffel-nano.txt`: same format as the existing manifest, paths relative to `models/kartoffel-nano/`, every file listed. Keep `scripts/model-checksums.txt` untouched (the `Makefile:13` heuristic that finds `MODEL_WEIGHTS` depends on it).
- `scripts/download-models.sh`: after the Kokoro step, fetch each file from the pinned-commit URL into the layout above and verify against the new manifest. Mismatch exits 3 as today.
- `Makefile`: `make dmg` also fails fast when `models/kartoffel-nano/acoustic.onnx` is missing; `make clean` still never deletes models.
- `SidecarSupervisor.ts`: pass `--models-dir` (`process.resourcesPath/models` packaged, `<repo>/models` in dev).
- `freekoko-app/electron-builder.yml`: one new `extraResources` entry mapping `../models` to `models`.
- `.github/workflows/release.yml`: widen the model cache path to include `models/` and key it on `scripts/model-checksums*.txt`. `ci.yml` `package-smoke`: assert `Contents/Resources/models/kartoffel-nano/acoustic.onnx` exists.
- `.gitignore`: add `/models/`.
- DMG size: currently 437,763,067 bytes [V]. Expect roughly +35 to 45 MB (60 MB of assets, of which the lexicon compresses to about 4.5 MB, plus the ORT code) [I].

Licence and attribution (`NOTICE.md`, the About section, and a `models/kartoffel-nano/NOTICE.txt` shipped beside the files):

- Add this block to `NOTICE.md` beside the Kokoro entry (owner-approved wording), plus the pinned commit and a note that files are renamed but otherwise unmodified:

  ```markdown
  ### Kartoffel-TinyVoca-Nano (German TTS model)

  - **Author:** Sebastian Bodza (SebastianBodza)
  - **Source:** https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano
  - **License:** Creative Commons Attribution 4.0 International (CC BY 4.0)
  - **License URL:** https://creativecommons.org/licenses/by/4.0/
  - **Use in freekoko:** Bundled for local German text-to-speech synthesis.
  - **Modifications:** None.
  ```
- freekoko itself stays MIT; the model is a separately licensed third-party asset, as Kokoro already is. Do not relicense the weights or remove attribution. `NOTICE.md` must be reachable from the About section.
- dizione and tiny-voca: Apache-2.0, upstream `n4ze3m/dizione` and `n4ze3m/tiny-voca`; include the Apache-2.0 text.
- Pronunciation lexicon: derived from German Wiktionary and WikiPron (CC BY-SA).
- ONNX Runtime: MIT.
- Update the About copy, which currently says "local-first Kokoro TTS", to name both models.

### 4.8 App contract

`shared/types.ts` (additive):

```ts
export type ParamValue = string | number;
export interface ModelParam {
  id: string; label: string; kind: 'enum' | 'number';
  options?: string[]; min?: number; max?: number; step?: number; default: ParamValue;
}
export interface ModelInfo {
  id: string; name: string; sampleRate: number; defaultVoice: string;
  params: ModelParam[]; loaded: boolean;
}
/** "<modelId>:<voiceId>", for example "kokoro:af_heart" or "kartoffel-nano:m10". */
export type VoiceRef = string;
```

- `VoiceInfo` gains `model: string`, `description?: string`, `recommended?: boolean`; `gender` and `quality` become optional. This is the one non-additive type change; it touches `normalizeVoice`, `sortVoices`, both voice labels and the Settings grouping.
- `TtsRequest` and `AudiobookJob` gain `model?: string` and `params?: Record<string, ParamValue>`. `voice` stays the bare voice id.
- `HistoryItem` gains `model?: string`, `sampleRate?: number`, `params?: Record<string, ParamValue>`. Readers default missing `model` to `"kokoro"` and missing `sampleRate` to 24000. No file rewrite, no version field.
- `AppSettings.defaultVoice` becomes a `VoiceRef`. `SettingsStore` normalises once at construction: a value without `:` becomes `kokoro:<value>`. The default becomes `'kokoro:af_heart'`. A shared helper `parseVoiceRef(ref): {model, voice}` lives in `shared/`.

New IPC channels (each added to the `IPC` enum, `preload.ts` and `src/lib/ipc.ts` in the same commit):

| Channel | Kind | Purpose |
|---|---|---|
| `tts:models` | invoke | `ModelInfo[]` from `GET /models`. |
| `tts:preview` | invoke | `{voiceRef, params?}` → WAV bytes of a fixed sample sentence via `POST /tts`. Never emits `tts:done`, never writes History. |
| `dialog:confirm` | invoke | `{message, detail, confirmLabel, destructive}` → boolean, via `dialog.showMessageBox` attached to the window. |
| `audiobook:get-state` | invoke | Current job snapshot (files, statuses, progress, running flag) so a remounted or reloaded renderer can restore its UI. |
| `on:appearance-changed` | event | `{accent, onAccent}`. Only if the CSS `AccentColor` system colour does not resolve to the macOS accent in Electron 34; check that first in U1 and skip this channel if it does. |

Existing channel behaviour changes:

- `tts:voices` returns voices for all loaded models, each tagged with `model` (main calls `/models`, then `/voices?model=<id>` per model). `normalizeVoice` drops entries with `available === false`, fixing the 36-versus-18 bug, and no longer requires `gender` or `quality`.
- `tts:generate`, `tts:generate-stream`, `audiobook:start` forward `model` and `params`; their settings fallback parses the `VoiceRef`.
- `assembleFloat32WithSilence` takes the sample rate and computes `Math.round(0.15 * sampleRate)`.
- `STREAM_SAMPLE_RATE` in `GenerateView.tsx` is replaced by the rate carried on the stream events.
- History audio length is `sampleCount / (sampleRate ?? 24000)`. `durationMs` is shown only in a tooltip ("Generated in 2.1 s").
- `parseVoiceId` is no longer used for display. History rows resolve `(model, voice)` against the cached catalogue and fall back to the raw id.
- Audiobook resume still skips by output filename only; changing the voice or model does not regenerate finished chapters. Unchanged, but stated in the row status copy.

### 4.9 Tests for Part A

Sidecar:

- `TTSHandlerTests.swift`, `TTSStreamHandlerTests.swift`: register a stub `TTSEngine`; add cases for omitted `model` identical to today, `model_not_found`, `invalid_param` (unknown id, bad enum, out-of-range number), `model_not_loaded` for a registered but unloaded model, per-model sample rate in the preamble, silence scaling at a rate other than 24000.
- `TextChunkerTests.swift`: parameterised limit; German sentences.
- New handler tests for `/models` and `/voices?model=`.
- `DizioneTests`: the parity gate in section 4.6.
- Kartoffel acoustic parity (development-time check, not CI): with `noise_scale = 0`, compare Swift against onnxruntime-python on about 50 cases across voices, emotions and speeds; durations equal and max absolute mel difference at most 1e-4.
- Kartoffel waveform (engine-backed, behind `FREEKOKO_TEST_RUN_ENGINE=1`): sample count equals frames × 256, peak equals 0.92, no NaN; a 2,000-character German text streams without a torn connection.

App:

- `SidecarClient.test.ts`: voices without `quality` or `gender` survive; `available: false` is dropped; `fetchModels`.
- `assembleFloat32WithSilence.test.ts`: a rate other than 24000.
- `HistoryStore.test.ts`: a legacy index loads with nothing dropped; new optional fields round-trip.
- `SettingsStore.test.ts`: bare `defaultVoice` normalises to `kokoro:<id>`; new default.
- `ipc.roundtrip.test.ts`, `handlers.streamAbort.test.ts`, `audiobook.test.ts`: `model` and `params` are forwarded.

End-to-end acceptance for Part A:

1. `curl -X POST localhost:5002/tts -d '{"text":"Hello"}'` returns the same WAV header and sample-count behaviour as before the change.
2. `curl localhost:5002/models` lists both models as loaded within 5 s of the health check turning green.
3. A German request with `emotion: "angry"` returns audio; the same request with `emotion: "furious"` returns 400 `invalid_param`.
4. Removing `models/kartoffel-nano` leaves the sidecar healthy, Kokoro working, and Kartoffel reported `loaded: false`.
5. An unsigned DMG built by `make dmg`, installed on a clean Apple Silicon Mac with networking off, synthesises German and English.

---

## 5. Part B: UI redesign

### 5.1 Principles

1. **Mac first, web never.** System font, system accent, vibrancy sidebar, native sheets and menus. Remove pill tabs, the resize grip, `window.confirm` and inline Chromium `<audio>`.
2. **Nothing is lost by looking away.** Switching views, closing the window or stopping the server never destroys a draft, a stream or a job's UI.
3. **Voice is the choice; model is an attribute.**
4. **Controls sit next to what they affect.** Action under the text, parameters beside the voice, playback under both.
5. **State in words, with an action.** No raw enums, no glyph-only status; every non-running state names itself and offers the button that fixes it.

### 5.2 Window and app model

```ts
new BrowserWindow({
  width: 960, height: 680, minWidth: 760, minHeight: 520,
  show: false,                         // show on 'ready-to-show'
  titleBarStyle: 'hiddenInset',
  trafficLightPosition: { x: 16, y: 18 },
  vibrancy: 'sidebar',
  visualEffectState: 'followWindow',
  backgroundColor: '#00000000',        // html/body transparent; the content pane paints --bg-content
  webPreferences: { /* unchanged */ },
});
win.on('close', (e) => { if (!isQuitting) { e.preventDefault(); win.hide(); } });
app.on('before-quit', () => { isQuitting = true; });
```

- **Launch:** show the window unless `app.getLoginItemSettings().wasOpenedAtLogin` is true. If that flag proves unreliable on macOS 15, show the window on first run only.
- **Close:** hide, never destroy. ⌘W hides; ⌘Q quits.
- **Bounds:** persist under an electron-store key `windowBounds` outside `AppSettings` (debounced 400 ms); validate against `screen.getDisplayMatching` before restoring.
- **Appearance:** follow the system (`nativeTheme.themeSource = 'system'`, CSS `color-scheme: light dark` and `light-dark()`). No in-app theme switch.
- **Accent:** system accent. Try the CSS system colour `AccentColor` first; otherwise push `systemPreferences.getAccentColor()` over `on:appearance-changed` and set `--accent` and `--on-accent` on `:root` (use dark text on the accent when its relative luminance exceeds 0.35).
- **Material:** vibrancy behind the sidebar only; content, toolbar and player are opaque.
- **Dock:** stays hidden (`LSUIElement` is a packaging invariant).
- **Tray click:** unchanged, opens the menu.
- **Application menu:** App, Edit (roles), View (⌘1 to ⌘5), Window. Verify accelerators fire with the Dock hidden; if not, handle them in `webContents.on('before-input-event')`.
- **Showing the window:** `win.show(); win.focus(); app.focus({ steal: true })`.
- **View persistence:** each view mounts on first visit and then stays mounted; inactive views get the `hidden` attribute. The Logs virtual list needs a resolved height, so it must re-measure when its view becomes visible.
- **Renderer persistence** (zustand `persist`): Generate draft text, last view, favourites, recents, language scope, per-model parameter values, voice catalogue cache. Result audio is not persisted; it is already in History.

### 5.3 Shell and navigation

```
┌──────────────────┬──────────────────────────────────────────────────┐
│ ● ● ●   (drag)   │ Generate                          (view actions) │ toolbar 52, drag
│                  ├──────────────────────────────────────────────────┤
│ Generate         │ notice strip (only when the server is not        │
│ Audiobook        │ running, or on error)                            │
│ History          │                                                  │
│                  │ view body                                        │
│    (flex gap)    │                                                  │
│ Logs             ├──────────────────────────────────────────────────┤
│ Settings         │ composer (Generate, Audiobook)                   │
│ ──────────────── ├──────────────────────────────────────────────────┤
│ ● Running        │ player bar (shell-level, visible when a clip is  │ 56
│ :5002     [Stop] │ loaded)                                          │
└──────────────────┴──────────────────────────────────────────────────┘
  sidebar 200
```

- **Sidebar:** `<nav aria-label="Main">` of `<button>` elements with `aria-current="page"` on the active one, each with an icon. Accessible names are exactly "Generate", "Audiobook", "History", "Logs", "Settings" (no counts in the name; existing tests query these). Work destinations at the top, service destinations at the bottom.
- **Toolbar:** the view title is the view's `<h2>` (one heading per view, as tests expect); the duplicate in-body heading is removed. View actions on the right. The bar drags; controls are `no-drag`.
- **About** is the last section of Settings, not a destination.
- **Deep links** reuse the existing `on:navigate` event. "About freekoko" navigates to Settings, scrolls to the About heading and focuses it. Because Settings may not be mounted yet, the shell stores the pending section and the view consumes it on mount (this fixes the current missed-first-navigation bug).

**Server block** (replaces `StatusBadge`; the only home for status and Start/Stop). Clicking the address copies `http://127.0.0.1:{port}` and shows "Copied" for 1.2 s.

| State | Dot | Label | Sub-label | Button |
|---|---|---|---|---|
| idle | grey | Stopped | | Start |
| starting | amber, pulsing | Starting… | | (disabled) |
| running | green | Running | :5002 | Stop |
| stopping | amber, pulsing | Stopping… | | (disabled) |
| crashed | red | Crashed | Quit unexpectedly | Restart |
| port_in_use | red | Port in use | :5002 is taken | Change Port… |
| error | red | Couldn't start | first 40 characters of the message | Try Again |

**Notice strip** (`ServerNotice`, used by Generate and Audiobook; 36 px; `role="status"`, errors `role="alert"`):

| State | Copy | Actions |
|---|---|---|
| idle | The speech server is stopped. | Start Server |
| starting | Starting the speech server… | |
| stopping | Stopping the speech server… | |
| crashed | The speech server quit unexpectedly. | Restart, View Logs |
| port_in_use | Port {port} is being used by another app. | Change Port…, Try Again |
| error | The speech server couldn't start. {message} | Try Again, View Logs |

Generation errors use the same strip, dismissible: "Couldn't generate audio. {message}" with "Try Again". Keep the existing `friendlyError` mapping for `{message}` and add entries for `model_not_found`, `invalid_param` and a per-model `model_not_loaded` ("The German voices are still loading. Try again in a moment.").

### 5.4 Design system

`:root { color-scheme: light dark }`; each colour token is `light-dark(L, D)`. Contrast figures are targets; confirm with a contrast check in U1.

| Token | Light | Dark | Use and target |
|---|---|---|---|
| `--bg-content` | #ffffff | #1e1e1e | content pane |
| `--bg-raised` | #f5f5f7 | #262628 | groups, composer, player bar |
| `--bg-control` | rgb(0 0 0 / .06) | rgb(255 255 255 / .08) | buttons, inputs |
| `--bg-control-hover` | rgb(0 0 0 / .09) | rgb(255 255 255 / .12) | hover |
| `--bg-selected` | rgb(0 0 0 / .08) | rgb(255 255 255 / .10) | sidebar and list selection |
| `--bg-popover` | rgb(246 246 246 / .86) | rgb(40 40 42 / .86) | with `backdrop-filter: blur(24px) saturate(180%)` |
| `--border` | rgb(0 0 0 / .10) | rgb(255 255 255 / .10) | hairlines |
| `--border-strong` | rgb(0 0 0 / .22) | rgb(255 255 255 / .22) | input edges |
| `--fg` | #1d1d1f | #e6e6e6 | body, at least 12:1 |
| `--fg-secondary` | #62626a | #a0a0a5 | meta and labels, at least 4.5:1 on content and raised |
| `--fg-tertiary` | #8a8a90 | #7c7c82 | placeholder and disabled only, at least 3:1; never informational |
| `--accent` | system (fallback #007aff) | system (fallback #0a84ff) | selection, focus ring |
| `--accent-fill` | `color-mix(in oklab, var(--accent) 80%, black)` | same | primary button; `--on-accent` on it at least 4.5:1 |
| `--accent-text` | `color-mix(in oklab, var(--accent) 75%, black)` | `color-mix(in oklab, var(--accent) 70%, white)` | links, at least 4.5:1 |
| `--success` | #1a7f37 | #32d74b | at least 4.5:1 as text |
| `--warning` | #8a5a00 | #ffd60a | at least 4.5:1 |
| `--danger` | #c62828 | #ff6961 | at least 4.5:1 |

Semantic backgrounds are `color-mix(in srgb, var(--x) 12%, transparent)`. Sidebar text uses only `--fg` and `--fg-secondary` because the vibrancy backdrop varies.

Type (system font `-apple-system`; mono `ui-monospace, 'SF Mono', Menlo`; five sizes; no upper-case tracked labels; nothing below 11 px):

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--text-caption` | 11 / 14 | 500 | field labels, badges, key hints |
| `--text-small` | 12 / 16 (mono 12 / 20 in Logs) | 400 | meta, ids, log rows |
| `--text-body` | 13 / 18 | 400; 500 buttons; 600 toolbar title and section headings | default |
| `--text-editor` | 15 / 22 | 400 | Generate text area |
| `--text-title` | 17 / 22, tracking -0.01em | 600 | empty-state titles |

- Spacing: `--space-1` to `--space-8` = 4, 8, 12, 16, 20, 24, 32, 40. Nothing off-grid except 1 px hairlines.
- Radii: `--radius-s` 4, `--radius-m` 6, `--radius-l` 8, `--radius-xl` 10 (popover), `--radius-pill` 999.
- Elevation: `--elev-1` `0 0 0 1px var(--border)`; `--elev-2` (popover only) `0 0 0 .5px rgb(0 0 0 / .25), 0 10px 30px rgb(0 0 0 / .22)`.
- Control heights: `--h-s` 22, `--h-m` 28 (default), `--h-l` 32 (composer primary). Fixed regions: toolbar 52, player bar 56, voice row 32, log row 20.
- Focus ring, one rule in `base.css`: `:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent) 50%, transparent); outline-offset: 1px }`.
- Icons: one `src/components/Icon.tsx` holding about 24 inline SVG paths (16 px grid, 1.5 px stroke, round caps, `currentColor`, `aria-hidden` by default). No icon library. No emoji flags; language is a text badge (EN-US, EN-GB, DE).

CSS organisation (plain CSS, global class names, cascade layers):

```
src/styles/index.css      @layer tokens, base, controls, shell, views; imports
src/styles/tokens.css     all custom properties, light-dark(), motion tokens
src/styles/base.css       reset, typography, focus ring, selection, reduced-* media queries
src/styles/controls.css   .btn (--primary, --quiet, --icon), input, select, slider, checkbox,
                          segmented, badge, notice, skeleton, progress
src/styles/shell.css      window grid, sidebar, toolbar, server block
src/views/{Generate,Audiobook,History,Logs,Settings}View.css
src/components/{AudioPlayer,VoicePicker}.css
```

Delete `src/styles.css` (including its legacy aliases and dead rules) and `VoiceSelector.css`. One `Checkbox` component replaces the three copies.

Motion tokens: `--ease-out: cubic-bezier(.23,1,.32,1)`, `--dur-press: 100ms`, `--dur-fast: 140ms`, `--dur-base: 200ms`. Animate only `transform` and `opacity`; never `transition: all`.

| Element | Motion |
|---|---|
| View switch, sidebar selection | none |
| Buttons | `:active` `scale(.97)`, `--dur-press`; not on list or sidebar rows |
| Voice popover | in: opacity and scale .97 → 1 from the trigger edge, 160 ms; out: 110 ms |
| Notice strip, parameter swap, row actions | opacity, `--dur-fast` |
| Player bar first appearance | opacity and `translateY(8px)` → 0, `--dur-base`; its space is reserved instantly |
| Progress bars | `scaleX`, 200 ms linear |
| Status dot (starting, stopping) | opacity 1 → .4, 1.2 s, infinite |
| Skeletons | static tint |

`prefers-reduced-motion`: remove transforms and the pulse, keep opacity fades. `prefers-reduced-transparency`: opaque popover, no backdrop filter. `prefers-contrast: more`: borders use `--border-strong`; tertiary text becomes secondary.

### 5.5 Views

**Feature inventory that must survive** (check each off in review): text entry; voice; speed 0.5 to 2.0 step 0.1 with reset; Generate and Stop; Esc and ⌘. to stop; chunk progress; streaming playback with play/pause; scrub and keyboard seek after completion; Save Audio; dismissible errors; History persistence via `App.tsx`; audiobook file choice, output folder, per-file status, resume by skipping finished files, stop, reveal folder; history play, re-use text, save, delete, clear all, partial badge, paging by 50; log level filter, auto-scroll, clear, new-lines pill; all Settings fields and immediate save; tray start, stop, restart, open, logs, settings, about, quit.

#### Shared player bar

One `AudioPlayer`, mounted once in the shell, so view changes cannot remount it. Its refs-based streaming logic (`pendingDoneItemRef`, `finalHandoffFiredRef`, `endedCountRef`, `sourcesRef`) and the `tts:done` handoff are unchanged; its inputs (`requestId`, `streamingSource`, `historyItemId`) move from `GenerateView` props to a zustand player store. The `onTtsDone` → `useHistoryStore.add()` subscription stays in `App.tsx`.

```
[▶/❚❚]  0:04  ━━━━━●━━━━━━━━  0:12   "Call me Ishmael. Some ye…"   Heart · Kokoro · 1.0×   [Save Audio…] [×]
```

- Hidden until a clip exists.
- Streaming: a 2 px determinate progress line on the bar's top edge and "Generating… part 3 of 12". Play/pause works. The scrubber is `aria-disabled` with the tooltip "Seeking is available when generation finishes". Total time reads "–:––". Save is hidden.
- Done: scrubber enabled, total shown, "Save Audio…" (⌘S).
- Stopped with partial audio: "Stopped · partial audio"; Save available.
- History source: same as done.
- Close (×) unloads the clip; disabled while streaming.
- While a stream is active, History Play buttons are disabled with the tooltip "Stop the current generation first".
- The label shows the voice display name and model name, never the raw id.

#### Generate

```
│ Call me Ishmael. Some years ago…                                    │ editor: flex 1, 15/22,
│                                                                     │ resize: none, padding 20
├─────────────────────────────────────────────────────────────────────┤
│ Voice             Speed            (model parameters)               │ composer, wraps
│ [Heart       ▾]   [───●────] 1.0×            About 12 s  [Generate ⌘↩] │
```

- Editor: `<textarea id="tts-text">` (the id is used by `scripts/screenshot.mjs`) with a visually hidden label "Text to speak" and placeholder "Type or paste text to speak." No border; fills the pane. While generating it is `readOnly`, not disabled.
- Composer: wrapping row of fields, 11 px label above a 28 px control. Voice picker button 200 px; Speed slider 140 px with readout "1.0×", which becomes a button titled "Reset to 1.0×" when the value differs.
- Estimate: `words / 2.5 / speed` seconds. Under 60 s: "About N s", rounded to 5, minimum 5. Otherwise "About N min". Hidden when empty.
- Primary button: "Generate" with a ⌘↩ hint, 32 px, accent fill. While generating the same box shows "Stop" in secondary style. Disabled when the text is empty or the server is not running, with the tooltip "Start the server to generate".
- Kartoffel voices add the "Emotion" and "Strength" fields (section 5.6); Kokoro voices show Voice and Speed only.

#### Audiobook

```
│ #  File                 Status                              ↑ ↓ × │
│ 1  01-intro.txt         Done · 4:12                               │
│ 2  02-loomings.txt      Converting · part 3 of 40   ▓▓▓░░░░       │
│ 3  03-inn.txt           Waiting                                   │
│ 4  04-bad.txt           Failed: File is empty.                    │
│ [Add Files…]                   Output: ~/Audiobooks/Moby [Choose…]│
├───────────────────────────────────────────────────────────────────┤
│ Voice [..▾]  Speed [..]     Chapter 2 of 12 ▓▓░░░░░░   [Convert]  │
```

- Empty state: dashed drop zone. Title "Drop text files here". Body "Each file becomes one audio file, in list order. Files already converted are skipped." Button "Choose Text Files…" (⌘O).
- The whole view accepts dropped `.txt` and `.md` files. Others are ignored with the notice "Only text files can be added."
- Files are natural-sorted by name on add. Per-row Move Up, Move Down and Remove icon buttons appear on hover or focus and are disabled while running. ⌥↑ and ⌥↓ move the focused row.
- Status is icon plus words: "Waiting", "Converting · part a of b", "Done · m:ss", "Skipped · already converted", "Failed: {message}" (inline, not a tooltip).
- One primary button: "Convert", which becomes "Stop". Disabled until there is at least one file and an output folder; without a folder the hint reads "Choose an output folder to continue."
- Overall determinate progress bar plus "Chapter i of n · part a of b".
- Done: "12 files converted" with "Show in Finder". Partial: "10 of 12 converted. 2 failed." with "Retry Failed" (re-runs; finished files are skipped).
- The main process is the source of truth for job state; the view subscribes to progress events and calls `audiobook:get-state` once on mount.

#### History

- Toolbar: title "History", secondary text "{N} recordings", Refresh icon button, "Clear All…".
- Flat rows with hairline separators:

```
[▶]  "Call me Ishmael. Some years ago, never mind how long precisely…"   (2-line clamp)
     Heart · Kokoro · 1.0× · 0:42 · 3 minutes ago  [Partial]    Re-use Text  Save As…  [trash]
```

- Duration is audio length (section 4.8). `.history-item-voice-badge` shows "{Voice} · {Model}".
- Row actions are visible on hover and focus-within, and always on the playing row. Play loads the shared player.
- Delete uses `dialog:confirm`: message "Delete this recording?", detail "This can't be undone.", buttons Delete and Cancel. Clear All: "Delete all {N} recordings?", detail "The audio files are removed from your history folder. This can't be undone.", buttons Delete All and Cancel.
- Empty: "No recordings yet" / "Audio you generate appears here." with "Go to Generate". Loading: six skeleton rows. Error: "Couldn't load history. {message}" with "Try Again".
- Fix while here: always load the first page on mount, even if the store already holds an item from this session.

#### Logs

- Toolbar: level segmented control (radiogroup with roving arrow keys: All, Debug, Info, Warn, Error), "Auto-scroll" checkbox, "Clear" (⌘K).
- Rows stay fixed at 20 px with the existing class names. Time is local `HH:mm:ss.SSS`.
- Selecting a row (click or arrow keys) fills a fixed 112 px detail pane at the bottom with the full message, the fields one per line, the UTC ISO time, and a "Copy" button (⌘C). This solves truncation without variable row heights.
- Keep the "{N} new" pill. Remove `aria-live` from the list (too noisy); rows are not `listitem`s inside `role="log"`.
- Empty: "No log lines yet" / "Lines appear when the speech server starts." Filter-empty: "No {level} lines."

#### Settings

Grouped form, 560 px maximum width; each section is an inset group with label-left, control-right rows.

- Kept verbatim (pinned by tests): `<h3>` headings "Server", "Generation defaults", "Storage", "System", "About"; labels "HTTP port", "Default voice" (a native `<select>`), "Default speed", "Launch freekoko at login", the auto-start checkbox label; buttons "Restart Server Now", "Change…", "Open Folder"; the string "Port change takes effect on next server restart"; `role="alert"` for the port error.
- Default voice: `<optgroup>` per language and model, option values are `VoiceRef`s, populated from the cached catalogue. With no cache: disabled, single option "Start the server to load voices".
- Note under Generation defaults: "These follow the last voice and speed you used."
- Default speed: validate 0.5 to 2.0 before saving (today every keystroke is persisted).
- Host note: "freekoko only listens on this Mac."
- Save failures: revert the control and show a row-level `role="alert"` "Couldn't save. {message}".
- About: name both models with their licences and links (section 4.7).

#### Tray menu

```
Server running on port 5002          (disabled header)
────────
Open freekoko
Stop Server                          (only applicable items shown)
Restart Server
────────
Logs
Settings…                    ⌘,
────────
About freekoko
Quit freekoko                ⌘Q
```

Header copy: "Server stopped", "Server starting…", "Server running on port {p}", "Server stopping…", "Server crashed", "Port {p} is in use", "Server couldn't start". Server items: Start Server for idle, crashed and error; Stop and Restart for running; none for starting and stopping; "Try Again" for port_in_use. Icons and their three filenames are unchanged.

### 5.6 Voice picker and model parameters

**Catalogue.** `src/lib/voiceCatalog.ts` merges `tts:models` and `tts:voices` into `{models, voices}`, caches it in localStorage, and exposes pure helpers for sort, group, filter and search (port the existing `sortVoices` and `groupVoices` tests to it). Every voice UI renders from the cache, so names show while the server is stopped.

**Display.**

- Primary text is the voice `name` ("Heart", "Female 01"). The raw id is always shown in mono at the row's trailing edge, because API users need it.
- Kokoro's grade is trailing text "A" or "B" with `title="Quality grade from the model authors (A is best)"`; it is also the sort key within a group.
- Trigger: 28 px pop-up button, primary text "Heart", secondary text "EN-US · Kokoro", `aria-haspopup="listbox"`, `aria-expanded`.

**Popover.** 380 px wide, max height `min(460px, 100vh - 96px)`. Use the Popover API (`popover="auto"`) with CSS anchor positioning and `position-try-fallbacks: flip-block`, so it opens upward from the composer and never overflows the window. Vitest needs stubs for `showPopover` and `hidePopover`.

```
┌────────────────────────────────────────────────┐
│ [Search voices                               ] │
│ [All] [English] [Deutsch]   [Any|Female|Male|Other] │
├────────────────────────────────────────────────┤
│ Favourites                                     │
│ ▶ Heart      EN-US · Female · A     af_heart ★ │
│ Recent                                         │
│ ▶ Male 10    DE · Deep male              m10 ☆ │
│ Recommended · Deutsch                          │
│ ▶ Male 10    Deep male                   m10 ☆ │
│ ▶ Female 01  Clear female                f01 ☆ │
│ Kartoffel TinyVoca Nano · Deutsch · Female (26)│
│ ▶ Female 01                              f01 ☆ │
├────────────────────────────────────────────────┤
│ Male 10 · Kartoffel     [Preview ⌥↩] [Favourite ⌘D] │
└────────────────────────────────────────────────┘
```

- **Language scope:** segments generated from the catalogue's languages; the choice is remembered. On first run, if `app.getLocale()` starts with `de` and no default voice has been saved, the scope is Deutsch and the default voice is `kartoffel-nano:m10`.
- **Gender filter:** Any, Female, Male, and "Other" only when the scope contains voices without a gender (the Kartoffel studio voices).
- **Search:** case-insensitive substring over name, id, description, language, gender and model. While searching, results are flat, grouped by model only. No results: "No voices match “{q}”."
- **Sections in order:** Favourites (user order), Recent (last 5 used), Recommended (voices with `recommended`, shown with descriptions), then all voices per model sub-grouped by gender with counts. Rows are 32 px. No virtualisation for 92 rows.
- **Audition:** `tts:preview` with the current parameter values and a fixed sentence per language. EN: "Hello, this is my voice. I can read anything you type." DE: "Hallo, das ist meine Stimme. Ich lese vor, was du schreibst." Cache results in an in-memory LRU of 32 keyed by voice and parameters. The row's play glyph becomes a stop glyph while its sample plays; starting another preview stops the first; the main player pauses during a preview. Disabled during generation or an audiobook job, tooltip "Preview is unavailable while generating".
- **Keyboard:** focus opens in the search input; ↑ and ↓ move the active option; Home and End jump; ↵ selects and closes; ⌥↵ previews the active option; ⌘D toggles favourite; Esc closes and returns focus to the trigger; Tab reaches the footer buttons.
- **ARIA:** the input is `role="combobox"` with `aria-expanded`, `aria-controls`, `aria-activedescendant`. The list is `role="listbox"` containing `role="group"` (with `aria-labelledby`) and `role="option"` (with `aria-selected`). Row play and star glyphs are pointer-only (`aria-hidden`, `tabindex="-1"`); the footer Preview and Favourite buttons are their accessible equivalents and act on the active option.
- **Offline:** with a cache, the list renders, Preview is disabled, and a top notice reads "Start the server to preview voices." with "Start Server". Without a cache, the trigger reads "No voices loaded" and the popover shows "Voices appear once the server is running." with "Start Server". A model that is `loaded: false` shows its voices disabled with "Still loading".
- **Persistence:** selecting a voice in Generate or Audiobook writes `defaultVoice`; changing speed writes `defaultSpeed`. A running audiobook job keeps the values captured at start.

**Model parameters** (`ParamField.tsx`, rendered from `ModelInfo.params` of the selected voice's model, as extra composer fields in Generate and Audiobook):

- `number` → slider with readout and reset, using `min`, `max`, `step`.
- `enum` → native pop-up `<select>`; option labels are the capitalised option values.
- Values persist per model and parameter in the renderer store; sent as `params` on generate, audiobook start and preview.
- The parameter set swaps with a 140 ms opacity fade when the model changes.
- Known rough edge, accepted: "Strength" has no effect while "Emotion" is Neutral, and the generic schema does not express that.

### 5.7 Keyboard and accessibility

| Keys | Action | Scope |
|---|---|---|
| ⌘1 to ⌘5 | Generate, Audiobook, History, Logs, Settings | global |
| ⌘, | Settings | global |
| ⌘↵ | Generate or Convert | Generate, Audiobook |
| ⌘. and Esc | Stop (Esc closes an open popover first) | Generate, Audiobook |
| Space | Play or pause, when focus is not in a field, button or option | global |
| ⌘S | Save Audio… | when a clip is complete |
| ⌘O | Choose Text Files… | Audiobook |
| ⌥↑ and ⌥↓ | Move file | Audiobook list |
| ⌘K, ⌘C | Clear; copy selected line | Logs |
| ⌘W, ⌘Q | Hide window; quit | global |

Requirements:

- Landmarks: `nav` (sidebar), `main` (view), player as `region` with `aria-label="Player"`.
- Focus order: sidebar, toolbar actions, view body, composer, player. After a view switch, focus stays on the sidebar item.
- One polite `role="status"` region in the shell announces server state changes, "Generating", "Audio ready, 12 seconds" and audiobook chapter completion. Errors use `role="alert"`.
- Every status has text; colour and glyphs are supplementary.
- Segmented controls are `radiogroup`s with roving tabindex and arrow keys.
- Icon-only buttons have `aria-label` and `title`.
- Where the reason for being disabled matters (scrubber, Preview, Generate), use `aria-disabled` plus a tooltip instead of `disabled`.
- Informational text at least 4.5:1; non-text UI at least 3:1; pointer targets at least 22 px, 28 px by default.

### 5.8 Pinned tests: keep or rewrite

| Test file | What it pins | Outcome |
|---|---|---|
| `src/App.historyPersist.test.tsx` | Buttons named exactly "Generate", "History"; a heading per view; `onTtsDone` at App level | Expected to pass unchanged (hidden views are excluded from role queries). Verify. |
| `src/components/AudioPlayer.test.tsx` | Props, one buffer source per chunk, handoff race, suspend/resume | Keep; adapt only the way props are supplied if the store replaces them. |
| `src/components/HistoryItem.test.tsx` | "3 minutes ago"; `.history-item-voice-badge` containing "Heart" and "(F, A)"; `.history-item-preview`; test ids `history-item-delete`, `history-item-play`, `history-item-audio` | Rewrite the badge assertion ("Heart · Kokoro") and the audio assertion (`history-item-audio` is gone; assert `history-item-play` calls `onPlay(item)`). `confirmFn` may return a promise. |
| `src/components/LogLine.test.tsx` | `.log-line`, `.log-{level}`, `.log-level`, `.log-ts` "10:23:41.100", `.log-event`, `.log-msg`, `.log-fields` | Class names kept. The timestamp assertion changes to local time; pin the time zone in the test. |
| `src/components/VirtualList.test.tsx` | Test ids and windowing | Unchanged. |
| `src/components/VoiceSelector.test.ts` | `sortVoices`, `groupVoices` ordering | Port to `src/lib/voiceCatalog.test.ts`; add cases with missing gender and quality. |
| `src/views/SettingsView.test.tsx` | Labels, `<h3>` headings, alert, buttons, save-on-blur and save-on-change, `option[value="bf_alice"]` | All kept except the option value, which becomes `kokoro:bf_alice`. |
| `electron/tray/TrayMenu.test.ts` | Labels and structure | Update to the new copy. |
| `scripts/screenshot.mjs` | `#tts-text`, `.status-badge.status-running` | Keep `#tts-text`; update the status selector to the server block's running state. |

---

## 6. Delivery plan

Two tracks. Track M (model) and Track U (UI) are independent until U6. Every milestone ends with `make test`, `npm run typecheck` and `npm run lint` (in `freekoko-app/`) green.

### Track M

| # | Milestone | Depends on | Files | Acceptance |
|---|---|---|---|---|
| M0 | ORT spike, go/no-go | | scratch branch, `freekoko-sidecar/Package.swift` | Section 4.2 criteria; record real-time factors and binary delta in `freekoko-sidecar/NOTES.md`. |
| M1 | Engine seam and HTTP additions, Kokoro only | | `Engine/TTSEngine.swift` (new), `Engine/EngineWrapper.swift`, `Engine/KokoroTTSEngine.swift` (new), `Handlers/*`, `Audio/TextChunker.swift`, `Server.swift`, `FreekokoSidecarMain.swift`, sidecar tests | Stub-engine tests pass; `/models` lists Kokoro; a request without `model` behaves as before; no change in Kokoro output. |
| M2 | `Dizione` local Swift package | (parallel with M0, M1) | `freekoko-sidecar/Packages/Dizione/*` | Zero differences on all fixtures (section 4.6). |
| M3 | `KartoffelEngine`, assets, packaging, licences | M0 go, M1, M2 | `Engine/Kartoffel/*`, `scripts/download-models.sh`, `scripts/model-checksums-kartoffel-nano.txt`, `Makefile`, `.gitignore`, `electron-builder.yml`, `SidecarSupervisor.ts`, workflows, `NOTICE.md` | Part A acceptance items 2 to 5; listening check across the six recommended voices and all four emotions; no audible loudness steps or clicks at chunk joins in a 2,000-character text. |
| M4 | App plumbing | M1 | `shared/types.ts`, `shared/voiceRef.ts` (new), `electron/sidecar/SidecarClient.ts`, `electron/ipc/handlers.ts`, `electron/audio/assembleFloat32WithSilence.ts`, `electron/store/SettingsStore.ts`, `electron/preload.ts`, `src/lib/ipc.ts`, tests | Section 4.9 app tests; with the old UI still in place, a `kokoro:` default voice generates as before; unavailable Kokoro voices no longer appear. |

### Track U

| # | Slice | Depends on | Files | Acceptance |
|---|---|---|---|---|
| U1 | Tokens, CSS split, primitives | | `src/styles/*` (new), `src/styles.css` (deleted), `src/main.tsx`, `src/components/Icon.tsx`, `Checkbox.tsx` (new), `AudioPlayer.css` | Light and dark both render; no hex colour outside `tokens.css`; one checkbox implementation and one focus-ring rule; all font sizes come from the five tokens; contrast check meets the table targets. |
| U2 | Window model | | `electron/main.ts`, `electron/store/SettingsStore.ts` (bounds key), appearance channel only if needed | Close and reopen keeps draft text and a playing stream; the window cannot go below 760x520; bounds survive relaunch; manual launch shows the window, login launch does not; changing the system accent recolours the primary button without restart; no flash at show. |
| U3 | Shell: sidebar, toolbar, server block, notices | U1 | `src/App.tsx`, `src/components/Sidebar.tsx`, `ServerBlock.tsx`, `ServerNotice.tsx` (new), `StatusBadge.tsx` (deleted), `src/hooks/useSidecar.ts`, `scripts/screenshot.mjs` | Start, Stop and Restart work in-window for all seven states with the copy in 5.3; no raw enum string in the DOM; a draft survives Generate → Logs → Generate; ⌘1 to ⌘5 work; state changes are announced. |
| U4 | Shared player bar | U3 | `App.tsx`, `AudioPlayer.tsx` and `.css`, `HistoryItem.tsx`, `HistoryView.tsx`, `GenerateView.tsx`, a player store | A stream keeps playing across all five views and across window hide; no `<audio controls>` in the DOM; History Play uses the bar; the `tts:done` subscription is still in `App.tsx`. |
| U5 | Generate recomposition | U4 | `GenerateView.tsx` and `.css`, `SpeedSlider.tsx`, `src/lib/format.ts`, `useAppStore.ts` | ⌘↵ generates; 30 words at 2.0× reads "About 5 s"; no resize grip; text is read-only while generating; Generate and Stop occupy the same box; the draft survives relaunch. |
| U6 | Voice catalogue, picker, model parameters | U5, M4 | `src/lib/voiceCatalog.ts`, `src/components/VoicePicker.tsx` and `.css`, `ParamField.tsx` (new), `VoiceSelector.*` (deleted), `SettingsView.tsx`, `tts:preview` handler | Works with Kokoro alone. With Kartoffel present: the Deutsch scope lists 74 voices, the six recommended appear first with descriptions, Emotion and Strength appear only for Kartoffel voices; a preview creates no History item; fully keyboard-operable; the cached list renders with the server stopped; a voice chosen in Generate appears in the Settings select. |
| U7 | History | U4, M4 | `HistoryView.tsx`, `HistoryItem.tsx`, `dialog:confirm` handler | Duration equals audio length; every row shows voice and model, including legacy rows; `window.confirm` is never called. |
| U8 | Audiobook | U3, U6 | `AudiobookView.tsx` and `.css`, `handlers.ts` (`audiobook:get-state`) | Files can be dropped, removed and reordered; status is text; one primary button; a progress bar shows; reloading the renderer mid-job restores progress; German voice and parameters are applied. |
| U9 | Logs | U3 | `LogsView.tsx` and `.css`, `LogLine.tsx` | Row height still 20 px; selecting a row shows full content and Copy; the level control responds to arrow keys; local time. |
| U10 | Settings and About | U6 | `SettingsView.tsx` and `.css`, `About.tsx` | Pinned strings intact; a failed save reverts and alerts; both models credited. |
| U11 | Tray | | `electron/tray/TrayMenu.ts`, its test | Header copy matches each state; only applicable server items are shown. |

Suggested order when working serially: M0, M1, U1, U2, U3, M4, U4, U5, U6, then M2 and M3 (the long pole; start M2 early if a second agent is available), then U7 to U11.

### 6.1 Implementation lanes

Work runs in three lanes whose file sets are disjoint, so they can proceed at the same time in one checkout without breaking each other's builds. Blocks inside a lane are serial. Each block is sized for one agent with a context budget of 160k tokens.

| Lane | Directory | Blocks in order |
|---|---|---|
| D | `freekoko-sidecar/Packages/Dizione/` | D1 reference fixtures and scaffold → D2 tables, lexicon, fallback model → D3 normaliser → D4 engine, tokeniser, full parity → review → fix |
| S | `freekoko-sidecar/` (except `Packages/`), `scripts/` | S0 = M0 spike and download script → S1 = M1 → review → fix → S2 = M3 engine (needs lane D) → review → fix |
| A | `freekoko-app/` | A1 = U1 → A2 = U2 + U11 → A3 = M4 and all new IPC channels → A4 = U3 → A5 = U4 → A6 = U5 → A7a catalogue and stores → A7b picker and parameters → A8 = U7 + U9 → A9 = U8 + U10, with reviews and fixes after A3, A7b and A9 |
| P | `Makefile`, `electron-builder.yml`, workflows, `NOTICE.md`, docs | One block after lanes S and A finish |

A final integration review checks the sidecar and app contracts against each other and runs both models end to end.

### Release gate

- All acceptance items above.
- A clean-machine run of the unsigned DMG with networking off: English and German generation, streaming, save, audiobook, history, relaunch.
- Feature inventory in 5.5 checked off.
- VoiceOver pass over Generate and the voice picker.

---

## 7. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| ORT static lib does not link beside MLX, or the third-party binary is unacceptable | Medium | M0 gate; MLX fallback specified; self-build from `microsoft/onnxruntime` tag `v1.32.0` (`tools/ci_build/github/apple/build_apple_framework.py`) as a third option. |
| G2P parity stalls on regex semantics | Medium | Per-pass tests, kartoffel-wasm as second reference, time-boxed JavaScriptCore fallback. |
| Upstream model churn changes the ONNX contract | Medium | Commit pin plus checksums; upgrades are a deliberate manifest change. |
| Lexicon licence (CC BY-SA origin) or undocumented voice provenance | Accepted | Owner decision: ship under the stated CC BY 4.0 and Apache-2.0 terms with full attribution. |
| Loudness steps or pitch drift between Kartoffel chunks | Low to medium | Short chunks; per-request normalisation as the documented alternative; listening check in M3. |
| Views kept mounted change effect timing (Logs virtual list height, History first load) | Medium | Re-measure on show; explicit acceptance in U3 and U7. |
| Popover API and anchor positioning in tests | Low | Stub in Vitest setup; pure catalogue logic is tested separately. |
| Start-up budget: second model load competes with the 30 s health timeout | Low | Kartoffel loads after bind, off the health path. |
| Accelerators or window focus behave differently with the Dock hidden | Medium | Verify in U2; `before-input-event` fallback. |
| 74 anonymous voices overwhelm users | Medium | Derived names, six recommended, audition, favourites, recents, gender filter. |

---

## 8. Open decisions for the owner

Each has a default that this PRD assumes; implementation proceeds on the default unless overruled.

| # | Question | Default |
|---|---|---|
| O1 | Use the third-party prebuilt ONNX Runtime static binary (pinned by SHA-256) or self-build from Microsoft's source? | Prebuilt for v1; revisit if provenance matters for distribution. |
| O2 | Swift port of the G2P, or the faster JavaScriptCore-hosted TypeScript port? | Swift port, JavaScriptCore as time-boxed fallback. |
| O3 | Ship Kartoffel under its stated licence? | **Closed by owner (2026-12-29): yes.** CC BY 4.0 permits bundling, redistribution, conversion and commercial use with attribution; dizione is accounted for separately as Apache-2.0. No author contact needed. |
| O4 | Open the window on manual launch? | Yes. |
| O5 | Last-used voice and speed become the defaults? | Yes. |
| O6 | Hide Kartoffel voice `f04` (flagged as unclean on the sibling model's card)? | Keep; decide by listening in M3. |
| O7 | Kartoffel display names "Female 01", "Male 10", "Studio 01" with the raw id visible? | Yes. |
| O8 | Strength maximum 1.0 (author warns of speaker drift above)? | Yes, 0 to 1. |

---

## 9. Reference

### 9.1 Sources

- Model: `https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano` (README, `config.json`, `kartoffel_tinyvoca.py`, `src/tiny_voca/*`, `src/dizione/*`, tree and refs APIs)
- Sibling: `https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Small`
- TypeScript port and corpora: `https://github.com/GottZ/kartoffel-wasm`
- G2P and model upstreams: `https://github.com/n4ze3m/dizione`, `https://github.com/n4ze3m/tiny-voca`
- ONNX Runtime: `https://github.com/microsoft/onnxruntime` (tag `v1.32.0`), `https://github.com/csukuangfj/onnxruntime-libs/releases/tag/v1.32.0`
- Research artefacts from this planning session, if still present: `/tmp/ktv-research/` (downloaded repo files, ONNX and safetensors inspection scripts, ORT binaries). Not required; everything needed is in this document.

### 9.2 Not verified (resolve during the named milestone)

| Item | Resolve in |
|---|---|
| ORT static xcframework zip layout works as a SwiftPM binary target | M0 |
| ORT links beside MLX with no duplicate symbols; binary delta; real-time factor on Apple Silicon | M0 |
| Static ORT makes no network use | M0 |
| `g2p.npz` is stored uncompressed | M2 |
| kartoffel-wasm corpora contents and its zero-difference claim | M2 |
| Audibility of vocoder phase drift and per-chunk normalisation steps | M3 |
| CSS `AccentColor` resolves to the macOS accent in Electron 34 | U1 |
| Token contrast values | U1 |
| `wasOpenedAtLogin` reliability; accelerators with the Dock hidden | U2 |
| `App.historyPersist.test.tsx` passes unchanged with always-mounted views | U3 |

### 9.3 Existing defects fixed along the way

- 18 unavailable Kokoro voices offered in the UI (`normalizeVoice` discards `available`).
- History "duration" shows synthesis time; grade "A" is hard-coded.
- About deep link misses on first navigation.
- History first page is skipped when the store already holds a session item.
- Default speed is persisted without validation.
- Settings save failures are swallowed.
- `HealthResponse` in `shared/types.ts` declares `voices_loaded`, `version` and `pid`, which the sidecar never sends; align the type with the real response when adding `models`.

### 9.4 Documentation to update as milestones land

- `CLAUDE.md`: architecture diagram (engine registry, `models/` assets, ORT), the IPC channel count (stale: says 25, there are 27 invoke channels and 9 events before this work), new packaging requirement (`models/` in `extraResources`), the view-persistence and shell-player invariants replacing the "views unmount" assumptions.
- `.planning/ARCHITECTURE.md`: HTTP contract (it currently describes a `{voices,total}` shape, speed clamping and a request timeout that do not exist), engine seam, asset layout.
- `freekoko-sidecar/NOTES.md`: ORT linking notes and M0 measurements.
- `freekoko-app/NOTES.md`: window model and CSS organisation.
- `README.md`, `INSTALL.md`, `NOTICE.md`: German support, model credits, DMG size.

---

## 10. Implementation record

Written 2026-12-29 from the code and the two `NOTES.md` files. Where this section and the text above disagree, this section is right.

### Deviations

| Section | Planned | Implemented |
|---|---|---|
| 4.2 | Published xcframework as a SwiftPM URL target | SwiftPM rejects that archive (dangling symlinks). `scripts/fetch-onnxruntime.sh` wraps the `static_lib` archive into `freekoko-sidecar/Vendor/onnxruntime.xcframework`, as the fallback in 4.2 describes. |
| 4.3 | `ParamValue` is a string or a number | It has a third case, `unsupported`, so that any other JSON value gives `invalid_param` instead of `invalid_json`. |
| 4.3 | Registry is a dictionary | An array in registration order, with a snapshot of each engine's loaded state and voices, so `/health` never waits for a busy engine. |
| 4.4 | Two new error codes | A third one, 400 `text_unpronounceable`. In a longer text, a chunk without speech becomes 0.1 s of silence. |
| 4.4 | Not specified | `/tts` cancels synthesis when the client disconnects and therefore always answers `Connection: close`. A stream with a single chunk is synthesised before its header is sent. |
| 4.5 | 4 intra-op threads, to be set from M0 | 2 threads. The CPU memory arena is disabled, because it never gives memory back. |
| 4.6 | Reference behaviour throughout | Dizione adds input limits against hostile text (its README, "Input limits"). For a month spelled with `ſ`, `ı` or `İ`, on which the reference fails, the engine retries with plain letters. |
| 5.2 | Accent through CSS `AccentColor` if possible | Through `on:appearance-changed`; the keyword does not work in Electron 34. |
| 5.2 | Not specified | A crashed renderer is reloaded, at most 3 times in 60 s. |
| 5.6 | Popover prefers one side and flips | It takes the side with more room and shrinks to it. |
| 5.6 | Whether search respects the filters is not stated | A search covers all voices and ignores language and gender filters. |
| 5.6 | First-run German voice from `app.getLocale()` and no saved default | From `navigator.language`, only while the default is still the factory voice, no voice has been chosen or used, and history is empty. The voice changes once the German model has loaded. |

The G2P is a standalone package (`freekoko-sidecar/Packages/Dizione/`), as 4.6 specifies. The JavaScriptCore fallback was not needed.

### Items of 9.2

Resolved:

| Item | Result |
|---|---|
| ORT xcframework zip as a SwiftPM binary target | No; see above. |
| ORT beside MLX | Links with SwiftPM in a debug build. +31.9 MB, 10.1 to 13.3× real time with 2 threads (`freekoko-sidecar/NOTES.md` §7). |
| Static ORT makes no network use | None observed; the archive imports no socket symbols (NOTES §7). |
| `g2p.npz` is uncompressed | Yes. `NumpyArchive.swift` reads only uncompressed archives and loads it. |
| kartoffel-wasm corpora | They supply 3,942 of the 4,214 fixture texts, and the Swift port has zero differences on them. kartoffel-wasm's own zero-difference claim was not checked as far as the repository shows. |
| CSS `AccentColor` in Electron 34 | Not supported, according to `src/styles/tokens.css`. |
| `App.historyPersist.test.tsx` with always-mounted views | Its assertions are unchanged; only its mocks and settings fixture follow the new IPC contract. It passes. |

Open:

- `make sidecar` (xcodebuild) with ORT linked, and `make dmg-dir` launching and synthesising. Both need the Metal Toolchain or CI.
- Everything in the release gate that needs the packaged app, including the clean-machine run with networking off.
- Audibility of phase drift and of level steps between chunks. Levels were measured (at most 2.0 dB between neighbouring chunks, NOTES §8), but nobody has listened. This also leaves O6 (voice `f04`) open.
- `wasOpenedAtLogin` reliability: the code uses it; no result is recorded.
- Accelerators with the Dock hidden: the menu defines them and there is no `before-input-event` fallback; no result is recorded.
- Token contrast values: no measurement is recorded in the repository.
