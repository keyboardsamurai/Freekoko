# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository shape

Three projects in one tree, orchestrated by the root `Makefile`:

- `freekoko-sidecar/` — Swift 6 + Hummingbird 2 HTTP server on `localhost:5002`. Two engines: Kokoro (MLX, GPU) and `kartoffel-nano` (German, ONNX Runtime, CPU). Exposes `/tts`, `/tts/stream`, `/tts/plan`, `/voices`, `/models`, `/health`, and OpenAI-compatible `/v1/audio/speech` and `/v1/models`. The same binary has the subcommands `encode` and `extract`.
  - `Packages/Dizione/` — local Swift package, German text → token ids; Python port; see its `README.md`.
  - `Packages/AudioExport/` (M4B/M4A/FLAC/WAV files, `encode`) and `Packages/DocExtract/` (EPUB/PDF to chapters, `extract`); contracts in their `README.md`s.
  - `Vendor/` — git-ignored static ONNX Runtime (`make onnxruntime`); the package does not resolve without it.
- `freekoko-app/` — Electron 34 + React 19 + TypeScript (electron-vite 3.1, Vitest). Menubar GUI + supervisor for the sidecar + IPC bridge. `resources/cli/freekoko` is the shell CLI, a client of the HTTP API.
- `upstream-kokoro/` — vendored fork of `keyboardsamurai/kokoro-voice`. **Patched in place** (not a submodule); see "Upstream patches" below.

`models/kartoffel-nano/` (git-ignored) holds the German model; `scripts/` the downloads and SHA-256 manifests.

Design + rationale docs that future changes must stay consistent with:
- `.planning/ARCHITECTURE.md` — source of truth for IPC channels, supervisor lifecycle, risks (R1–R9).
- `freekoko-sidecar/NOTES.md` — MLX packaging quirks (MLXUtilsLibrary pin, duplicate-MLX fix, metallib), ONNX Runtime and the Kartoffel engine (§7–8), speech plan, blends, OpenAI API, subcommands, hostile text (§9–13).
- `freekoko-app/NOTES.md` — deviations from spec, redesign decisions (window, views, styling).

## Commands

Everything flows through the top-level `Makefile`. Common targets:

| Command | Notes |
| --- | --- |
| `make check-deps` | Verify Swift + Node 20+ + macOS + arm64. Run once on a new machine. |
| `make download-models` | Fetch Kokoro (~326 MB, `upstream-kokoro/Resources/`) and the German model (~60 MB, `models/kartoffel-nano/`), verified against `scripts/model-checksums*.txt`. |
| `make onnxruntime` | Fetch the pinned ONNX Runtime. `sidecar`, `dev` and `test` run it first; a bare `swift build` does not. |
| `make dev` | Swift debug build of sidecar + `electron-vite dev`. Sidecar runs on port 5002, renderer on Vite default 5173. |
| `make sidecar` | **Uses `xcodebuild`, not `swift build`.** Required because SPM's Cmlx target explicitly excludes `mlx/backend/metal/kernels` — `swift build` alone produces a binary that can't load GPU kernels. xcodebuild auto-compiles `.metal` files into `default.metallib` which the Makefile then stages at the SPM-style path. |
| `make app` | `npm ci && electron-vite build`. |
| `make dmg` | Full DMG via electron-builder. Requires both models on disk (fails fast if missing). |
| `make dmg-dir` | Unpacked `.app` only — skips DMG staging, doesn't require model weights. |
| `make test` | `swift test` in the sidecar and each of `Packages/*`, then `vitest run`. |
| `make clean` | Removes build artifacts. **Does not delete downloaded models.** |

Without the Xcode Metal Toolchain (as on the main development machine) `make sidecar`/`dev`/`test` and plain `swift build` fail; pass `--build-system native` to `swift build`/`swift test`.

Single-test invocations:

```bash
# Swift, from freekoko-sidecar/ (add --build-system native, see above)
swift test --filter TTSStreamHandlerTests
FREEKOKO_TEST_RUN_KARTOFFEL=1 swift test --filter Kartoffel   # needs models/
cd Packages/Dizione && swift test   # skips parity tests without models/
cd Packages/AudioExport && swift test   # same for DocExtract; plain swift build works here
# Vitest
cd freekoko-app && npx vitest run src/components/AudioPlayer.test.tsx
cd freekoko-app && npm run typecheck      # both tsconfigs
cd freekoko-app && npm run lint           # eslint, --max-warnings 0
```

## Architecture (big picture)

```
Renderer (React 19, Zustand)
  │  window.electronAPI  (contextIsolation: true, preload.ts)
  ▼
Electron main
  ├── SidecarSupervisor   spawn/health/restart (backoff [500,1000,2000,5000,10000], 5/60s)
  ├── LogCapture          ndjson stdout → ring buffer(1000) + file + 'on:log-line'
  ├── SettingsStore       electron-store wrapper, emits 'on:settings-changed'
  ├── TrayMenu            idle/starting/running/stopping/crashed/port_in_use/error, speak actions
  ├── speak/              SpeakFeature (shortcuts, tray, freekoko:// links) → SpeakService; CLI install
  ├── export/             encodeRunner → `freekoko-sidecar encode`; subtitles (SRT/VTT)
  ├── import/             document → chapters staged in userData/imports; `freekoko-sidecar extract`, textutil
  ├── audio/segments.ts   sentence timings from /tts/plan + chunk lengths
  ├── HistoryStore        WAV files + index.json under userData/history
  └── ipc/                handlers.ts registers all, with audiobook/speak/export/importHandlers + common;
                          57 channels (43 invoke, 14 push) in shared/types.ts IPC enum
  │  HTTP localhost:5002  (SidecarClient, Node fetch)
  ▼
Swift sidecar (Hummingbird 2)
  ├── FreekokoSidecarMain — argv[1] `encode`/`extract` run a package and exit; else the server
  ├── Handlers/TTSHandler — /tts (WAV), /tts/stream (binary frames), /tts/plan (chunk ranges)
  ├── Handlers/OpenAIHandler — /v1/*, on TTSHandler.validate + render
  ├── Audio/SpeechPlan (chunks + pauses), Audio/Pronunciations, Engine/VoiceBlend
  └── Engine/EngineWrapper — registry of TTSEngine actors + snapshot of their loaded state
        ├── KokoroTTSEngine → upstream-kokoro → KokoroSwift → MLX → GPU   (loads before bind)
        └── KartoffelEngine → Dizione → acoustic.onnx → vocoder.onnx → CPU (loads after bind)
```

Key cross-cutting invariants:

- **Streaming wire protocol** (`/tts/stream`, `POST`): 16-byte preamble `[FKST|u32BE sampleRate|u32BE totalChunks|u32BE 0]` then per-chunk frames `[u32BE chunkIndex|u32BE pcmByteLen|Float32 LE PCM]`. **Sidecar emits speech-only PCM.** The 0.15 s of silence between chunks (3600 samples at 24 kHz) is re-inserted twice client-side: by the main process during WAV assembly (same layout as `/tts`) and by the renderer in `nextStartTime`.
- **No HTTP endpoint reads or writes a caller-supplied file path**: any web page can POST to localhost. File work goes through the subcommands, which main spawns.
- **One speech plan.** `SpeechPlan` does the chunking for `/tts`, `/tts/stream`, `/tts/plan` and `/v1/audio/speech`. The length of `/tts/plan` must equal the stream's `totalChunks` for the same body, or segments are dropped. A `[pause 0.8s]` is a chunk and a frame of its own. Pronunciations apply per chunk after chunking, so they never move ranges.
- **Engine seam.** Handlers know only `TTSEngine`; it also judges voices (`accepts(voice:loaded:)`). No `model` in a request means Kokoro, with unchanged behaviour; `/voices` without `?model=` stays Kokoro's full catalogue with `available` flags. `/health` readiness is Kokoro's alone, whether or not other models load.
- **One buffer per chunk.** `totalChunks` is announced before synthesis, so an engine returns exactly one non-empty buffer per chunk and splits further only internally.
- **Request text must never tear a stream.** After the 200, an engine error kills the response. The only engine error text may cause is `NothingToPronounceError`: 0.1 s of silence, or 400 `text_unpronounceable` when it is the only speech chunk (hence a single speech chunk is synthesised before the header). Everything else is refused in `validate` (total pause, growth of a chunk through pronunciations) or absorbed by the engine: Kokoro halves a piece on token overflow.
- **Dizione's golden fixtures gate any change to it**: zero differences. Its documented input limits (`LimitTests.swift`) keep hostile text in linear time.
- **`segments`** (on history items and chunk events): UTF-16 offsets into the item text; `t0`/`t1` are seconds in the saved WAV, gaps included. An item without usable timings has no field, never `[]`; a pause chunk's event has `[]`.
- **Audiobook resume trusts `<outDir>/.freekoko-audiobook.json`** (hash of text + synthesis options per output), never a filename alone, which could put another book's audio into this one. A new synthesis option belongs in that hash.
- **One encode at a time, app-wide**, guarded inside `runEncode`. Cancel is SIGTERM, then wait for the exit; SIGKILL leaves a partial file.
- **Speaking from outside is pull, not push.** `SpeakService` keeps one pending request (latest wins) and sends a bare `on:speak`; the renderer calls `speak:take` on that and on mount.
- **`freekoko://` links are untrusted**: they can only speak, toggle and stop. Never log or quote their text.
- **Settings validators mirror the sidecar's grammar** (`SettingsStore.ts` ↔ `VoiceBlend.swift`, `Pronunciations.swift`; `src/lib/blend.ts` ports the rounding). A value only the app accepts makes every request fail.
- **Documents are hostile.** Keep the limits in `DocExtract.swift` (`Limits`) and `import/importDocument.ts`. Exceeding one is an error, never a shortened book.
- **Streaming play/pause uses `AudioContext.suspend()/resume()`**, not `HTMLAudioElement`. `ctx.currentTime` freezes while suspended, so `currentTime = ctx.currentTime - startedAt` works in both states with no wall-clock bookkeeping. A chunk that arrives after the scheduled audio ran out shifts `startedAt` and `nextStartTime` by the same slip, so chunks never overlap and that difference stays a position in the saved WAV. Never schedule at a past time. Buffers are `createBuffer(1, …, 24000) + copyToChannel + createBufferSource + start(nextStartTime)`.
- **History persistence must not depend on a view.** The `onTtsDone` → `useHistoryStore.getState().add()` subscription lives in `src/App.tsx`, not in a view or the player. AudioPlayer coordinates the static-playback handoff via refs (`pendingDoneItemRef`, `finalHandoffFiredRef`, `endedCountRef`) so the swap happens on the final `src.onended` after `tts:done`. One exception: `controls.seek()` after `tts:done` hands off early, and the saved item starts at the sought time (`pendingSeekRef`). Before `tts:done`, seeking does nothing. Teardown clears each source's `onended`, or late events would corrupt the next stream's counters.
- **The reader marks the current sentence in the DOM** (`data-active`), from a store subscription; do not turn it into a React prop.
- **A Studio script owns its speed and default voice**, copied from the app defaults when it is created.
- **One player, mounted in the shell.** `PlayerBar` renders the only `AudioPlayer`, driven by `usePlayerStore`. Never remount it mid-stream: it owns the `AudioContext` and scheduled buffers.
- **Views stay mounted**, only `hidden`, after their first visit. Effects must not rely on unmount to clean up or on mount to refresh; window key handlers check that their view is current (`useRunKeys`).
- **Voices are `VoiceRef`s** (`model:voice`, `shared/voiceRef.ts`) in settings, stores and picker. `TtsRequest`, `AudiobookJob`, `HistoryItem` and HTTP carry a bare id next to `model` (missing = `kokoro`). A blend is a Kokoro id such as `af_heart*0.6+am_adam*0.4`, so sanitise voices in filenames and percent-encode `+` in URLs.
- **Persisted stores validate in `merge`**, field by field: localStorage is untrusted. Use `src/store/storage.ts`.
- **CSS is imported only from `src/styles/index.css`**, which puts every file in a cascade layer; an import in a `.tsx` would be unlayered and beat them all.
- **IPC error contract.** Handlers return either a success payload or `IpcError` (`{ error: string, message?: string }`). A new error code needs a text in `src/lib/errors.ts`. Renderer wrappers in `src/lib/ipc.ts` use `isIpcError()` — don't bypass it by assuming success shape.

## Packaging (DMG) — non-obvious requirements

The packaged `.app` has several landmines. When touching electron-builder config or the afterPack hook, preserve all of these:

1. **`hardenedRuntime: false`** — MLX requires JIT, which hardened runtime blocks. This means freekoko **cannot be notarized**, by design. Users clear quarantine with `xattr -cr /Applications/freekoko.app`. Do not try to "fix" this.
2. **`LSUIElement: true`** — tray-only app, no dock icon. If the tray fails to render, the app is completely invisible.
3. **Tray PNGs must be in `extraResources`** (`resources/tray/*.png` → `Contents/Resources/tray/`). `TrayMenu.iconFor()` resolves via `process.resourcesPath/tray/`; missing → `nativeImage.createEmpty()` → invisible tray.
4. **`mlx.metallib` must be next to the sidecar binary** (`Contents/Resources/sidecar/mlx.metallib`). The Makefile copies it from the xcodebuild output; `build/after-pack.cjs` re-copies it into the packaged `.app`. Without this the sidecar crashes at launch with "Failed to load the default metallib".
5. **Swift resource bundles must be next to the sidecar binary.** `KokoroSwift` uses `Bundle.module` at runtime. `build/after-pack.cjs` scans both the SPM release dir and the Xcode release dir for `*.bundle` directories and copies each into `Contents/Resources/sidecar/`, then ad-hoc re-signs them. Missing → `Fatal error: unable to find bundle named KokoroSwift_KokoroSwift`.
6. **`build/after-pack.cjs`** also runs `install_name_tool` + ad-hoc `codesign --entitlements build/entitlements.mac.plist` on the sidecar so dylibs resolve from inside the `.app` and launchd accepts the binary.
7. **`models/kartoffel-nano/` and `NOTICE.md` must be in `extraResources`.** The model's files are listed one by one; add new assets there. electron-builder only warns about missing sources.
8. **ONNX Runtime is static** and must add no dylib and no bundle (check with `otool -L`). `AudioExport` and `DocExtract` add only system frameworks (AVFoundation, AudioToolbox, CoreMedia, ImageIO, PDFKit).
9. **`resources/cli/freekoko` must be in `extraResources`** (→ `Contents/Resources/cli/freekoko`; only that name ships) and keep its executable bit. `cli:install` symlinks it.
10. **`protocols` registers `freekoko://`.** The app claims the scheme only when packaged; in development pass the URL as an argument to a second instance.

## Upstream patches (be careful)

`upstream-kokoro/` is vendored, not a submodule, and contains local edits — do not clobber with an upstream pull without preserving these:

- `upstream-kokoro/Package.swift` pins `mlalma/MLXUtilsLibrary` to `exact: "0.0.6"`. HEAD removed `BenchmarkTimer`, which KokoroSwift still references. See `freekoko-sidecar/NOTES.md` §1.
- `upstream-kokoro/LocalPackages/MisakiSwift/` is a full vendored copy of MisakiSwift 1.0.6 with its product flipped to `type: .static`.
- `upstream-kokoro/LocalPackages/kokoro-ios/Package.swift` — KokoroSwift product is `type: .static` and consumes MisakiSwift via `.package(path: "../MisakiSwift")` instead of the URL pin.
- `upstream-kokoro/Shared/KokoroEngine.swift` — voice blending: `generateAudio` has a defaulted `mix: [(voiceId, weight)]` parameter (weighted sum of the embeddings, computed per call, never cached), and `blendableVoiceIds()` lists the voices whose embedding has the default voice's shape. Keep the shape check before the sum: mlx-swift aborts the process on a broadcast error. An unknown voice in `mix` throws, while an unknown bare `voiceId` silently becomes the default voice.

Rationale for the two `.static` products: both libraries statically link `mlx-swift`. When both were `.dynamic`, dyld registered MLX Objective-C classes twice and the sidecar ran with two independent Metal buffer pools — this contributed to a `[metal::malloc] Resource limit (499000) exceeded` crash on long generations. Flipping both to `.static` absorbs every MLX consumer into the single sidecar executable. Reverting either product to `.dynamic` brings the duplicate-class warnings back. See `freekoko-sidecar/NOTES.md` §2.

## Conventions

- **Local-only networking.** Sidecar binds `127.0.0.1`. Do not introduce outbound network calls (freekoko is fully offline post-install).
- **Licences.** The German model is CC BY 4.0, attributed in `NOTICE.md`; do not relicense it under freekoko's MIT.
- **No new dependencies that require a signing certificate.** Everything must work unsigned.
- **All new IPC channels go through `shared/types.ts` `IPC` enum + `preload.ts` + `src/lib/ipc.ts`.** Keep the three in sync.
- **`shared/types.ts` is the contract file** consumed by main, renderer, and tests. Treat it like a protocol — additive changes only, and bump both sides in the same commit.
