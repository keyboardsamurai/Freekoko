# PRD: freekoko as the voice layer of the Mac

Status: in implementation. Base commit `c0d05c0` (branch `redesign-multimodel`).
This file is the brief for every worker. Read §0, §1, the contract sections your
block names, and your block in §6. `CLAUDE.md` (repo root) holds the existing
architecture and invariants; they all still apply unless this file says otherwise.

## 0. Goal, limits, rules

freekoko today turns pasted text into speech. This release makes it the thing
that speaks for the whole Mac, in four pillars:

1. **Everywhere**: global hotkeys (speak clipboard, speak selection,
   pause/resume, stop), tray quick actions, `freekoko://` URL scheme, a
   `freekoko` CLI, an OpenAI-compatible `POST /v1/audio/speech`.
2. **Reader**: read-along. The sentence being spoken is highlighted; clicking a
   sentence jumps there. Timings are saved with history. SRT/VTT export.
3. **Studio**: multi-voice scripts (cast → voices, per-block model params),
   regenerate one block, pause markup, pronunciation dictionary, Kokoro voice
   blending.
4. **Publishing**: import EPUB/PDF/DOCX/RTF/HTML/ODT/Markdown as chapters;
   export M4B with chapters, cover and metadata; M4A/FLAC for any history item.

Not in this release: new models or languages, voice cloning, SSML, word-level
timings, seek while a stream is still generating, OCR, MP3/Opus encoding,
anything that touches the network.

Hard limits: offline; sidecar binds 127.0.0.1 only; nothing that needs a
signing certificate; no HTTP endpoint reads or writes a caller-supplied file
path (any web page can POST to localhost); no new npm or Swift dependency
unless this file names it. Prefer macOS built-ins (AVFoundation, AudioToolbox,
PDFKit, `textutil`, `globalShortcut`, Popover API, `<dialog>`) and the
smallest code that works. Existing HTTP and IPC behaviour stays compatible:
changes are additive.

### Rules for every worker

- Shared checkout, other workers are editing other files at the same time.
  **Edit only the files your block owns** (plus new files in the directories it
  names). Need a change elsewhere? Report it; do not make it.
- **Do not commit, stash, reset, checkout or otherwise touch git state.**
- A build or typecheck error in a file you do not own is another worker
  mid-edit: wait a minute and retry, then judge your own files only and say so.
- Keep your context under 150k tokens: use `graft ask "<q>" --source --in <dir>/`,
  `graft skeleton <file>`, `graft grep "<literal>"` before reading whole files
  (never pipe graft through head/tail). Do not spawn subagents.
- Do not start the Electron app or a sidecar on port 5002 (the user may be
  running it). Manual sidecar runs use a port in 5020–5039.
- Tests come with the code; run them and report real numbers.
- Final message: what you built, test results as run, deviations from this
  file with the reason, anything not verified, and requests for other blocks.
  Under 400 words.

### Build and test

- Sidecar (`freekoko-sidecar/`): `swift build --build-system native`,
  `swift test --build-system native [--filter X]`. Plain `swift build` fails
  here (no Metal toolchain). Engine tests: `FREEKOKO_TEST_RUN_ENGINE=1`
  (Kokoro), `FREEKOKO_TEST_RUN_KARTOFFEL=1`.
- Swift packages under `freekoko-sidecar/Packages/<Name>/`: plain
  `swift build` / `swift test` in the package directory.
- App (`freekoko-app/`): `npm run typecheck`, `npx vitest run [path]`,
  `npm run lint`, `npm run build`.

## 1. Sidecar HTTP contract (additive)

### 1.1 `/tts` and `/tts/stream`

New optional body field `pronunciations: [{from, to, ignoreCase?: false}]`.
At most 1000 entries, `from` 1–100 non-blank chars, `to` ≤ 200 chars; otherwise
400 `invalid_param`, `details.param: "pronunciations"`. Body limit rises to
256 KB.

- Applied per chunk inside the sidecar, after chunking, so source offsets stay
  those of the request text. One compiled alternation per request, longest
  `from` first, single pass, replacements are not re-scanned. Word boundaries:
  `(?<![\p{L}\p{N}_])…(?![\p{L}\p{N}_])`.
- A chunk that grows past the engine's chunk limit is re-split and its pieces
  are joined with 0.15 s of silence into the one buffer for that chunk.

Pause markup in text: `\[pause\s+(\d+(\.\d+)?)\s*(ms|s)\]`, case-insensitive,
clamped to 0.1–10 s; anything else is literal text.

- A pause is its own chunk and its own stream frame: zeros lasting
  `max(duration − 0.30 s, 0.05 s)` (the client already adds 0.15 s either side).
- "Single chunk is synthesised before the header" becomes "single *speech*
  chunk". Zero speech chunks → 400 `text_empty`.
- `/tts` and `/v1/audio/speech` reject more than 60 s of total pause: 400
  `invalid_param`, `details.param: "text"`.

### 1.2 `POST /tts/plan`

Body and validation identical to `/tts/stream`. 200:

```json
{"model":"kokoro","sampleRate":24000,"gapMs":150,
 "chunks":[{"index":0,"start":0,"end":118},
           {"index":1,"start":119,"end":131,"pauseMs":800}]}
```

`start`/`end` are UTF-16 code-unit offsets into the request `text` exactly as
sent (leading whitespace included), `end` exclusive. Pronunciations do not
change ranges. `chunks.length` equals the stream's `totalChunks` for the same
body. One function builds the plan for `/tts`, `/tts/stream`, `/tts/plan` and
`/v1/audio/speech`. Offsets are accumulated incrementally (the chunker must stay
linear; `TextChunkerTests` gates that).

### 1.3 Kokoro voice blends

A Kokoro voice id may be an expression: `id(*w)?(+id(*w)?)*`, optional spaces,
2–4 terms, ≤ 200 chars. Weights are decimals in (0, 100], default 1,
normalised to sum 1. No duplicate ids. The first term decides the language. An
exact id match wins over parsing. Errors: unknown term → 400 `voice_not_found`
with `details.voice`; bad grammar or weight, or a model that cannot blend →
400 `invalid_voice` (new code).

Seam: `TTSEngine` gains `nonisolated func accepts(voice:loaded:) -> VoiceCheck`
with a default that is today's `contains` check; Kokoro overrides it with a
pure parser. `upstream-kokoro/Shared/KokoroEngine.swift` gets a minimal patch
(a defaulted `mix:` parameter on `generateAudio`, weighted sum of embeddings,
shape check before the sum because mlx-swift aborts on a broadcast error).
Record the patch under "Upstream patches" in `CLAUDE.md` (docs block does it;
report the wording).

### 1.4 OpenAI-compatible API

`POST /v1/audio/speech`, body `{model, input, voice, response_format?, speed?}`,
8000-char cap on `input`.

| Field | Rule |
|---|---|
| `model` | a registered id, or `tts-*` / `gpt-*` → `kokoro`; else `model_not_found` |
| `voice` | engine id or blend; else first loaded voice ending in `_<voice>`; else the model's default voice for OpenAI's stock names (alloy, ash, ballad, coral, echo, fable, onyx, nova, sage, shimmer, verse); else `voice_not_found` |
| `speed` | clamped to 0.5–2.0 |
| `wav` | `audio/wav` |
| `pcm` | `audio/pcm`, s16le 24 kHz mono |
| `aac` | `audio/aac`, ADTS |
| `flac` | `audio/flac` |
| `opus` | 400 `unsupported_format` (new code) |
| `mp3` or omitted | WAV bytes, `Content-Type: audio/wav`, header `x-freekoko-format-fallback: mp3` |

macOS has no MP3 encoder and mp3 is OpenAI's default, so a 400 would break
every stock client; the content type stays truthful. Errors under `/v1` use
the OpenAI envelope `{"error":{"message","type","param","code"}}` with our
codes. No CORS headers. `GET /v1/models` →
`{"object":"list","data":[{"id","object":"model","created":0,"owned_by":"freekoko"}]}`
for registered models plus `tts-1`.

Status codes overall. 400: `invalid_json`, `model_not_found`, `text_empty`,
`text_too_long`, `voice_not_found`, `invalid_voice`, `invalid_speed`,
`invalid_param`, `text_unpronounceable`, `unsupported_format`. 503:
`model_not_loaded`. 500: `synthesis_failed`.

## 2. Sidecar subcommands and packages

File work never goes over HTTP. The Electron main process spawns the sidecar
binary with a subcommand. Dispatch is on `argv[1]` in a hand-written
`static func main() async` on the `@main` struct, before
`await Self.main(nil)` (ArgumentParser `subcommands:` would fail on the
required `--resources-dir`). Subcommands write the result to stdout,
diagnostics to stderr, never touch `JSONLogger`, load no model, and end with
`fflush` + `_exit`.

Exit codes: 0 success; 1 failure with one line `{"error","message"}` on stdout;
2 usage error or invalid manifest (same JSON line).

The implementations live in two standalone local Swift packages (same pattern
as `Packages/Dizione`), so they build and test with plain `swift test`:

### 2.1 `Packages/AudioExport` (library `AudioExport`)

```swift
public enum AudioExport {
    /// `freekoko-sidecar encode`: manifest JSON on stdin, ndjson on stdout.
    public static func runEncodeCommand() -> Int32
    public enum StreamFormat { case aacADTS, flac }
    /// For HTTP `response_format`: mono Float32 PCM → encoded file bytes
    /// (via a UUID-named temp file, deleted afterwards).
    public static func encode(samples: [Float], sampleRate: Int, format: StreamFormat) throws -> Data
}
```

Manifest:

```json
{"output":"/abs/book.m4b","format":"m4b|m4a|flac|wav","bitrate":64000,
 "gapMs":0,"title":"…","author":"…","cover":"/abs/cover.jpg",
 "inputs":[{"path":"/abs/1.wav","title":"Chapter 1"}]}
```

- Inputs are concatenated in order with `gapMs` (0–5000, default 0) of silence
  between them. All inputs must share one sample rate (`mixed_sample_rates`).
- `m4b`: a chapter starts at every input that has a `title`. `m4a`/`m4b` carry
  title, author and cover as iTunes metadata; `flac` and `wav` ignore them.
- `m4a`/`m4b`: `AVAssetWriter`, AAC mono (default 64 kbps). Chapters: a text
  track associated as `chapterList`. Whether `AVAssetWriter` accepts that is
  unverified: start with a spike gated on a read-back test
  (`loadChapterMetadataGroups`). Fallbacks in order: `AVMutableMovie`, then
  writing the chapter atoms by hand. `flac`/`wav`/ADTS: `ExtAudioFile`.
- Write to `<output>.partial`, rename on success, remove on failure and on
  SIGTERM.
- stdout: `{"event":"progress","done":3,"total":12}` lines, then
  `{"ok":true,"output","durationMs","bytes","chapters":[{"title","startMs"}]}`.
- Error codes: `invalid_manifest`, `input_not_found`, `input_unreadable`,
  `cover_unreadable`, `mixed_sample_rates`, `encode_failed`.

### 2.2 `Packages/DocExtract` (library `DocExtract`)

```swift
public enum DocExtract {
    /// `freekoko-sidecar extract <file>`: JSON on stdout.
    public static func runExtractCommand(arguments: [String]) -> Int32
}
```

`.pdf` or `.epub`. stdout:
`{"format","title","author","language","chapters":[{"title","text"}]}`
(first three metadata fields nullable; paragraphs separated by `\n\n`). Errors:
`unsupported_format`, `file_not_found`, `encrypted`, `no_text`, `parse_failed`.

- PDF: `PDFDocument`, `page.string`. Join `letter-\nlowercase` (not before
  und/oder/and/or); single newlines → spaces; join pages when the last line
  lacks terminal punctuation; drop digit-only first/last lines and first/last
  lines repeated on at least half the pages. Chapters: top-level outline
  entries, else a heading regex on a page's first line, else one chapter.
- EPUB: ZIPFoundation (the one new declared dependency; the sidecar graph
  already resolves 0.9.20 through MLXUtilsLibrary, use a compatible
  requirement) → `container.xml` → OPF → spine order. Titles from the EPUB 3
  nav or the NCX; a spine item without a TOC entry is appended to the previous
  chapter. XHTML → text with `XMLDocument(data:options:.documentTidyHTML)` and a
  node walk.

## 3. App contract

### 3.1 `shared/types.ts` additions

```ts
export interface TextRange { start: number; end: number }             // UTF-16 offsets into the item text
export interface Segment extends TextRange { t0: number; t1: number } // seconds in the saved WAV, gaps included
export interface Pronunciation { from: string; to: string }
export interface VoiceBlend { name: string; expression: string }      // VoiceRef = `kokoro:${expression}`
export type ShortcutAction = 'speakClipboard' | 'speakSelection' | 'togglePlayback' | 'stop';
export type ShortcutStatus = Record<ShortcutAction, 'off' | 'ok' | 'failed'>;
export interface SpeakRequest { text: string; voice?: VoiceRef; speed?: number;
  source: 'clipboard' | 'selection' | 'url' | 'tray' }
export interface PlayerCommand { command: 'toggle' | 'stop' }
export interface SpeakFailure { code: string; message: string }
export interface IntegrationsInfo { apiBaseUrl: string;
  cli: { installed: boolean; path?: string }; accessibility: boolean }
export interface CliInstallResult { ok: true; path: string; onPath: boolean }
export interface ImportedChapter { title: string; path: string; chars: number }
export interface ImportedBook { title: string; author?: string; chapters: ImportedChapter[] }
export type ImportResult = { ok: true; book: ImportedBook } | { ok: true; canceled: true };
export interface BookMeta { title: string; author?: string; cover?: string }
export type HistoryExportFormat = 'm4a' | 'flac' | 'srt' | 'vtt';
export type StudioExportFormat = 'wav' | 'm4a' | 'flac';
export interface StudioExportRequest { itemIds: string[]; format: StudioExportFormat;
  title: string; gapMs: number }
export interface ExportResult { ok: true; savedPath?: string; canceled?: boolean }
export interface ExportProgressEvent { fraction: number }

// HistoryItem     += segments?: Segment[]
// TtsChunkEvent   += segments?: Segment[]          (the sentences of this chunk)
// TtsRequest      += pronunciations?: Pronunciation[]   (main fills it from settings)
// AudiobookJob    += titles?: string[]; book?: BookMeta
// AudiobookState  += book?: { status: 'encoding' | 'done' | 'error'; path?: string; message?: string }
// NavTab          += 'studio'
// AppSettings     += shortcuts: Record<ShortcutAction, string>;
//                    pronunciations: Pronunciation[]; voiceBlends: VoiceBlend[]
```

### 3.2 New IPC channels

Every invoke channel may also return `IpcError`.

| Channel | Direction | Payload → result |
|---|---|---|
| `speak:take` | R→M | – → `SpeakRequest \| null` |
| `shortcuts:status` | R→M | – → `ShortcutStatus` |
| `shortcuts:set-recording` | R→M | `boolean` → `OkResult` (true unregisters all global shortcuts until false) |
| `integrations:info` | R→M | – → `IntegrationsInfo` |
| `cli:install` | R→M | – → `CliInstallResult` |
| `permissions:accessibility` | R→M | `{prompt?: boolean}` → `{trusted: boolean}` |
| `history:export` | R→M | `{id, format: HistoryExportFormat}` → `ExportResult` |
| `studio:export` | R→M | `StudioExportRequest` → `ExportResult` |
| `export:cancel` | R→M | – → `OkResult` |
| `document:import` | R→M | `{path?: string}` → `ImportResult` (dialog when no path) |
| `dialog:choose-cover` | R→M | – → `{ok: true; path?: string}` |
| `on:speak` | M→R | none (renderer then calls `speak:take`) |
| `on:player-command` | M→R | `PlayerCommand` |
| `on:speak-failed` | M→R | `SpeakFailure` |
| `on:export-progress` | M→R | `ExportProgressEvent` |

Changed, additively: `tts:preview` accepts optional `text`; `tts:generate` and
`tts:generate-stream` results/events carry `segments`; `audiobook:start`
accepts `titles` and `book`.

### 3.3 Settings keys

| Key | Default | Validation |
|---|---|---|
| `shortcuts` | `{speakClipboard:'Control+Alt+S', speakSelection:'', togglePlayback:'Control+Alt+P', stop:'Control+Alt+.'}` | exactly these keys; each `''` or modifiers+key with at least one non-Shift modifier (or an F-key alone); no duplicates |
| `pronunciations` | `[]` | ≤ 500; `from` 1–100 chars; `to` 1–200 chars |
| `voiceBlends` | `[]` | ≤ 50; unique `name` 1–40 chars; `expression` ≤ 200 chars matching `^\w+(\*\d*\.?\d+)?(\+\w+(\*\d*\.?\d+)?){1,3}$` |

On load, a stored value that fails its validator is reset to the default
(`shortcuts` merged per action). Pronunciations apply to everything the app
synthesises; the CLI and the OpenAI endpoint bypass the app and do not get them
(document it).

## 4. Main-process design

**Handlers split (block C0a).** `electron/ipc/handlers.ts` is one 700-line
function. Mechanical split, no behaviour change: shared helpers →
`ipc/common.ts`; the audiobook runner → `ipc/audiobook.ts`; new stub
registrars `ipc/speakHandlers.ts`, `ipc/exportHandlers.ts`,
`ipc/importHandlers.ts`, all called from `registerIpcHandlers`. `main.ts`
creates the `HistoryStore` and passes it plus `getMainWindow` in deps.
`SidecarSupervisor.resolveBinary` becomes public.

**Segments (block MA).**
- `chunkTimings(chunkLengths, rate)` beside `assembleFloat32WithSilence`,
  sharing its padding: chunk i starts at Σ(len_j + pad) for j < i.
- `fetchTTSPlan` in `SidecarClient`. The stream handler awaits it before
  opening the stream; plan failure is non-fatal (no segments).
- Sentences: each speech chunk's range is split with
  `Intl.Segmenter(undefined, {granularity: 'sentence'})`; the chunk's duration
  is shared out in proportion to UTF-16 length. Pause chunks produce no segment
  but advance time. Whitespace-only pieces are dropped.
- Each `on:tts-chunk` event carries that chunk's `segments`; the finished item
  carries all of them. Segments are kept only if `plan.chunks.length ===
  totalChunks`; a partial (aborted) stream keeps the prefix it received.
- `tts:generate` is rebuilt on the stream path (one helper for both), keeps its
  8000 cap, and returns an item with segments.
- `HistoryStore`: `segments?` on add, stored inline; on load a malformed
  `segments` is stripped and the item kept. Old indexes load unchanged.
- `synthesisOptions` injects `settings.pronunciations` into every request.
- Suggested filenames are sanitised (blend ids contain `*` and `+`).

**Speak path (block MB).** `electron/speak/`:
- `SpeakService.request(req)`: validate text → make sure the server runs
  (`idle`/`crashed`/`error` → `supervisor.start()` and wait up to 90 s for
  `running`; `starting` waits; `port_in_use`, `stopping`, timeout fail) →
  `getMainWindow()` (create hidden, never show; reload if
  `webContents.isCrashed()`) → store one pending request (latest wins) → send
  bare `on:speak`. The renderer pulls with `speak:take` on that ping and once
  on mount, which removes the load race.
- Failures: `shell.beep()`, a disabled tray line with the reason,
  `on:speak-failed`. No `Notification`.
- Window gets `backgroundThrottling: false`.
- `globalShortcut` registered after startup and re-registered on settings
  change; `shortcuts:status` reports `isRegistered` per action.
- Tray gains Speak Clipboard, Pause/Resume, Stop.
- URL scheme: `protocols` in `electron-builder.yml` (C0a adds it);
  `setAsDefaultProtocolClient` only when packaged; `open-url` registered at
  module top with `preventDefault`, queued until startup is done; a URL launch
  does not show the window; `second-instance` scans argv for `freekoko://`
  (the only dev test path). Validation is a pure function: host ∈ `speak`,
  `toggle`, `stop`; text stripped of control chars, trimmed, 1–8000 chars
  (clipboard and selection: 200 000 cap); `voice` matches
  `^[\w.:*+ -]{1,200}$` with spaces mapped back to `+`; `speed` clamped
  0.5–2. Never log the text. A URL can only speak: no navigation, no settings.
- CLI: `resources/cli/freekoko`, a POSIX shell script over the HTTP API
  (`curl`, `afplay`): `freekoko say [-v voice] [-m model] [-s speed] [-o file]
  [text|-]`, `freekoko voices`, `freekoko models`, `freekoko status`. Port from
  `FREEKOKO_PORT` or the app's settings file. `cli:install` symlinks it into
  the first writable of `/usr/local/bin`, `/opt/homebrew/bin`, else
  `~/.local/bin` (created; `onPath: false`). Never overwrites a regular file;
  refuses under `/AppTranslocation/`.
- Speak selection, last step, own file, unbound by default: check
  `systemPreferences.isTrustedAccessibilityClient(false)`; untrusted → call
  with `true` to prompt and fail `accessibility_required`. Otherwise save the
  clipboard (text/html/rtf/image), clear it, wait 150 ms, post ⌘C via
  `osascript -l JavaScript` + `CGEventPost` (keycode 8), poll up to 600 ms,
  restore the clipboard, speak. Cannot be verified by tests; isolate it so it
  can be cut.

**Export (block MD).** `electron/export/`:
- `encodeRunner.ts`: `runEncode(manifest, {onProgress, signal})` spawns
  `<sidecar binary> encode` (`spawn`, not `execFile`), pipes the manifest to
  stdin, parses ndjson, resolves with the final line or rejects with the
  error code. One export at a time; cancel = SIGTERM. C0a creates this file
  with the signature and a `not_implemented` body so other blocks compile.
- `history:export`: `m4a`/`flac` through the runner (one input, title from the
  item); `srt`/`vtt` are pure writers over `segments` (`no_segments` for old
  items): one cue per segment, text = `item.text.slice(start, end)` with
  whitespace collapsed. Save dialog like `history:save-wav`.
- `studio:export`: resolves history item WAV paths in order, `gapMs` passed
  through; `wav` also goes through the runner.

**Import and book export (block ME).** `electron/import/`:
- `document:import`: by extension. txt → read; md → split on `#`/`##`, strip
  syntax; docx/rtf/html/odt → `/usr/bin/textutil -convert txt -stdout
  -encoding UTF-8 -noload`; pdf/epub → sidecar `extract` (`spawn`). Plain
  text without chapters splits on `^(chapter|kapitel|part|teil)\b` lines, else
  into parts of about 20 000 chars at paragraph breaks.
- Caps: 50 MB pdf/epub, 20 MB textutil formats, 5 MB txt/md, 5 000 000
  extracted chars, 60 s timeout. Errors: `import_unsupported`, `import_empty`,
  `import_too_large`, `import_failed`.
- Chapters are staged as `userData/imports/<id>/NNN_<slug>.txt` and returned
  as paths, so the existing file-based audiobook job runs them unchanged.
  Import directories older than 7 days are removed on the next import.
- `audiobook:start` with `titles`/`book`: after every file is done, encode
  `<outDir>/<sanitised title>.m4b` through the runner with one chapter per
  file (`titles[i]`, else the file's base name), cover and metadata;
  `AudiobookState.book` reports `encoding` → `done`/`error`. A failed encode
  leaves the WAVs in place. `dialog:choose-cover` picks a jpg/png.

## 5. Renderer design

**Shell (block C0b).** `NavTab` `'studio'` in `VIEWS` (App.tsx), `TABS`
(`useAppStore`), and main's `VIEWS` (C0a). Sidebar order: Generate, Studio,
Audiobook, History, then Logs and Settings; `shell.css` pins Logs with
`:nth-last-child(2)` instead of `:nth-child(4)`. Empty CSS files for every new
view/component are created and imported in `styles/index.css` here, so no
later block touches it. `SettingsView` gets a generic deep link (`sec-<id>`)
and mounts section stubs from `views/settings/`.

**Player core (block R1).** `AudioPlayer` stays store-free and gains props
`onTime(seconds)`, `onPlayingChange`, `onEnded`, `controlsRef`
(`{toggle, seek}`). `usePlayerStore` gains `segments`, `segmentIndex`,
`playing`, `reader`, `queue`, `controls`.
- `tick(t)` checks the current segment, else binary-searches the last segment
  with `t0 <= t`, and calls `set` only when the index changes. Chunk events
  append segments; a finished or history item brings its own. Static mode gets
  the same rAF loop while playing. `PlayerBar` uses selectors.
- Seek: static → `audio.currentTime = t`. Stream after `tts:done` → hand off
  early to the saved item at `seekTo` (a deliberate exception to "swap only on
  the final `onended`"). Stream still generating → no seek.
- `src/lib/speak.ts` extracts the start-stream code from `GenerateView`; a new
  generation replaces a running one. `useSpeakRequests()` in `App` handles
  `on:speak` (→ `speak:take`, default voice and params from the stores),
  `on:player-command` and `on:speak-failed` (status line).
- `playQueue(items)` plays items in order, advanced by `onEnded`.

**Reader (block R2).** `components/Reader.tsx`, mounted in `GenerateView` in
place of the textarea (which stays mounted but `hidden`, so draft, undo and
scroll survive).
- Renders the player clip's text, not the draft: segments index that text.
- Shown when `reader && clip`. Enter: starting a generation, or "Show Text" on
  the player bar (works for history, hotkey and Studio clips). Exit: "Edit
  Text" in the toolbar, Esc when idle, closing the player. On exit the caret
  goes to the current sentence when the clip is the draft.
- One `<span data-i>` per segment, memoised on `[text, segments]`. The active
  span is marked imperatively from `usePlayerStore.subscribe` (`data-active`):
  no re-render per sentence.
- `scrollIntoView({block: 'nearest'})`, smooth only under
  `prefers-reduced-motion: no-preference`; following pauses 5 s after a wheel
  event.
- Click → `controls.seek(t0)` (inert while generating). One tab stop; ↑/↓ move
  by sentence. No `aria-live`, no ARIA state changes.
- Pause markup: one sentence in the placeholder and an "Insert Pause" toolbar
  button.

**Settings sections (block R3).** One component per section in
`views/settings/`:
- Shortcuts: four rows with a `ShortcutRecorder`. Recording calls
  `shortcuts:set-recording(true)`, captures `keydown`; Esc cancels, Backspace
  clears, modifier-only keeps waiting. `lib/accelerator.ts` (pure): `e.code` →
  Electron accelerator, glyphs (⌃⌥⇧⌘), validation (needs ⌘/⌃/⌥ unless an
  F-key, reserved list, duplicates). Row errors from `shortcuts:status`. An
  Accessibility row for speak selection.
- Integrations: base URL, curl snippet for `/v1/audio/speech`, URL-scheme
  examples (percent-encode `+`), each with Copy; CLI status and Install.
- Pronunciation: "N entries · Edit…" opens a modal `<dialog>` with a
  word/respelling table, duplicate/empty validation, audition via
  `tts:preview` with `text`.

**Publishing UI (block R4).**
- Audiobook: "Import Book…" button and drop of epub/pdf/docx/rtf/html/odt →
  `document:import`; rows show an editable chapter title; Remove skips a
  chapter. Output `Segmented`: "Separate files | One M4B"; M4B reveals title,
  author, cover (`dialog:choose-cover`). States: "Reading book…" with
  `aria-busy`; `book.status` after the run.
- History rows: "Save As…" becomes a native `<select>` pull-down: WAV, M4A,
  FLAC, SRT, VTT. Subtitle options disabled when the item has no `segments`.
  Progress from `on:export-progress`.

**Blends (block R5).** `lib/blend.ts` (format, parse, normalise). Blends live
in settings (`voiceBlends`). `useCatalogStore` appends them as `VoiceInfo`
(id = expression, model `kokoro`, description "Heart 60 % · Adam 40 %") so
every consumer including `resolveDefaultVoice` works unchanged. `VoicePicker`
gets a "Blends" section and a "New Blend…" entry; rows hide the raw id.
`BlendDialog` is a sibling of the popover (a `showModal()` dialog inside a
closed popover would not render): 2–4 Kokoro voices with weights, audition via
`tts:preview`, name, save, delete.

**Studio (block R6).** `views/StudioView.tsx`, `store/useStudioStore.ts`
(persisted, validated in `merge`): `blocks[{id, speaker, text, params?,
audio?: {itemId, key}}]`, `cast[{name, voice}]`, `gapMs`.
- Generation is a store-level loop over stale blocks calling `tts:generate`
  (`key` = hash of text + voice + params; a block is stale when its key
  differs or its history item is gone). Each block becomes a history item, so
  playback and read-along come free. Stop takes effect between blocks.
- Play-through: `usePlayerStore.playQueue(items)`. Export: `studio:export`.
- Row: speaker input with a datalist, auto-growing textarea, status, Play,
  Regenerate, params popover built from `ParamField`, move, remove.
- Cast in a `<details>`, one `VoicePicker` per speaker.
- Empty state: a paste box feeding `parseScript()` (`Name: line`; an
  unprefixed line continues the previous block).
- Known ceiling: block audio shares History's 500-item cap and Clear All.

## 6. Blocks

Lanes are file-disjoint. `→` means "after".

### Sidecar

| Block | Owns | After | Proof |
|---|---|---|---|
| **SD** Encode | `freekoko-sidecar/Packages/AudioExport/**` | – | sine WAVs: duration, chapter titles and starts read back, metadata and artwork, FLAC length, ADTS sync word, `gapMs`, no partial file after failure |
| **SE** Extract | `freekoko-sidecar/Packages/DocExtract/**` | – | EPUB built with ZIPFoundation, PDF built with CoreGraphics + `PDFOutline`: spine order, TOC titles, entities, hyphen joins, page-number removal, outline chapters |
| **SB** Speech plan | `Audio/TextChunker.swift`, new `Audio/SpeechPlan.swift`, `Audio/Pronunciations.swift`, `Handlers/TTSHandler.swift`, `Server.swift`, tests, new `Tests/…/TestSupport.swift` (move `StubEngine`/`Reply` out of `ModelAPITests.swift`) | – | chunk ranges (collapsed source slice equals chunk text; linear time), plan length equals stream frames, pause frame length, single-speech-chunk 400, oversize replacement still one frame |
| **SC** Blending | new `Engine/VoiceBlend.swift`, `Engine/TTSEngine.swift`, `Engine/KokoroTTSEngine.swift`, the voice check in `TTSHandler.validate`, `upstream-kokoro/Shared/KokoroEngine.swift` | SB | grammar, normalisation, errors; one engine-gated synthesis test |
| **SF** Wire-up + OpenAI | `Package.swift`, `FreekokoSidecarMain.swift`, new `Handlers/OpenAIHandler.swift`, routes in `Server.swift`, tests | SB, SC, SD, SE | `Process` test: `extract` with no file exits 2 with one JSON line and no `sidecar_starting`; each format's magic bytes and content type, mp3 fallback header, aliases, error envelope; `otool -L` shows no new non-system dylib |

Paths are under `freekoko-sidecar/Sources/FreekokoSidecar/` unless given.

### App

| Block | Owns | After | Proof |
|---|---|---|---|
| **C0a** Contract + main scaffold | `shared/types.ts`, `electron/preload.ts`, `src/lib/ipc.ts`, `electron/store/SettingsStore.ts` + test, `electron-builder.yml` (`protocols`, `resources/cli` in `extraResources`), the `handlers.ts` split (§4), `electron/export/encodeRunner.ts` stub, `main.ts` (deps, `VIEWS` + `'studio'`), `SidecarSupervisor.ts` (visibility only) | – | suite, typecheck, lint green; settings defaults, repair, patch refusal; every non-`on:` channel has a handler |
| **C0b** Renderer scaffold | `src/App.tsx`, `useAppStore.ts`, `styles/index.css` + new empty CSS files, `controls.css`, `shell.css`, `Icon.tsx`, `lib/errors.ts`, `SettingsView.tsx`, stubs: `views/StudioView.tsx`, `views/settings/*`, `hooks/useSpeakRequests.ts` | C0a | `App.shell` (six items, Studio mounts), typecheck |
| **MA** Segments | `electron/ipc/handlers.ts`, `ipc/common.ts`, `SidecarClient.ts`, `assembleFloat32WithSilence.ts`, `HistoryStore.ts`, their tests | C0a | timings incl. the 0.15 s gap; sentence split; plan mismatch drops segments; partial keeps prefix; `tts:generate` stores segments; legacy index loads; bad `segments` stripped |
| **MB** Everywhere | `electron/main.ts`, `tray/TrayMenu.ts`, new `electron/speak/**`, `ipc/speakHandlers.ts`, `resources/cli/freekoko` | C0a | URL/text validation table; pending/take semantics; server-state branches with a fake supervisor; tray template; shortcut registration with a fake `globalShortcut`; install target choice in a temp dir |
| **MD** Export | `electron/export/**`, `ipc/exportHandlers.ts` | C0a | SRT/VTT golden strings; manifest content; cancel removes nothing but kills the child; `no_segments`; second export refused |
| **ME** Import + book | `electron/import/**`, `ipc/importHandlers.ts`, `ipc/audiobook.ts`, `audiobook.test.ts` | C0a | Markdown strip; chapter splitting; size caps; injected `spawn`/`execFile` for `textutil` and `extract`; malformed extract JSON; job with `book` calls the runner with one chapter per file |
| **R1** Player core + speak | `AudioPlayer.tsx/.css/.test`, `PlayerBar.tsx/.test`, `usePlayerStore.ts/.test`, `lib/speak.ts`, `hooks/useSpeakRequests.ts` | C0b | index changes once per segment; static seek; early-handoff seek; queue advance; toggle/stop; existing handoff tests green |
| **R3** Settings sections | `views/settings/**`, `components/ShortcutRecorder.tsx`, `lib/accelerator.ts`, `SettingsView.css` + tests | C0b | accelerator table; record, cancel, clear, conflict; dictionary validation; copy buttons |
| **R4** Publishing UI | `AudiobookView.tsx/.css/.test`, `lib/audiobook.ts`, `hooks/useAudiobookSync.ts`, `HistoryItem.tsx/.test`, `HistoryView.css` | C0b | import by picker and drop; rename and remove; M4B job payload; export formats; disabled subtitles |
| **R5** Blends | `lib/blend.ts`, `useCatalogStore.ts`, `lib/voiceCatalog.ts`, `VoicePicker.tsx/.css`, `components/BlendDialog.tsx`, tests | C0b | expression round trip; blend default not "missing"; section and labels |
| **R2** Reader | `components/Reader.tsx/.css/.test`, `GenerateView.tsx/.css/.test` | R1 | active span follows the store without re-render; click seeks; edit restores draft and caret; no live region |
| **R6** Studio | `views/StudioView.tsx/.css/.test`, `store/useStudioStore.ts`, `lib/studio.ts` | R1 | `parseScript`; stale detection; generate-all skips fresh blocks; stop; play-through; export payload |

Then: docs block (CLAUDE.md, ARCHITECTURE.md, NOTES, README), reviews per
lane plus one end-to-end, fix rounds, final verification.

## 7. Cannot be verified on this machine

Packaged app behaviour (URL scheme registration, CLI in Resources,
`xcodebuild` link with PDFKit/AVFoundation), the Accessibility grant for speak
selection, audio from a never-shown window, chapter display in Apple Books,
VoiceOver, shortcut conflicts with other apps, extraction quality on
multi-column or scanned PDFs.

## 8. Notes from finished blocks (read these; they override the text above)

**C0a (done).** New modules and exports:
- `electron/ipc/common.ts`: `HandlerDeps` (`supervisor`, `settings`, `logCapture`, `showMainWindow`, `getMainWindow`, `history`), `broadcast`, `synthesisOptions`, `wrapError`.
- `electron/ipc/audiobook.ts`: `runAudiobookJob`, `registerAudiobookHandlers`. `audiobook:start` receives `titles` and `book` but ignores them (ME wires them).
- `electron/ipc/speakHandlers.ts`, `exportHandlers.ts`, `importHandlers.ts`: `registerSpeakHandlers`, `registerExportHandlers`, `registerImportHandlers`, all stubs returning `not_implemented`.
- `electron/export/encodeRunner.ts`: `runEncode(manifest, {binary, onProgress, signal})`, `EncodeManifest`, `EncodeResult`, `EncodeOptions`, `EncodeError`. `binary` is required: pass `supervisor.resolveBinary()` (now public). `wrapError` does not know `EncodeError`; map its `code` yourself.
- `electron/ipc/channels.test.ts` asserts exactly one handler per invoke channel.
- `src/lib/ipc.ts` calls: `takeSpeakRequest`, `getShortcutStatus`, `setShortcutRecording`, `getIntegrationsInfo`, `installCli`, `checkAccessibility`, `exportHistoryItem`, `exportStudio`, `cancelExport`, `importDocument`, `chooseCover`. Events: `onSpeak`, `onPlayerCommand`, `onSpeakFailed`, `onExportProgress`.
- `tts:preview` already honours a non-blank `text` (untested). `pronunciations` is typed but not yet injected (MA).
- The CLI must be the file `resources/cli/freekoko`; only that name ships (as `Contents/Resources/cli/freekoko`).
- Shortcut validation: a printable ASCII or named key; `Shift+F5` and `Control+ä` are refused. If a default collides with a shortcut the user kept, repair leaves that action unset.

**SB (done).** Entry points in `TTSHandler` for a second handler (SF):
- `TTSRequest(text:voice:speed:model:params:pronunciations:)`, all but `text` optional.
- `validate(_:bounded:) async throws -> ValidatedRequest` (`bounded: true` applies the 8000-char and 60 s pause caps); result carries `engine`, `plan`, `voice`, `speed`, `textLength`. The voice check lives here.
- `render(_:) async throws -> [Float]`: the whole audio, gaps included, ready for `WAVEncoder.encode`.
- Both throw `TTSRequestError {status, code, message, details}`; `render` can also throw `CancellationError`.
- `Tests/…/TestSupport.swift`: `StubEngine` (records `receivedTexts`), `Reply`, `send`, `replaceDefaultEngine`.
- Details: 256 KB limit is on `/tts` only (`/tts/stream`, `/tts/plan` keep 4 MB). `from`/`to` lengths count UTF-16 units. Duplicate `from`: first wins; case-sensitive beats `ignoreCase`. `pauseMs` in the plan is the clamped requested length. Kokoro voices punctuation-only text; `kartoffel-nano` answers 400 for it.
- Sidecar tests can be run in parallel with `xcrun xctest` on the bundle built by `swift build --build-system native --build-tests`.

**SD (done).** `Packages/AudioExport`, API as §2.1. `AVAssetWriter` takes a tx3g text track as `chapterList`; no fallback needed.
- No MP3 encoder on macOS. AAC at 24 kHz mono: 16–64 kbps; `bitrate` snaps to the nearest valid rate; 64 is the default and the maximum.
- If the first input has no title, a chapter at 0 named after the book is added.
- Covers that are not JPEG/PNG are converted to JPEG. Non-mono or empty input → `input_unreadable`; `output` equal to an input → `invalid_manifest`. Inputs may be 16-bit or float WAV; WAV/FLAC output is 16-bit.
- The chapter track has no language (`und`).
- Callers: on cancel send SIGTERM and wait for exit (SIGKILL leaves the `.partial`). `progress` counts finished inputs: a single-file export reports only 1/1.
- SF: add `.package(path: "Packages/AudioExport")`; `runEncodeCommand()` and `encode(samples:…)` are synchronous and block their thread.

**MD (done).** `electron/export/encodeRunner.ts` (`runEncode`, `isEncoding`, `cancelEncode`; busy guard is inside `runEncode`: a second call rejects `EncodeError('export_busy')`; cancel rejects `export_canceled` once the child has closed), `electron/export/subtitles.ts` (`toSrt`, `toVtt`), `electron/ipc/exportHandlers.ts`.
- `export:cancel` stops whichever encode runs, the audiobook's included. A cancelled export returns `{ok: true, canceled: true}`.
- `runEncode` does not broadcast `on:export-progress`; the handlers do.
- Error codes the renderer may see: `export_busy`, `no_segments`, `invalid_format`, `invalid_request`, `export_failed`, `not_found`, and from the sidecar `invalid_manifest`, `input_not_found`, `input_unreadable`, `cover_unreadable`, `mixed_sample_rates`, `encode_failed`. TODO (integration): texts for these in `src/lib/errors.ts`.

**MA (done).** `electron/audio/segments.ts` (pure), `chunkTimings`, `fetchTTSPlan(port, req, signal?, timeoutMs = 5000)`; `tts:generate` and `tts:generate-stream` share `receiveSpeech`/`saveSpeech` in `handlers.ts`.
- An item without usable timings has no `segments` field (never `[]`). A pause chunk's event carries `segments: []`; with no usable plan the field is absent. If a chunk never arrives, segments stop there.
- `tts:generate` keeps a 120 s total limit (`timeout`, nothing saved): long German blocks on the CPU can reach it.
- Safe filename rule for voices: `voice.replace(/[^\w.-]+/g, '_')`.
- TODO (integration): `runAudiobookJob` drops `pronunciations` when building the `fetchTTSStream` request; add it there, keep it out of `AudiobookState`.

**C0b (done).** Renderer seams:
- `hooks/useSpeakRequests.ts` is a no-op called in `App` (R1 fills it). `useAppStore.speakError: string | null`: set it to a sentence and `App` shows a dismissible alert above the player.
- `views/settings/shared.tsx` exports `Section`, `Row`, `RowError`, `SectionProps` (`{settings, errors, save}`), `SettingKey`. `await save(key, value)` returns a boolean and fills `errors[key]` on failure. `<Section id="x">` creates the deep-link target `sec-x`. Section stubs to replace: `ShortcutsSection`, `PronunciationSection`, `IntegrationsSection`. Order: System, Generation defaults, Pronunciation, Shortcuts, Storage, Server, Integrations, About.
- `views/StudioView.tsx` stub, root class `.studio-view`.
- CSS files already imported in the views layer: `Reader.css`, `BlendDialog.css`, `ShortcutRecorder.css`, `StudioView.css`, `views/settings/sections.css` (plus the six existing view/component files). Never add an import.
- Sheet: `<dialog class="sheet">` with `.sheet-header`, `.sheet-body`, `.sheet-footer` (optionally inside one `<form>`); `.sheet-footer-start` pushes a button to the left.
- Pull-down: `<span class="pull-down"><select class="btn" value="">…</select><Icon name="chevron-down"/></span>`, first option `<option value="" hidden>Save As…</option>`.
- Icons added: `studio`, `import`, `export`, `text`, `pause-insert`, `keyboard`, `plus`, `link`, `blend` (`book`, `chevron-down` existed).
- Tests: `stubDialog()` from `src/test/dialog.ts` in `beforeEach` (happy-dom lacks `showModal` focus handling and Esc → `cancel` → `close`). App and Settings fixtures include the new settings keys and event stubs.
- `useRunKeys` ignores ⌘↩ and Esc while a `dialog[open]` exists.

**SE (done).** `Packages/DocExtract`, API as §2.2. ZIPFoundation `from: "0.9.20"`, its `Package.resolved` pinned to 0.9.20 (commit it).
- Usage errors: code `usage`, exit 2. Text/page/spine/ZIP limits exceeded → `parse_failed` with a clear message, never a shortened book (so an over-long book reaches the app as `import_failed`).
- EPUB: strict XML first, tidy only for broken markup; no TOC → headings start chapters; footnote asides dropped; `linear="no"` skipped unless in the TOC.
- PDF: a page usually becomes one long paragraph (PDFKit gives no paragraph marks).
- SF: after adding the dependency, check ZIPFoundation stays at 0.9.20 in the sidecar's `Package.resolved`.

**SC (done).** `Engine/VoiceBlend.swift` (parser, canonical form, voice check); `TTSEngine.accepts(voice:loaded:) -> VoiceCheck` (`accepted`/`unknown`/`invalid`), used by `TTSHandler.validate`.
- Canonical form: ids in request order, shares with at most 6 decimals summing to exactly 1, heaviest term absorbs rounding. `x-freekoko-voice` carries it. `/voices` never lists blends.
- A single weighted term (`af_heart*1`) is accepted and reported as `af_heart`. Weights need a leading digit (`.5` is refused, `0.5` is fine).
- Kokoro adds random noise per call: identical requests are never byte-identical.
- For `CLAUDE.md`, "Upstream patches": `upstream-kokoro/Shared/KokoroEngine.swift` — voice blending: `generateAudio` has a defaulted `mix: [(voiceId, weight)]` parameter (weighted sum of the embeddings, computed per call, never cached), and `blendableVoiceIds()` lists the voices whose embedding has the default voice's shape. Keep the shape check before the sum: mlx-swift aborts the process on a broadcast error. An unknown voice in `mix` throws, while an unknown bare `voiceId` silently becomes the default voice.

**ME (done).** `electron/import/{importDocument,chapters,markdown,staging}.ts`, `ipc/importHandlers.ts`, `ipc/audiobook.ts`.
- Staged `001_intro.txt` → `001_intro.wav`. While encoding `state.running` stays true (Cancel works); the last event has `running: false` and the final `book`. `book` is absent after a cancel or a failed file. A failed encode can be retried by restarting the job (WAVs are skipped).
- Bad `titles`/`book`/`cover` → `invalid_request`. The 60 s timeout → `import_too_large`. The audiobook job forwards `pronunciations` (MA's TODO is closed).
- TODO (integration, wrong-audio risk): resume goes by filename only, so a second imported book in the same output folder can reuse the first book's `001_introduction.wav`. Fix in `audiobook.ts`: record a hash of text + synthesis options per output in a manifest in the output folder and skip only on a match.

**MB (done).** `electron/speak/{SpeakService,SpeakFeature,Shortcuts,speakText,cliInstall,speakSelection}.ts`, `ipc/speakHandlers.ts`, tray items, `main.ts` wiring, `resources/cli/freekoko`.
- Electron 34's autoplay policy is already `no-user-gesture-required`. A request the renderer does not take within 30 s is dropped (`window_unavailable`). Stop also cancels a request still waiting for the server. Clipboard text over 200,000 chars is refused; long text is passed on whole (`tts:generate-stream` has no cap).
- `SpeakRequest.voice` is always a full `model:voice`. The renderer must call `speak:take` on mount as well as on `on:speak`.
- `integrations:info.apiBaseUrl` is `http://127.0.0.1:<port>` (no `/v1`). Error codes: `app_translocated`, `cli_missing`, `cli_exists`, `cli_install_failed`. `on:speak-failed` carries a displayable `message`.
- CLI: `freekoko voices` lists `model:id`; `say -v` accepts that form; `/tts` caps CLI text at 8,000 chars.
- TODO (integration): `main.ts` passes `speak` and `cliSource` as extra fields on the deps object and `registerSpeakHandlers` casts to read them; add both to `HandlerDeps`.

**SF (done).** Subcommand dispatch in `FreekokoSidecarMain.swift`; `Handlers/OpenAIHandler.swift`; `Package.resolved` unchanged. Sidecar suite: 104 run, 15 skipped, 0 failures (with both engine flags: 1 skipped). Debug binary +0.8 MB, no new non-system dylib or bundle; subcommand launch ~100 ms.
- Missing `model`/`voice` use defaults; missing `input` or a body over 256 KB → `invalid_json`; a failed encode → 500 `synthesis_failed`.
- TODO (sidecar fix): `AudioExport` FLAC output under 4608 samples is an unreadable 42-byte file while `encode` reports `ok:true`. `OpenAIHandler` pads short FLAC as a workaround.

**R4 (done).** Audiobook import/M4B UI and History pull-down. `titles` always sent; `book` only for One M4B. `lib/audiobook.ts` copies the staged-file name pattern from `electron/import/staging.ts` (keep in sync). The draft is local state (lost on renderer reload).
**R3 (done).** `lib/accelerator.ts`, `components/ShortcutRecorder.tsx`, `views/settings/{PronunciationForm,pronunciations,useAudition,CopyButton}`; `shared.tsx` gained `Row` props `below`/`errorId` and `useMainValue`. Shortcuts go by key position (a German keyboard shows US letters). CLI error codes are mapped inside `IntegrationsSection.tsx`.
**R5 (done).** `lib/blend.ts` (`formatBlend` ports the sidecar's rounding), blends as ordinary Kokoro `VoiceInfo`s in `useCatalogStore`, picker "Blends" section, `BlendDialog`. Editing a blend moves default voice, favourites and recents to the new ref; a Studio cast entry would keep the old ref (shown as a description).
- TODO (renderer integration): `lib/errors.ts` texts for `not_found`, `input_not_found`, `input_unreadable`, `cover_unreadable`, `mixed_sample_rates`, `invalid_format`, `invalid_request`, `export_failed`, `app_translocated`, `cli_missing`, `cli_exists`, `cli_install_failed`, `clipboard_busy`, `synthesis_failed`.

**R1 (done).** `usePlayerStore` state: `segments`, `segmentIndex` (−1 when none), `playing`, `reader`, `queue`, `queueIndex`, `controls`. Actions: `playQueue(items)`, `setReader(bool)`, `reset()` (unloads even while generating).
- Seek: `usePlayerStore.getState().controls?.seek(t0)`; it always starts playback. `selectCanSeek` is false while a stream is generating.
- `src/lib/speak.ts`: `speak(TtsRequest)` → `{requestId}` | `IpcError` | `null` (overtaken or stopped); marks the voice as used. `stopSpeaking()` unloads the player. For Generate's Stop keep `abortTTS`, so the partial clip stays loaded. The caller still saves defaults and handles `onTtsError` for its `requestId`.
- `reader` resets on unload (including a failed generation) and survives a clip change. "Show Text" on the player bar sets `reader` and switches to Generate.
- Queue: highlight `queue[queueIndex]`, not `playing` (which drops briefly between items). `playQueue` is ignored while a stream generates; a missing WAV stops the queue with the player's error. `onEnded` fires only for saved recordings.
- For `CLAUDE.md` (replace "so the swap happens on the final `src.onended` after `tts:done`, never mid-stream"): so the swap happens on the final `src.onended` after `tts:done`. One exception: `controls.seek()` after `tts:done` hands off early, and the saved item starts at the sought time (`pendingSeekRef`). Before `tts:done`, seeking does nothing. Teardown clears each source's `onended`, or late events would corrupt the next stream's counters.
- TODO (renderer integration): `lib/errors.ts` texts for `selection_empty`, `selection_failed`, `server_timeout`, `window_unavailable`, `port_in_use`; `ShellStatus.tsx` should use selectors on the player store.

**Fix A (done).** All 11 review findings + the `HandlerDeps` cleanup. §3.3 is superseded: blend validation matches `VoiceBlend.swift` (no spaces); invalid list entries are dropped on load, the rest kept; `from` needs a visible character and well-formed UTF-16. New: `clipboard_busy` failure; supervisor `gaveUp` flag (a speak request restarts the server; a crash loop fails at once).
- TODO (final fix): Speak Selection now refuses whenever the clipboard holds any format beyond text/HTML/RTF/image, which also refuses text copied from apps that add private formats (VS Code, Google Docs). Relax: refuse only when nothing saveable is on a non-empty clipboard.
- TODO (final fix, from reading, pre-existing): Stop Server during a crash backoff does not cancel the pending restart.

**Fix B (done).** All 9 review findings. Resume manifest `<outDir>/.freekoko-audiobook.json` (hash of text + synthesis options per output; unlisted WAVs are made again). Chapters over 30,000 chars split into parts of ~20,000; more than 2,000 chapters → `import_too_large`. An existing M4B from another book is kept; the new one becomes `<title> 2.m4b` (use `state.book.path`). `runEncode` has a `wait` option (book binding waits for a running export). New code `synthesis_failed` (stream dropped while the server is alive). Skipped files send `running` before `skipped`. `export:cancel` during binding: files stay `done`, no `state.book`.
- TODO (final fix): `app:open-url` rejects instead of returning an `IpcError` when `shell.openExternal` fails.

**Fix C (done, sidecar).** Sidecar suite 121 run, 0 failures.
- After replacement a chunk may not exceed 4 × the engine's chunk limit in UTF-16 units (1600 Kokoro, 800 German), and 8000 in total on bounded endpoints: 400 `invalid_param`, `details.param: "pronunciations"`. More than one hour of pauses: 400 `invalid_param`, `details.param: "text"`. Pause numbers over 20 digits stay literal text.
- Pronunciations use tries, not a regex (worst chunk 3.8 ms). `WAVEncoder` throws on a buffer that overflows its 32-bit header (500 `synthesis_failed`).
- `KokoroTTSEngine` halves a piece on token overflow (0.15 s gap at whitespace, none mid-word, 0.1 s of silence at depth 8), NFC-composes text, drops leftover combining marks, breaks unspaced runs every 100 chars, and works around an upstream crash (emoji before a Markdown link). Chunks are also cut at 4 × `maxChars` UTF-16 units. No change under `upstream-kokoro/`.
- `/tts` keeps its 256 KB body limit, which a full non-ASCII dictionary can exceed (`invalid_json`); `/tts/stream` allows 4 MB.
**Fix D2 (done, AudioExport).** Short FLAC fixed; every output is read back before `ok:true`; SIGINT/SIGHUP clean up; temp file is `.<uuid>.partial`; optional manifest field `"language"` (BCP 47) tags chapter and audio tracks, default = first preferred system language for chapters. The app does not pass it.
**Fix E (done, renderer).** Late-chunk slip in `AudioPlayer`; a Studio script owns its `speed` and `defaultVoice`; `blockKey` hashes the pronunciation entries whose `from` occurs in the text; `speakWhen` retries `model_not_loaded` for up to 10 s; `loaded` lives in `useHistoryStore`; paste box lists detected speakers with checkboxes; `ShellStatus` announces Studio start/end.
- For `CLAUDE.md` (streaming play/pause bullet): A chunk that arrives after the scheduled audio ran out shifts `startedAt` and `nextStartTime` by the same slip, so chunks never overlap and `ctx.currentTime - startedAt` stays a position in the saved WAV. Never schedule at a past time. A pause is not slip, because the clock is frozen.
- For `CLAUDE.md`: A Studio script owns its speed and default voice, copied from the app defaults when it is created. The reader marks the current sentence directly in the DOM (`data-active`); do not turn it into a React prop.
**Fix F (done, renderer).** Pronunciation sheet keeps unsaved edits across a tab change and asks before discarding; importing into a finished, unedited list replaces it; Clear List; `AudiobookState.book.code`; all error codes have texts in `lib/errors.ts`.

## 9. Implementation record

As of 2026-12-29, uncommitted on top of `c0d05c0`. The current design is in `ARCHITECTURE.md` and the two `NOTES.md`.

**Shipped**

- **Everywhere**: global shortcuts, tray actions, `freekoko://`, the `freekoko` CLI, `POST /v1/audio/speech`, `GET /v1/models`.
- **Reader**: sentence timings on chunks and history items, read-along with click to seek, SRT and VTT export.
- **Studio**: scripts with a cast, per-block options and regeneration, pause markup, pronunciation dictionary, Kokoro blends, export as WAV, M4A or FLAC.
- **Publishing**: import of EPUB, PDF, DOCX, DOC, RTF, ODT, HTML, Markdown and text; M4B with chapters, cover and metadata; M4A and FLAC for history items.

**Deviations from §1 to §5**

- §1.1: pronunciations use tries, not a regular expression. A chunk may grow to at most 4 times the engine's limit. Streams and plans accept at most one hour of pauses. The 256 KB body limit applies to `/tts` and `/v1/audio/speech`; stream and plan keep 4 MB.
- §1.3: weights need a leading digit. A single weighted voice is accepted and reported as the plain voice.
- §2.1: no fallback for the chapter track was needed. The temporary file is `.<uuid>.partial`. `language` is a new manifest field that the app does not send.
- §2.2: usage errors have the code `usage`. Exceeding a limit is `parse_failed`.
- §3.1: `AudiobookState.book` also has `code`.
- §3.3: blend expressions take no spaces. Invalid list entries are dropped on load and the rest kept.
- §4: `runEncode` can wait for a running encode. Audiobook resume uses a hash manifest instead of filenames. Chapters over 30,000 characters are split; more than 2000 chapters are refused. An M4B of another book is kept. New codes: `clipboard_busy`, `synthesis_failed`, `window_unavailable`, `server_timeout`.
- §5: a Studio script owns its speed and default voice.
- Beyond the plan: Kokoro halves pieces with too many tokens and is protected from text that crashed or stalled the upstream frontend.

**Not verified on this machine**

- The packaged app: URL scheme registration, the CLI in `Contents/Resources`, the `xcodebuild` link with PDFKit and AVFoundation
- The Accessibility grant and Speak Selection in real apps
- Audio from a window that was never shown
- Real registration of global shortcuts, and conflicts with other apps
- Chapter display in Apple Books
- VoiceOver
- Listening tests: blends, pauses, joins after a token overflow
- Extraction from multi-column PDFs
