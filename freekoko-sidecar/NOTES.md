# freekoko-sidecar — Build Notes

This document captures open items and upstream quirks that affect how the
sidecar is built and packaged. It complements ARCHITECTURE.md §7 (Risk
Register). Update this file when the items below are resolved upstream.

## 1. MLXUtilsLibrary dependency resolution (applied workaround)

**Symptom.** `swift build` (in both `upstream-kokoro/` and
`freekoko-sidecar/`) failed with:

```
Sources/KokoroSwift/TTSEngine/KokoroTTS.swift:173:5: error: cannot find 'BenchmarkTimer' in scope
Sources/KokoroSwift/TTSEngine/KokoroTTS.swift:174:5: error: cannot find 'BenchmarkTimer' in scope
Sources/KokoroSwift/TTSEngine/KokoroTTS.swift:225:5: error: cannot find 'BenchmarkTimer' in scope
```

**Root cause.** Two packages in the graph declare different requirements
for `mlalma/MLXUtilsLibrary`:

| Package                                          | Requirement          |
|--------------------------------------------------|----------------------|
| `upstream-kokoro/Package.swift`                  | `branch: "main"`     |
| `upstream-kokoro/LocalPackages/kokoro-ios/...`   | `from: "0.0.6"`      |

SPM picks the branch-based requirement (HEAD ≈ tag 0.0.7), which contains
only `Utils/Log.swift`. The `BenchmarkTimer` symbol still referenced by
`KokoroSwift/TTSEngine/KokoroTTS.swift` was removed after v0.0.6, so the
KokoroSwift compile fails.

**Workaround (applied).** `upstream-kokoro/Package.swift` was patched in
place to pin `MLXUtilsLibrary` to `exact: "0.0.6"`. This is a 1-line change
inside the submodule-ish checkout. When `upstream-kokoro` is turned into a
proper git submodule (see ARCHITECTURE.md §1), this patch needs to either:

1. Be contributed back upstream to `keyboardsamurai/kokoro-voice` so the
   default `.package(..., branch: "main")` is replaced with an exact pin
   or a `"0.0.6"..<"0.0.7"` range, or
2. Be maintained as a dependency-override in `freekoko-sidecar/Package.swift`
   (SPM's `.package(url:, exact:)` at the root cannot override a
   `branch:` pin in a transitive dep — we'd need a fork), or
3. Motivate a fix in `mlalma/KokoroSwift` so it stops calling
   `BenchmarkTimer` (or conditionally compiles it out).

**Do not bump the upstream pin blindly** — verify `BenchmarkTimer`
compiles against the chosen MLXUtilsLibrary version first.

## 2. Duplicate MLX Obj-C class warnings at process startup — FIXED

**Historical symptom.** When the sidecar launched, stderr printed ~100
lines of:

```
objc[PID]: Class _TtC3MLX8MLXArray is implemented in both
  .../libMisakiSwift.dylib and .../libKokoroSwift.dylib ...
```

**Cause.** Upstream `KokoroSwift` and `MisakiSwift` both declared their
SPM products as `type: .dynamic` and both statically linked `mlx-swift`.
So the release build produced two dylibs, each with a full copy of MLX's
Objective-C classes. At dyld load, the ObjC runtime registered MLX
classes from one dylib, then flagged every class in the other as a
duplicate.

**Not harmless.** We saw a real multi-chunk playback crash
(`metal::malloc Resource limit (499000) exceeded` at array.cpp:323) that
was almost certainly aggravated by this: two MLX runtime instances =
two independent Metal buffer pools, each maintaining their own cached
allocations and never coordinating when the device hit its
`recommendedMaxWorkingSetSize`.

**Fix applied.**
1. Vendored `mlalma/MisakiSwift` 1.0.6 into
   `upstream-kokoro/LocalPackages/MisakiSwift/` and flipped its
   product to `type: .static`.
2. Flipped `upstream-kokoro/LocalPackages/kokoro-ios/Package.swift`
   (KokoroSwift) from `type: .dynamic` to `type: .static` for the same
   reason.
3. Updated KokoroSwift's manifest to consume the vendored MisakiSwift
   via `.package(path: "../MisakiSwift")` instead of the URL-based pin.

**Result.** No third-party dylibs ship alongside the sidecar any more.
`libKokoroSwift.dylib` and `libMisakiSwift.dylib` are gone; their code
(plus a single copy of MLX) is absorbed into the `freekoko-sidecar`
executable. Startup warning count went from ~100 to 0. The
`electron-builder afterPack` hook still runs its relocation / signing
logic, but now has no dylibs to relocate — which is the desired outcome.

**Tradeoff.** The executable is larger (no shared dylib), which is fine
for a local sidecar. If multiple consumers ever need the same MLX
binary, revert by flipping one product type back to `.dynamic`.

## 3. Bundle.module / R1 (ARCHITECTURE §7.R1)

Not yet observed. `KokoroConfig.loadConfig()` is called deep inside
`KokoroEngine.loadModel`, which only runs when real model weights are
present. During P1 we intentionally do not exercise the full load path
(no 326 MB of weights on this dev machine), so `Bundle.module` may still
fail for the CLI target at first real launch.

**Mitigation (unchanged from §7.R1).** If a real run surfaces this, add
an environment variable (`KOKORO_CONFIG_PATH`) that the sidecar passes
through to `KokoroConfig.loadConfig()`.

## 4. Dylib runtime search path (packaging, open for P6)

The debug binary at `.build/debug/freekoko-sidecar` resolves dylibs via
SPM's generated rpaths pointing back into `.build/`. When the sidecar is
placed inside the packaged Electron app at
`Contents/Resources/sidecar/freekoko-sidecar`, its rpath needs to either:

1. Point at a sibling `Frameworks/` directory containing the required
   dylibs (`libKokoroSwift.dylib`, `libMisakiSwift.dylib`, `libMLX*.dylib`,
   etc.), or
2. Be rewritten with `install_name_tool -add_rpath @loader_path/../...`
   during `make dmg`.

**Action for P6.** Build the sidecar with
`swift build -c release -Xlinker -rpath -Xlinker @loader_path/../Frameworks`
and then script `install_name_tool` / `codesign` inside
`electron-builder`'s `afterPack` hook.

## 5. Graceful shutdown fidelity

The current SIGTERM handler calls `Foundation.exit(0)` directly after
logging `shutdown_complete`. This matches ARCHITECTURE §2.8's observable
contract (electron sees the shutdown line then the process exits) but
does not drain in-flight Hummingbird responses for up to 5 seconds.

**Follow-up (P2 or later).** Wire Hummingbird's `ServiceGroup` /
`GracefulShutdownManager` with a top-level `withTaskCancellationHandler`
so the server stops accepting new connections and finishes in-flight
requests before the process exits. The current implementation is
acceptable for P1 acceptance criteria but worth revisiting before P6.

**`--exit-with-parent`.** With this flag the sidecar logs `parent_exited` and
exits with code 0 as soon as the process that started it dies, even by SIGKILL,
so a supervisor cannot leave an orphan holding the port. It watches the parent
it had at start-up, and exits at once if that is already launchd (pid 1). Without
the flag nothing is watched. It leaves through `_exit`, because `exit` destroys
MLX and ONNX Runtime state while other threads still compute, and then
segfaults. The SIGTERM handler still uses `exit` and has that problem.

## 6. MLX Metal buffer cache — idle footprint grew to 25+ GB (FIXED)

**Symptom.** After a few generations the sidecar sat idle at 25+ GB
(Activity Monitor "Memory"; `ps` RSS stays ~600 MB because the memory is
IOAccelerator/Metal, visible via `footprint -p <pid>`). Measured on a
128 GB machine with the 0.1.0 DMG binary: 8.9 GB after one 9-chunk stream,
9.1 GB after the same text again, 13 GB and 25 GB after two streams with
different text. Never released while idle.

**Cause.** MLX's Metal allocator keeps every freed buffer in a cache whose
default limit is `min(1.5 × recommendedMaxWorkingSetSize, 0.95 × RAM)`
(`mlx/backend/metal/allocator.cpp`). Cached buffers are only reused for
requests within a similar size band, and every chunk has a different
sample count, so the decoder's multi-GB conv/iSTFT intermediates rarely
match and the cache just accumulates.

**Fix.** `KokoroTTSEngine.synthesize` calls `Memory.clearCache()` (mlx-swift
0.30 API) after every chunk. Idle footprint is then the model weights only.
Alternative if per-chunk clearing ever shows up in timings: set
`Memory.cacheLimit` once at startup (e.g. 1–2 GB) and keep the hot set.

## 7. ONNX Runtime next to MLX (Kartoffel engine, M0 spike) — GO

Measured 2026-12-29 on an M4 Max, macOS 27.3, Swift 6.4.4, debug build with
`--build-system native`.

**How it is linked.** ONNX Runtime 1.32.0, static, CPU provider, called through
the C API (`Engine/Kartoffel/ORTSession.swift`). `Package.swift` points at
`Vendor/onnxruntime.xcframework`, which is git-ignored. **A fresh clone must run
`scripts/fetch-onnxruntime.sh` before a bare `swift build` or `xcodebuild`**,
otherwise the package does not resolve; `make sidecar`, `make dev` and
`make test` run it themselves. The script pins the archive by SHA-256
and is a no-op when that build is already present.

A plain `binaryTarget(url:checksum:)` on the published
`onnxruntime-macos-static-xcframework-1.32.0.xcframework.zip` does not work:
SwiftPM downloads it, then rejects it with "symlink 'Resources' points to a
nonexistent target" (the zip contains stray dangling symlinks). The script
therefore wraps the `static_lib` archive from the same release. It is
arm64-only and copies just the C headers.

**Go criteria (PRD 4.2).**

| # | Criterion | Result |
|---|---|---|
| 1 | Links | SwiftPM: pass. `xcodebuild` (`make sidecar`): **unverified**, no Metal Toolchain here |
| 2 | No new non-system dylib | Pass: `otool -L` output is identical before and after |
| 3 | No `objc[` lines, Kokoro still works | Pass: 0 lines, `/tts` returned audio; Kokoro and ORT also ran in one test process |
| 4 | Size delta at most 40 MB | Pass: 72,147,408 → 104,057,632 bytes, +31.9 MB (+22.1 MB after `strip -x`) |
| 5 | Real-time factor at least 5× | Pass, see below |
| 6 | No outbound connection | Pass: `lsof` polled every 0.2 s saw only loopback sockets; the static archive imports no socket, CFNetwork or Network symbols |
| 7 | `make dmg-dir` launches and synthesises | **Unverified**, needs CI |

`Network.framework` in `otool -L` was there before ORT.

**Real-time factor**, 245 tokens → 14.53 s of audio, acoustic plus vocoder,
median per run after one warm-up pass. The machine was busy with other work
(load average 110 to 170), so an idle machine should do better.

| Intra-op threads | Range of medians over 3 runs | Slowest single pass |
|---|---|---|
| 1 | 6.1 to 8.2× | 5.1× |
| 2 | 10.1 to 13.3× | 9.1× |
| 4 | 12.2 to 18.5× | 6.8× |

**Default: 2 intra-op threads** (`KartoffelEngine.load`). It is about double the required
speed even under load; 4 threads gain less and compete with the UI.

Reproduce with `FREEKOKO_TEST_RUN_KARTOFFEL=1 swift test --build-system native
--filter KartoffelSpikeTests`, which writes `/tmp/kartoffel-spike.wav`. ORT
prints `[E:onnxruntime…] Missing Input: stress` during that test on purpose.

Kokoro output is not bit-reproducible across requests, which is why
`TTSStreamHandlerTests.testStreamParityWithEnginePerChunkOutput` compares lengths.

## 8. The Kartoffel engine (`kartoffel-nano`)

`Engine/Kartoffel/KartoffelEngine.swift`, an actor behind the `TTSEngine`
protocol, registered in `FreekokoSidecarMain.swift` and loaded after bind from
`<models-dir>/kartoffel-nano/`. Everything runs on the CPU:

chunk (at most 200 characters) → `Dizione` (`Packages/Dizione`, token ids and
stress) → `acoustic.onnx` → `vocoder.onnx` → 10 ms fade-out → peak 0.92.

**Splitting.** The graphs do not check their limits (512 tokens, 3000 frames).
A piece over 480 tokens, or over 3000 frames after the acoustic pass, is cut
near the middle (after punctuation or at a space, else between two phones) and
both halves are rendered recursively. Numbers need this: ten 9-digit numbers
are 99 characters but more than 480 tokens.

**Text without speech.** The engine throws `NothingToPronounceError` for a chunk
such as `***`. In a longer text `TTSHandler` replaces that chunk with 0.1 s of
silence, because the stream has already announced its chunk count. As the only
chunk it is an input error: both routes answer 400 `text_unpronounceable`. For
that, `/tts/stream` synthesises a single chunk before it sends the 200 header.
Dizione, like the reference, throws `unknownMonth` for a date whose month is
spelled with `ſ`, `ı` or `İ`; the engine then retries the chunk once with `s`,
`i` and `I`, and treats a second failure as text without speech.

**Client disconnects.** `/tts` does not notice them: it finishes the whole text
(at most 8,000 characters) and drops the audio. Do not add Hummingbird's
`consumeWithCancellationOnInboundClose` there. It cannot tell a client that left
from one that only shut down its sending side (`printf … | nc`), which then got
a 500, and it rules out keep-alive. `/tts/stream` stops at its next write after
the client is gone and logs `tts_stream_cancelled` at info level;
`tts_stream_error` is for real failures.

**Measured** 2026-12-29, M4 Max, debug build, load average about 20 to 30:

| | |
|---|---|
| Load time | 221 ms, files already in the disk cache |
| Real-time factor, 500 characters through `/tts` | 13.9 to 14.3× (31.8 s of audio in 2.2 to 2.3 s) |
| Real-time factor, 2,000 characters through `/tts/stream` | 15.4× (13 chunks, 133 s) |
| Process footprint, both models loaded, nothing synthesised yet | 85 MB (262 MB peak during start) |
| Process footprint after 12 ordinary German requests | 303 to 313 MB |
| The same process after 6 digit-heavy and 4 more ordinary requests | 364 and 465 MB (two runs) |
| Speech rate at speed 1 | 11 (sad) to 18.5 characters per second |

**Threads.** 2 intra-op threads per session (see §7). `FREEKOKO_ORT_THREADS`
overrides it; values outside 1 to 64 are ignored.

**Memory arena.** Disabled for both sessions (`DisableCpuMemArena`). With it,
the last figure above was 682 and 686 MB, because ONNX Runtime keeps its largest
allocation for good. Median real-time factor on ordinary text, two runs each at
load average 30 to 53: 13.6 and 14.0× with the arena, 14.9 and 15.4× without.

**Loudness.** Normalisation is per rendered piece, as in the reference. Over six
voice and emotion combinations on long texts, the speech level of neighbouring
chunks differed by at most 2.0 dB (standard deviation 0.5 to 0.8 dB), so there
is no per-request normalisation. Nobody has listened to it yet.

**When the model is updated**, check these; none of them is verified at load:

- `config.json` must keep `sample_rate` 24000 and `hop` 256. The order of
  `speakers` is the speaker id of the graph, so always ship the matching file.
- The emotion order (`emotions` in the engine) and the symbol order
  (`Symbols.all` in Dizione, `vocab_size` 73) are hard-coded.
- The graph's tensor names, and its token and frame limits.
- The descriptions of the six recommended voices are hard-coded by voice id.
- Output is never bit-identical (unseeded noise in both graphs). Tests must
  compare lengths and levels, not samples.

Tests: `FREEKOKO_TEST_RUN_KARTOFFEL=1 swift test --build-system native --filter
Kartoffel`.

## 9. The speech plan, pauses and pronunciations

`Audio/SpeechPlan.swift` is the only place that turns a request's text into
chunks. `/tts`, `/tts/stream`, `/tts/plan` and `/v1/audio/speech` all get their
plan from `TTSHandler.validate`, so `/tts/plan` describes exactly the frames the
stream sends. Ranges are UTF-16 offsets into the text as sent, because the app
uses them as JavaScript string offsets.

**Pauses.** `[pause 0.8s]` or `[pause 800ms]`, any case, clamped to 0.1 to 10 s.
Anything else in brackets is ordinary text. A pause is a chunk and a frame of
zeros. The frame is 0.3 s shorter than requested, at least 0.05 s, because the
client puts 0.15 s on either side of every chunk. `pauseMs` in the plan is the
requested length after clamping.

**Pronunciations.** Applied to each chunk after chunking, so they never move a
range. Whole words only, longest `from` first, one pass, replacements are not
scanned again. The first of two entries for the same word wins, and a
case-sensitive entry beats one with `ignoreCase`. Matching uses tries, not a
regular expression: 1000 alternatives that share a long prefix cost ICU about a
millisecond per character.

**Limits.**

| What | Limit | Answer |
|---|---|---|
| Body | 1 MB on `/tts` and `/v1/audio/speech`, 4 MB on `/tts/stream` and `/tts/plan` | 400 `invalid_json` |
| Entries | 1000; `from` 1 to 100, `to` up to 200 UTF-16 units | 400 `invalid_param` (`pronunciations`) |
| A chunk after replacement | 4 × the engine's chunk limit, in UTF-16 units | 400 `invalid_param` (`pronunciations`) |
| Whole text after replacement, `/tts` and `/v1/audio/speech` | 8000 characters | 400 `invalid_param` (`pronunciations`) |
| Pauses in total | 60 s on `/tts` and `/v1/audio/speech`, one hour otherwise | 400 `invalid_param` (`text`) |

The 1 MB fits the app's largest dictionary: 500 × (100 + 200) UTF-16 units at 3
bytes are 450,000 bytes, about 470,000 with the JSON around them.

## 10. Kokoro voice blends

A Kokoro voice id may be a sum of 2 to 4 voices, `af_heart*0.6+am_adam*0.4`.
Weights are in (0, 100] with a leading digit, default 1, and are normalised to
sum 1. The first voice decides the language. An exact voice id wins over
parsing. `Engine/VoiceBlend.swift` holds the grammar; `x-freekoko-voice` carries
the canonical form. `/voices` never lists blends, and `kartoffel-nano` answers
400 `invalid_voice` for one.

`TTSEngine.accepts(voice:loaded:)` is the seam: by default a voice must be in the
loaded list; Kokoro overrides it.

The mixing itself is a patch in `upstream-kokoro/Shared/KokoroEngine.swift` (the
`mix:` parameter of `generateAudio`; see "Upstream patches" in the root
`CLAUDE.md`). Two traps: mlx-swift aborts the process when embeddings of
different shapes are added, so the shape is checked first; and an unknown bare
voice id silently becomes the default voice, while an unknown voice in `mix`
throws.

## 11. The OpenAI-compatible API

`Handlers/OpenAIHandler.swift` translates `POST /v1/audio/speech` into a
`TTSRequest` and uses `TTSHandler.validate` and `render`. The limits are those of
`/tts`.

- **`model`**: a registered id. `tts-*` and `gpt-*` mean `kokoro`, as does a
  missing model.
- **`voice`**: an id or blend; else the first loaded voice ending in `_<voice>`
  (`nova` gives `af_nova`); else, for OpenAI's stock names, the model's default
  voice; else `voice_not_found`.
- **`speed`** is clamped to 0.5 to 2, unlike on `/tts`.

| `response_format` | Answer |
|---|---|
| `wav` | `audio/wav` |
| `pcm` | `audio/pcm`, 16-bit little-endian, 24 kHz, mono |
| `aac` | `audio/aac`, ADTS |
| `flac` | `audio/flac` |
| `mp3` or missing | WAV with `Content-Type: audio/wav` and `x-freekoko-format-fallback: mp3` |
| anything else, such as `opus` | 400 `unsupported_format` |

macOS has no MP3 encoder, and `mp3` is what OpenAI clients ask for by default. An
error would break every one of them, so they get WAV under its true content type.
Encoding runs on a Dispatch thread, so it does not hold up `/health`. Errors use
OpenAI's envelope with our codes. There are no CORS headers.

## 12. Subcommands and the two packages

`freekoko-sidecar encode` and `freekoko-sidecar extract <file>` run one job and
exit. They load no model, write no log lines to stdout, and leave through
`_exit`. The dispatch is by hand on `argv[1]` in `FreekokoSidecarMain.swift`,
because ArgumentParser subcommands would fail on the required `--resources-dir`.

**Why not HTTP.** Any web page can POST to localhost, so an endpoint that takes a
path would let it read or write files. A child process also keeps a parser crash
away from the server and can be killed.

**Why packages.** `Packages/AudioExport` and `Packages/DocExtract` build and test
with plain `swift test`, without the Metal Toolchain or ONNX Runtime. Both add
only system frameworks. ZIPFoundation is the one declared dependency; it was
already in the graph through MLXUtilsLibrary and stays at 0.9.20.

- **Chapters.** `AVAssetWriter` accepts a tx3g text track associated as
  `chapterList`; no hand-written atoms are needed. The track is tagged with the
  manifest's `language`, else with the first preferred system language. The app
  does not send a language.
- **AAC** at 24 kHz mono goes up to 64 kbps, which is the default. Other rates snap
  to the nearest one the encoder has.
- **Short FLAC.** With its default packet of 4608 samples Core Audio wrote an
  unreadable 42-byte file for shorter audio and reported success. `encode` now
  handles short audio, and reads every output back before it reports `ok`.

## 13. Hostile text and Kokoro

The upstream text frontend is not safe for arbitrary input.
`KokoroTTSEngine.speakable` and `renderInHalves` work around it without a change
to `upstream-kokoro/`:

- **Combining marks** split a word into parts, and the time is cubic in their
  number. Text is NFC-composed and the remaining marks are dropped.
- **Long runs without spaces** have the same problem; they get a space every 100
  characters.
- **Emoji before a Markdown link** crashed the process: upstream finds
  `[word](/phonemes/)` by UTF-16 offset but cuts by character. When the two
  counts differ, a space between `]` and `(` hides the link.
- **`tooManyTokens`** is no longer an error. The piece is halved and both parts
  are rendered, with 0.15 s between them at white space and nothing inside a
  word. At depth 8 the piece becomes 0.1 s of silence.

Text with nothing left throws `NothingToPronounceError`. Punctuation alone is
rendered by Kokoro, while `kartoffel-nano` answers 400 for it. Tests:
`KokoroHostileTextTests`, partly gated on `FREEKOKO_TEST_RUN_ENGINE=1`.
