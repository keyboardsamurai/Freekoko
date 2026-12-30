# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository shape

Three projects in one tree, orchestrated by the root `Makefile`:

- `freekoko-sidecar/` — Swift 6 + Hummingbird 2 HTTP server on `localhost:5002`. Two engines: Kokoro (MLX, GPU) and `kartoffel-nano` (German, ONNX Runtime, CPU). Exposes `/tts`, `/tts/stream`, `/tts/plan`, `/voices`, `/models`, `/health`, and OpenAI-compatible `/v1/audio/speech` and `/v1/models`. The same binary has the subcommands `encode` and `extract`.
  - `Packages/Dizione/` — local Swift package, German text → token ids; Python port; see its `README.md`.
  - `Sources/FreekokoSidecar/FrontDoor.swift` — what is refused before a handler runs: foreign `Host`/`Origin`, bodies that are not JSON, idle and stalled connections.
  - `Packages/AudioExport/` (M4B/M4A/FLAC/WAV files, `encode`) and `Packages/DocExtract/` (EPUB/PDF to chapters, `extract`); contracts in their `README.md`s.
  - `Vendor/` — git-ignored static ONNX Runtime (`make onnxruntime`); the package does not resolve without it.
- `freekoko-app/` — Electron 34 + React 19 + TypeScript (electron-vite 3.1, Vitest). Menubar GUI + supervisor for the sidecar + IPC bridge. `resources/cli/freekoko` is the shell CLI, a client of the HTTP API.
- `upstream-kokoro/` — vendored fork of `keyboardsamurai/kokoro-voice`. **Patched in place** (not a submodule); see "Upstream patches" below.

`models/kartoffel-nano/` (git-ignored) holds the German model; `scripts/` the downloads and SHA-256 manifests.

Design + rationale docs that future changes must stay consistent with:
- `.planning/ARCHITECTURE.md` — source of truth for IPC channels, supervisor lifecycle, risks (R1–R9).
- `freekoko-sidecar/NOTES.md` — MLX packaging quirks (MLXUtilsLibrary pin, duplicate-MLX fix, metallib), ONNX Runtime and the Kartoffel engine (§7–8), speech plan, blends, OpenAI API, subcommands, hostile text and numbers, the front door and all limits (§9–14).
- `freekoko-app/NOTES.md` — deviations from spec, design decisions (window, views, styling, lost work, server), what was never verified, and the **list of known open items**.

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
FREEKOKO_TEST_RUN_ENGINE=1 swift test --filter 'HostileText|NumberPhoneme'   # needs Kokoro's weights; run after any edit under upstream-kokoro/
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
  ├── SidecarSupervisor   spawn/health/restart (backoff [500,1000,2000,5000,10000], 5/60s), port watchdog
  ├── question.ts         ask(): the only message box; runningWork.ts + quit.ts decide when to ask
  ├── log.ts              the only log: errors by code, never by message
  ├── LogCapture          ndjson stdout + main's warnings → ring buffer(1000) + file + 'on:log-line'
  ├── SettingsStore       electron-store wrapper, emits 'on:settings-changed'
  ├── TrayMenu            idle/starting/running/stopping/crashed/port_in_use/error, speak actions, running jobs
  ├── appMenu, contextMenu, dockIcon   menu bar (state from the page), right-click menu, Dock icon with the window
  ├── speak/              SpeakFeature (shortcuts, tray, freekoko:// links) → SpeakService; CLI install
  ├── export/             encodeRunner → `freekoko-sidecar encode`; subtitles (SRT/VTT)
  ├── import/             document → chapters staged in userData/imports; `freekoko-sidecar extract`, textutil
  ├── audio/segments.ts   sentence timings from /tts/plan + chunk lengths
  ├── HistoryStore        WAV files + index.json under userData/history
  └── ipc/                handlers.ts registers all, with audiobook/speak/export/importHandlers + common;
                          63 channels (48 invoke, 15 push) in shared/types.ts IPC enum
  │  HTTP localhost:5002  (SidecarClient, Node fetch)
  ▼
Swift sidecar (Hummingbird 2)
  ├── FreekokoSidecarMain — argv[1] `encode`/`extract` run a package and exit; else the server
  ├── FrontDoor — loopback Host/Origin, JSON bodies, request deadline, stalled readers
  ├── Handlers/TTSHandler — /tts (WAV), /tts/stream (binary frames), /tts/plan (chunk ranges)
  ├── Handlers/OpenAIHandler — /v1/*, on TTSHandler.validate + render
  ├── Audio/SpeechPlan (chunks + pauses), Audio/Pronunciations, Engine/VoiceBlend
  └── Engine/EngineWrapper — registry of TTSEngine actors + snapshot of their loaded state
        ├── KokoroTTSEngine → upstream-kokoro → KokoroSwift → MLX → GPU   (loads before bind)
        └── KartoffelEngine → Dizione → acoustic.onnx → vocoder.onnx → CPU (loads after bind)
```

Key cross-cutting invariants:

- **Streaming wire protocol** (`/tts/stream`, `POST`): 16-byte preamble `[FKST|u32BE sampleRate|u32BE totalChunks|u32BE 0]` then per-chunk frames `[u32BE chunkIndex|u32BE pcmByteLen|Float32 LE PCM]`. **Sidecar emits speech-only PCM.** The 0.15 s of silence between chunks (3600 samples at 24 kHz) is re-inserted twice client-side: by the main process during WAV assembly (same layout as `/tts`) and by the renderer in `nextStartTime`.
- **The server's front door.** `FrontDoorMiddleware` runs for every route and unknown paths: `Host` must be loopback, an `Origin` must be a loopback http(s) origin, a POST must be `application/json`. `--host` takes loopback addresses only. No CORS headers, ever. A new route goes through `Server.makeRouter()` and gets all this; HTTP tests must send the content type.
- **No HTTP endpoint reads or writes a caller-supplied file path**, front door or not: every local program can call it. File work goes through the subcommands, which main spawns.
- **Limits are on what is spoken, and count UTF-16 units.** `/tts` and `/v1/audio/speech`: 8000 before and after pronunciations, 45 minutes of audio. Everything synthesised before the answer's header (those two, and the single chunk of `/tts/stream`) goes through `TTSHandler.admitted`: 32,000 units in progress, then 429 `server_busy`. Values: `freekoko-sidecar/NOTES.md` §14.
- **Work that grows with the request leaves Swift's thread pool** through `TTSHandler.offPool` (decoding, planning, encoding); those threads also answer `/health`. Do not use Hummingbird's `idleTimeout`: it cuts off slow readers.
- **The request log has the route's path, never the client's**: a client must not write into the app's log.
- **One speech plan.** `SpeechPlan` does the chunking for `/tts`, `/tts/stream`, `/tts/plan` and `/v1/audio/speech`. The length of `/tts/plan` must equal the stream's `totalChunks` for the same body, or segments are dropped. A `[pause 0.8s]` is a chunk and a frame of its own; a number without a unit means seconds. The app's copy of the markup is `PAUSE` in `src/lib/format.ts`. Pronunciations apply per chunk after chunking, so they never move ranges.
- **Engine seam.** Handlers know only `TTSEngine`; it also judges voices (`accepts(voice:loaded:)`). No `model` in a request means Kokoro, with unchanged behaviour; `/voices` without `?model=` stays Kokoro's full catalogue with `available` flags. `/health` readiness is Kokoro's alone, whether or not other models load.
- **One buffer per chunk.** `totalChunks` is announced before synthesis, so an engine returns exactly one non-empty buffer per chunk and splits further only internally.
- **Request text must never tear a stream.** After the 200, an engine error kills the response. The only engine error text may cause is `NothingToPronounceError`: 0.1 s of silence, or 400 `text_unpronounceable` when it is the only speech chunk (hence a single speech chunk is synthesised before the header). Everything else is refused in `validate` (total pause, growth of a chunk through pronunciations, a text of only pauses and punctuation) or absorbed by the engine: Kokoro halves a piece on any `KokoroTTSError` (too many tokens, too many frames), so a new case there must mean "too long".
- **Hostile text is stopped twice.** `KokoroTTSEngine.speakable` is the guard at our boundary; the traps inside the vendored Misaki and Kokoro sources are also patched where they are. `KokoroHostileTextTests` tests the sinks without the guard. Keep both.
- **Dizione's golden fixtures gate any change to it**: zero differences. Its documented input limits (`LimitTests.swift`) keep hostile text in linear time.
- **`segments`** (on history items and chunk events): UTF-16 offsets into the item text; `t0`/`t1` are seconds in the saved WAV, gaps included. An item without usable timings has no field, never `[]`; a pause chunk's event has `[]`.
- **Audiobook resume trusts `<outDir>/.freekoko-audiobook.json`** (`{ hash, source }` per output; the hash is of text + synthesis options), never a filename alone, which could put another book's audio into this one. A new synthesis option belongs in that hash. Finished audio is found by hash and then moved to the name the chapter has now, or copied if it may be another list's; `source` only decides between the two. The manifest must list every file under its own hash at each step.
- **No finished audio is replaced unasked.** `audiobook:start` returns `replaces` and does nothing until the job comes back with those names in `replace`. A file that appeared later fails its chapter (`chapter_in_the_way`). The app never deletes the audio of a removed chapter.
- **The audiobook list is a saved store** (`useAudiobookStore`) and owns its voice, speed and parameters, taken from the app defaults when a list starts. Nothing in Audiobook writes the app defaults.
- **Partial audio is always saved.** However a `/tts/stream` for speech ends (Stop, server gone, quit, other speech), what arrived becomes a history item with `partial: true`, and a failure travels as `error` in the same `on:tts-done`. `on:tts-error` only comes when nothing was saved. Code that wants every failure uses `onStreamFailure`. A Studio block (`tts:generate`) that breaks is not saved.
- **Long work has no total deadline.** `tts:generate` and the streams end when the server stops, or when nothing arrives for 5 minutes (Node's `fetch`). Only previews (120 s), plans (5 s), catalogue and health calls have deadlines.
- **Long work waits for the server.** An audiobook job and a Studio run start the current chapter or block again when the supervisor has the server back, a bounded number of times; they end when the user stopped it or `gaveUp` is set.
- **A stream that ends early is an error**: `fetchTTSStream` compares the frames with `totalChunks` (`stream_incomplete`).
- **One encode at a time, app-wide**, guarded inside `runEncode`. Cancel is SIGTERM, then wait for the exit; SIGKILL leaves a partial file.
- **Speaking from outside is pull, not push.** `SpeakService` keeps one pending request (latest wins) and sends a bare `on:speak`; the renderer calls `speak:take` on that and on mount.
- **`freekoko://` links are untrusted**: they can only speak, toggle and stop. Never log or quote their text.
- **Every question goes through `ask()`** (`electron/question.ts`). It shows the window first: a message box without a visible window is synchronous on macOS and freezes the app, its timers and its signals. Never call `dialog.showMessageBox` elsewhere. Work that a server stop or a quit would end is registered with `trackWork`; stop and restart go through `stopServer`/`restartServer` in `ipc/handlers.ts`, never straight to the supervisor.
- **All of main logs through `electron/log.ts`**, never `electron-log`. Its hook replaces an `Error` by its code, or its class and first stack frame, because messages hold paths named after texts, texts the server quotes, and values from links. So never put a path, a text or `err.message` into the line itself. Every `log.warn` and `log.error` also shows in the Logs view.
- **Log lines change the supervisor's state only while it starts**, and only the raw `Error: bind(…(errno: 48)` line does. While the server runs, a TCP probe every 5 s watches the port: three refusals in a row end the server and the normal restart follows; a time-out proves nothing. After three such kills without 60 s of stable running it gives up.
- **Damaged files are set aside, never overwritten** (`electron/setAside.ts`): `index.damaged-<time>.json`, `config.damaged-<time>.json`. History writes its index before it deletes any audio.
- **The window opens only through `showMainWindow()`**, which also shows the Dock icon. The icon follows opening and closing, not the window's `show` and `hide` events.
- **Menu commands press the page's shortcut** (`src/hooks/useAppMenu.ts`), so each view's own checks apply. Change a shortcut in the view, in `KEYS` there and in `electron/appMenu.ts` together.
- **Settings validators mirror the sidecar's grammar** (`SettingsStore.ts` ↔ `VoiceBlend.swift`, `Pronunciations.swift`; `src/lib/blend.ts` ports the rounding). A value only the app accepts makes every request fail.
- **Documents are hostile.** Keep the limits in `DocExtract.swift` (`Limits`) and `import/importDocument.ts`. Exceeding one is an error, never a shortened book.
- **Streaming play/pause uses `AudioContext.suspend()/resume()`**, not `HTMLAudioElement`. `ctx.currentTime` freezes while suspended, so `currentTime = ctx.currentTime - startedAt` works in both states with no wall-clock bookkeeping. A chunk that arrives after the scheduled audio ran out shifts `startedAt` and `nextStartTime` by the same slip, so chunks never overlap and that difference stays a position in the saved WAV. Never schedule at a past time. Buffers are `createBuffer(1, …, 24000) + copyToChannel + createBufferSource + start(nextStartTime)`.
- **History persistence must not depend on a view.** The `onTtsDone` → `useHistoryStore.getState().add()` subscription lives in `src/App.tsx`, not in a view or the player. AudioPlayer coordinates the static-playback handoff via refs (`pendingDoneItemRef`, `finalHandoffFiredRef`, `endedCountRef`) so the swap happens on the final `src.onended` after `tts:done`. One exception: seeking after `tts:done` (a sentence, or the bar on release) hands off early, and the saved item starts at the sought time (`pendingSeekRef`). Before `tts:done`, seeking does nothing. Teardown clears each source's `onended`, or late events would corrupt the next stream's counters.
- **The reader marks the current sentence in the DOM** (`data-active`), from a store subscription; do not turn it into a React prop.
- **A Studio script owns its speed and default voice**, copied from the app defaults when it is created.
- **One player, mounted in the shell.** `PlayerBar` renders the only `AudioPlayer`, driven by `usePlayerStore`. Never remount it mid-stream: it owns the `AudioContext` and scheduled buffers. While a clip is loaded the bar only hides (`hidden`, its keys off), never unmounts; `selectBarShown` decides, for the bar and the menu alike.
- **A clip knows its `origin`** (`generate`, `studio`, `history`, `external`): the bar links to that view, and a clip heard to its end keeps the bar only there. Pass it to `start`, `play`, `playQueue` and `speak`. Speech from outside that interrupts the user's own shows a notice with Generate Again.
- **Views stay mounted**, only `hidden`, after their first visit. Effects must not rely on unmount to clean up or on mount to refresh; window key handlers check that their view is current (`useRunKeys`).
- **The shell owns what belongs to no view.** `ShellNotices` for notices (also "Saved …", from the one `savedPath` in `useAppStore`), `focusView`/`useKeepFocus` for where the focus goes, `useAnnouncement` for the live region.
- **Controls that are off for a while use `aria-disabled` and a guard, not `disabled`**, which drops the keyboard focus. Lists are one Tab stop (`src/lib/rows.ts`).
- **Voices are `VoiceRef`s** (`model:voice`, `shared/voiceRef.ts`) in settings, stores and picker. `TtsRequest`, `AudiobookJob`, `HistoryItem` and HTTP carry a bare id next to `model` (missing = `kokoro`). A blend is a Kokoro id such as `af_heart*0.6+am_adam*0.4`, so sanitise voices in filenames and percent-encode `+` in URLs.
- **Persisted stores validate in `merge`**, field by field: localStorage is untrusted. Use `src/store/storage.ts`.
- **CSS is imported only from `src/styles/index.css`**, which puts every file in a cascade layer; an import in a `.tsx` would be unlayered and beat them all.
- **IPC error contract.** Handlers return either a success payload or `IpcError` (`{ error: string, message?: string }`). A new error code needs a text in `src/lib/errors.ts`. Renderer wrappers in `src/lib/ipc.ts` use `isIpcError()` — don't bypass it by assuming success shape.

## Packaging (DMG) — non-obvious requirements

The packaged `.app` has several landmines. When touching electron-builder config or the afterPack hook, preserve all of these:

1. **`hardenedRuntime: false`** — MLX requires JIT, which hardened runtime blocks. This means freekoko **cannot be notarized**, by design. Users clear quarantine with `xattr -cr /Applications/freekoko.app`. Do not try to "fix" this.
2. **`LSUIElement: true`** — the app lives in the menu bar; the Dock icon shows only while the window is open (`electron/dockIcon.ts`). If the tray fails to render, an app whose window is closed is invisible.
3. **Tray PNGs must be in `extraResources`** (`resources/tray/*.png` → `Contents/Resources/tray/`). `TrayMenu.iconFor()` resolves via `process.resourcesPath/tray/`; missing → `nativeImage.createEmpty()` → invisible tray.
4. **`mlx.metallib` must be next to the sidecar binary** (`Contents/Resources/sidecar/mlx.metallib`). The Makefile copies it from the xcodebuild output; `build/after-pack.cjs` re-copies it into the packaged `.app`. Without this the sidecar crashes at launch with "Failed to load the default metallib".
5. **Swift resource bundles must be next to the sidecar binary.** `KokoroSwift` uses `Bundle.module` at runtime. `build/after-pack.cjs` scans both the SPM release dir and the Xcode release dir for `*.bundle` directories and copies each into `Contents/Resources/sidecar/`, then ad-hoc re-signs them. Missing → `Fatal error: unable to find bundle named KokoroSwift_KokoroSwift`.
6. **`build/after-pack.cjs`** also runs `install_name_tool` + ad-hoc `codesign --entitlements build/entitlements.mac.plist` on the sidecar so dylibs resolve from inside the `.app` and launchd accepts the binary.
7. **`models/kartoffel-nano/` and `NOTICE.md` must be in `extraResources`.** The model's files are listed one by one; add new assets there. electron-builder only warns about missing sources.
8. **ONNX Runtime is static** and must add no dylib and no bundle (check with `otool -L`). `AudioExport` and `DocExtract` add only system frameworks (AVFoundation, AudioToolbox, CoreMedia, ImageIO, PDFKit). Swift back-deployment libraries that the binary loads by `@rpath` (`libswiftCompatibilitySpan.dylib`, with Xcode 26 and later) are copied from the toolchain by `after-pack.cjs`; both workflows then start the packaged binary on the macOS 15 runner (`.planning/ARCHITECTURE.md` R16).
9. **`resources/cli/freekoko` must be in `extraResources`** (→ `Contents/Resources/cli/freekoko`; only that name ships) and keep its executable bit. `cli:install` symlinks it.
10. **`protocols` registers `freekoko://`.** The app claims the scheme only when packaged; in development pass the URL as an argument to a second instance.

## Upstream patches (be careful)

`upstream-kokoro/` is vendored, not a submodule, and contains local edits — do not clobber with an upstream pull without preserving these:

- `upstream-kokoro/Package.swift` pins `mlalma/MLXUtilsLibrary` to `exact: "0.0.6"`. HEAD removed `BenchmarkTimer`, which KokoroSwift still references. See `freekoko-sidecar/NOTES.md` §1.
- `upstream-kokoro/LocalPackages/MisakiSwift/` is a full vendored copy of MisakiSwift 1.0.6 with its product flipped to `type: .static`.
- `upstream-kokoro/LocalPackages/kokoro-ios/Package.swift` — KokoroSwift product is `type: .static` and consumes MisakiSwift via `.package(path: "../MisakiSwift")` instead of the URL pin.
- `upstream-kokoro/Shared/KokoroEngine.swift` — voice blending: `generateAudio` has a defaulted `mix: [(voiceId, weight)]` parameter (weighted sum of the embeddings, computed per call, never cached), and `blendableVoiceIds()` lists the voices whose embedding has the default voice's shape. Keep the shape check before the sum: mlx-swift aborts the process on a broadcast error. An unknown voice in `mix` throws, while an unknown bare `voiceId` silently becomes the default voice.

The next six files, under `upstream-kokoro/LocalPackages/`, were patched against hostile text and misread numbers. Each spot is marked `freekoko patch` in the source; `freekoko-sidecar/NOTES.md` §13 has the background.

- `MisakiSwift/Sources/MisakiSwift/English/EnglishG2P.swift` — a word has at most 100 parts (`maxWordParts`), because `phonemize` needs cubic time in them; a line break separates words, which it used to join into one; links are cut by `Range(_:in:)`, because UTF-16 offsets used as character offsets ended the process when an emoji came before a link.
- `MisakiSwift/Sources/MisakiSwift/English/Lexicon/Lexicon.swift` — `getSpecialCase` takes a word with points for an abbreviation only if the rest is letters, else "3.14" is lost; `getNumber` makes its `Decimal` from the text, and only below 2^63: `Decimal(Double)` ends the process on infinity and turns 1.06 into 1.0600000000000001024.
- `MisakiSwift/Sources/MisakiSwift/English/Num2Word/EnglishNum2Word.swift` — `toDecimal` rounds down before `intValue`, which wraps for a number with many decimals (123.456 gave -61); `convert` reads what does not fit an `Int` digit by digit (new `digits`), because `abs(Int.min)` ends the process. **The decimal fixes in this file and in `Lexicon.swift` belong together:** any one alone gives wrong numbers.
- `MisakiSwift/Sources/MisakiSwift/English/FallbackNetwork/EnglishFallbackNetwork.swift` — a word longer than the position table goes to the network in pieces; MLX does not check the index and read stray memory.
- `kokoro-ios/Sources/KokoroSwift/TTSEngine/KokoroTTS.swift` — `Constants.maxFrameCount` (1500, 37.5 s) and `KokoroTTSError.tooManyFrames`, checked before the alignment matrix, because the decoder's memory grows with the frames and a refused Metal allocation ends the process; text without a phoneme returns no samples instead of the model's padding.
- `kokoro-ios/Sources/KokoroSwift/TextProcessing/MisakiG2PProcessor.swift` — keeps one `EnglishG2P` per variant, so alternating US and British voices do not reload the dictionaries.

`freekoko-sidecar/Package.swift` pins `mlx-swift` to `exact: "0.30.2"`, like MisakiSwift's manifest: change both together. It also declares every module the sources import directly, because only SwiftPM's native build system forgives a missing one.

Rationale for the two `.static` products: both libraries statically link `mlx-swift`. When both were `.dynamic`, dyld registered MLX Objective-C classes twice and the sidecar ran with two independent Metal buffer pools — this contributed to a `[metal::malloc] Resource limit (499000) exceeded` crash on long generations. Flipping both to `.static` absorbs every MLX consumer into the single sidecar executable. Reverting either product to `.dynamic` brings the duplicate-class warnings back. See `freekoko-sidecar/NOTES.md` §2.

## Conventions

- **Local-only networking.** Sidecar binds `127.0.0.1`. Do not introduce outbound network calls (freekoko is fully offline post-install).
- **Licences.** The German model is CC BY 4.0, attributed in `NOTICE.md`; do not relicense it under freekoko's MIT.
- **No new dependencies that require a signing certificate.** Everything must work unsigned.
- **All new IPC channels go through `shared/types.ts` `IPC` enum + `preload.ts` + `src/lib/ipc.ts`.** Keep the three in sync.
- **`shared/types.ts` is the contract file** consumed by main, renderer, and tests. Treat it like a protocol — additive changes only, and bump both sides in the same commit.
