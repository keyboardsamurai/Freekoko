# freekoko-app — Notes

The P2 and P4 sections are history from the first build. Later sections win over earlier
ones. What is known to be open is listed at the end, under "Known open".

## What P2 delivered

- Electron 34 main process, preload, and renderer scaffold wired via
  `electron-vite` (config file: `electron.vite.config.ts`).
- `SidecarSupervisor` with full lifecycle: spawn, health polling with
  exponential backoff (250ms → 2s, capped at 30s), SIGTERM → SIGKILL
  stop, crash restart with the specified backoff `[500, 1000, 2000, 5000,
  10000]` capped at 5 attempts per 60s window, orphan SIGKILL on
  `process.on('exit')`, port-in-use detection from sidecar log lines (R9).
- `SidecarClient` with Node `fetch`, timeouts (3s health/voices, 30s TTS).
- `LogCapture` with newline-delimited JSON parsing, ring buffer (1000),
  file forwarding via `electron-log`, broadcast to renderer on `on:log-line`.
- `SettingsStore` typed wrapper around `electron-store` with in-process
  `changed` EventEmitter event wired to `on:settings-changed`.
- `TrayMenu` with idle/starting/running/stopping/crashed/port_in_use/error
  menus and three placeholder icon variants (22×22 + @2x).
- All 25 IPC channels of that time exposed via preload (63 now, see
  ARCHITECTURE §3.3). Real
  implementations for supervisor, settings, logs, window, app. Stubs for
  `tts.*` and `history.*` returning `{ error: 'not_implemented', phase: 'P3|P4' }`.
- Renderer shell: React 19 + Zustand, tab navigation, a status
  badge (replaced by `ServerBlock.tsx`), placeholder views that pass the "Logs view shows real sidecar stdout in
  real time" acceptance criterion via a subscription in `useSidecar`.
- Platform guard: non-darwin or non-arm64 shows `dialog.showErrorBox` and
  quits.
- Single-instance lock, menubar-first (`app.dock.hide()`, `window-all-closed`
  does not quit), lazy main window created only on demand.
- `before-quit` awaits `supervisor.stop({graceful:true})` before re-issuing
  `app.quit()` via `setImmediate`.

## Deviations from the spec

1. **electron-vite 3.1.0 instead of 2.3.0**. Required because Vite 6 (mandated
   by the spec) conflicts with electron-vite 2.x's `peer vite@^4 || ^5`.
   electron-vite 3.1.0 supports Vite 4/5/6. No API changes needed.

2. **Config filename is `electron.vite.config.ts` (dots)**, not
   `electron-vite.config.ts`. The electron-vite CLI looks up
   `electron.vite.config.{js,ts,mjs,cjs}` by convention.

3. **TypeScript `tsconfig.node.json` uses `module: ESNext` + `Bundler`**
   rather than CommonJS. This is required because `electron.vite.config.ts`
   uses `import.meta.url` to compute `__dirname` equivalents (ESM), and
   TypeScript's `import.meta` support requires ES2020+ module target.
   Source files are emitted as CJS by `electron-vite` regardless; the
   tsconfig only governs typechecking.

4. **Every icon comes from `scripts/generate-icons.mjs`** (`npm run
   generate:icons`): the three tray states, `build/icon.icns`, the About
   card's SVG and the README icon. One mark, a heart made of waveform bars.
   Tray art is black + alpha (template images), crisp at 1x and 2x.

5. **`outputDir` defaults to `~/Music/freekoko`.** The first build used
   `userData/history`, the app's own store in a folder that Finder hides. A
   stored value equal to that old default is replaced at start; any other stays.

6. **Deep links from the tray and the app menu** go through `on:navigate`,
   which `App.tsx` subscribes to.

## Known gaps

- `sandbox: false` is set on the main window so the preload can use Node imports.
- The CSP in `src/index.html` allows `unsafe-inline` for scripts and styles.

## Running locally

```bash
cd freekoko-app
npm install
npm run typecheck  # clean
npm run test
npm run build      # builds main + preload + renderer into out/
# npm run dev      # requires sidecar binary at ../freekoko-sidecar/.build/debug/freekoko-sidecar
```

## P4 — History + Logs UI (added)

Delivered:
- `src/views/HistoryView.tsx` — paginated list (50/page "Load more"), empty
  state, "Clear All" with `window.confirm` + `clearHistory(confirmed=true)`.
- `src/components/HistoryItem.tsx` — relative + absolute timestamps, voice
  badge (flag + gender + quality), 120-char preview with ellipsis, lazy
  audio load via `history.readWav`, Re-use Text → `useAppStore.reuseInGenerate`,
  Save As (delegated to main-process save dialog), Delete with confirm.
- `src/components/LogLine.tsx` — fixed 20px monospace row, level-colored
  badge, event + msg + extra fields.
- `src/components/VirtualList.tsx` — CSS-only virtualization, ~130 LOC,
  no third-party dep. Supports overscan, forwarded ref with
  `scrollToBottom`/`isAtBottom` imperative API.
- `src/views/LogsView.tsx` — level filter chips, auto-scroll toggle,
  pending-pill ("N new") when user scrolled up, role="log" aria-live="polite".
- `src/lib/format.ts` — `formatRelativeTime`, `formatDuration`, `truncate`,
  `parseVoiceId` (inline flag map — duplicated from GenerateView per the
  P4 brief to avoid circular deps).
- `src/store/useAppStore.ts` — added `pendingGenerate` + `reuseInGenerate`
  action for the Re-use Text handoff. Consumed by GenerateView via
  `consumePendingGenerate()`.

New devDependencies: `@testing-library/react`, `@testing-library/jest-dom`,
`happy-dom`.

Tests added (all passing):
- `src/lib/format.test.ts` (14 cases)
- `src/components/VirtualList.test.tsx` (3 cases)
- `src/components/LogLine.test.tsx` (7 cases)
- `src/components/HistoryItem.test.tsx` (4 cases)

Renderer-side test files use a `// @vitest-environment happy-dom` header
comment so they opt into a DOM environment while the default `node`
environment remains in place for main-process tests.

### Deviations / interop notes

- **P3 extended `src/lib/ipc.ts`** with the real `history.*` wrappers
  (`listHistory`, `deleteHistory`, `saveHistoryWav`, `clearHistory`,
  `readHistoryWav`). My HistoryView/HistoryItem imports those wrappers
  rather than talking to `window.electronAPI.history.*` directly, so
  if the preload channel shape changes further, only `ipc.ts` needs a
  tweak.

## Redesign (2026-12-29)

Structure: `.planning/ARCHITECTURE.md` §3.3 to §4. Below is what is easy to trip over.

**Window**

- Closing hides the window (`close` is prevented unless the app is quitting), so the
  renderer, its stores and any stream live on. Do not rely on a fresh renderer when
  the window opens again.
- A full-screen window must leave full screen before it hides; otherwise macOS keeps
  an empty black Space.
- Because the window is never recreated, a crashed renderer would stay dead. `main.ts`
  reloads it, at most 3 times in 60 s (`electron/crashLoopGuard.ts`).
- Bounds live in the settings file under `windowBounds`, outside `AppSettings`. They
  are untrusted: `restoreWindowBounds` checks them and fits them to a current display.
- `navigate()` waits for the page load, because the window may just have been created.

**Always-mounted views**

- `App.tsx` mounts a view on its first visit and then only sets `hidden`. Drafts and
  scroll positions survive, but effects no longer run on a tab switch.
- Hidden views still receive window events. `useRunKeys` takes `active`, or two views
  would both react to ⌘↩.
- A hidden element has no height. `VirtualList` re-measures through `ResizeObserver`,
  and `LogsView` catches up with new lines when it is shown.
- Hiding the focused element would drop focus on `<body>`; `App.tsx` moves it to the
  sidebar. `VoicePicker` closes its popover when the tab changes.
- A failure in hidden Generate sets `generateFailed`, which marks the sidebar entry and
  shows a line in the player bar's row.
- The player is not part of a view. See "The player bar" below.

**Voice picker popover**

- It uses the native Popover API and CSS anchor positioning, no library. The popover
  takes whichever side of its trigger has more room (`position-try-order: most-height`)
  and shrinks to fit, instead of preferring below.
- The test helper is `src/test/popover.ts`.

**Dialogs**

- Confirmations go through `dialog:confirm`, questions with more than one way to go on
  through `dialog:choose`. Both are native sheets from the main process.

**System accent**

- Electron 34 does not support the CSS `AccentColor` keyword. The main process sends
  the accent and a readable text colour over `on:appearance-changed` on every page load
  and change; `src/main.tsx` sets `--accent` and `--on-accent`. The blue in
  `tokens.css` is only the fallback.
- Light and dark need no code: `color-scheme: light dark` and `light-dark()`.
- macOS lightens or darkens the sidebar's vibrancy with what is behind the window, so
  `.sidebar` has a tint (`--bg-sidebar`) and its own text colours. Page screenshots do not
  show the vibrancy; check contrast on the real window, over white and over black, with
  `screencapture -R` (a region). `screencapture -l` leaves out what is behind the window.

**CSS layers**

- Only `src/styles/index.css` imports CSS. A file imported from a `.tsx` would be
  outside the layers and win over all of them.

**Persisted stores**

- zustand's default merge would trust whatever is in localStorage. Every persisted
  store has its own `merge` that checks types. Adding a field means adding it to
  `partialize` and to `merge`.
- The draft has its own store, so a long text is not rewritten on every tab change.
- `useCatalogStore` keeps the last catalogue on disk, so voices have names while the
  server is stopped. `live` says whether it comes from the running server.

**Logs**

- Hummingbird and other Swift libraries log plain text to stderr. `LogCapture` reads
  the level from the swift-log prefix; only stderr lines without one count as errors.

**Verification**

- Reported by the implementers, not visible in the repository: the running app was
  checked with throwaway Playwright scripts. To do the same, follow
  `scripts/screenshot.mjs`: build, launch `out/main/index.js` through Playwright's
  `_electron` with a temporary `--user-data-dir`, and set `FREEKOKO_SIDECAR_BIN`.
- The packaged app has not been checked on the development machine (no Metal
  Toolchain there, so no release sidecar).

## Voice layer (2026-12-29)

Pipelines: `.planning/ARCHITECTURE.md` §3.9 to §3.11. Below are decisions and limits.

**Read-along**

- Sentence times are estimates. Only the length of a chunk is known; its sentences
  share that time in proportion to their length, so the mark can be early or late
  within a chunk. It is exact again at the next chunk.
- There is no seek while a stream is generating. After that a click works, also while
  the stream's last audio still plays.
- The reader shows the text of the clip in the player, not the draft. The text field
  stays mounted behind it, so draft and undo survive.
- Recordings made before this release have no `segments`: they play, but offer no
  sentence marks and no subtitles.

**Studio**

- Each block is an ordinary history item. The blocks share History's limit of 500
  items, and Clear All removes their audio too. A block whose item is gone counts as
  not generated.
- A script keeps its own speed and default voice. A block is stale when its text,
  voice, options, or a pronunciation that occurs in its text changed.
- Editing a blend moves the default voice, favourites and recents to the new version.
  A cast entry in a script keeps the old one.

**Shortcuts and speaking from outside**

- Shortcuts go by key position. On a German keyboard the recorder shows the letter of
  the US layout.
- `shortcuts:status` says whether macOS accepted the registration, not whether another
  app reacts to the same keys.
- Speak Selection presses ⌘C in the front app, because there is no simpler way to read
  a selection in every app. It needs the Accessibility permission, empties the clipboard
  for a moment, and restores text, HTML, RTF and images only: private formats that an app
  put beside its text are lost. It refuses (`clipboard_busy`) when the clipboard holds
  files or nothing it can save. It has no default shortcut.
- The window is created hidden with `backgroundThrottling: false`, or audio from a
  window that was never shown could stall.

**Pronunciations**

- The main process adds them to everything the app synthesises. The CLI and the HTTP
  API bypass the app and do not get them; HTTP clients can send `pronunciations`.

**Import and export**

- The list of the Audiobook view is saved (`useAudiobookStore`). The running job lives in
  the main process.
- Cancelling an export stops whichever encode runs, including an audiobook's. The
  chapters stay; starting the job again repeats only the binding.
- Progress counts finished inputs, so an export of one recording jumps from 0 to done.
- `lib/audiobook.ts` copies the pattern of staged file names from
  `electron/import/staging.ts`. Change both.
- PDFKit gives no paragraph marks, so a PDF page usually becomes one long paragraph.

Not verified: the list in `.planning/PRD-voice-layer.md` §9.

## UX and security fixes (2026-12-30)

Findings: `.planning/UX-AUDIT.md`. Decisions and one record per worker:
`.planning/PLAN-ux-security.md`. Below is what a later change has to know.

**Decisions that were reversed**

- **D8 of the redesign, for Audiobook.** The last voice and speed used are still the
  defaults that Generate and Settings share. An audiobook list now has its own, copied
  from the defaults when it starts, because a half-converted book must not change its
  voice when someone uses Generate. Starting another book follows the defaults again,
  except when the voice was changed after the last book was finished.
- **The Dock icon** shows while the window is open. It was always hidden.
- **Shortcuts** default to ⌃⇧⌘ instead of ⌃⌥, which VoiceOver uses for its own commands.
  Stored shortcuts are left alone.
- **`tts:generate` had a deadline of 120 s.** It has none now: how long a block takes
  depends on the text and on what else runs.

**Lost work**

- What has been made is saved, whatever ends it. Quitting saves open streams before the
  server stops.
- Quitting, stopping and restarting the server ask first if that would end running work
  (`electron/runningWork.ts`). SIGTERM, SIGINT, logout and shutdown never ask. An export
  has its own process, so only quitting asks about it.
- Electron replaces signal handlers registered before `ready`. Ours are registered after.
- One question at a time: the same one asked again shares the answer, another one is
  answered with no, and quitting closes them all.
- Studio and Audiobook have one step of Undo, not saved. ⌘Z in a text field belongs to
  the text once something was typed.
- Re-use Text is typed over the draft, so ⌘Z brings the draft back. The insert must not
  run inside a React effect: React writes the old value back for a moment and undo then
  returns garbage.
- History keeps 500 recordings, Studio's included. It warns from 450 on, Studio says
  before a run how many it would push out, and Clear All names the blocks it takes.

**Audiobook**

- Chapter files are named after their titles. Those of an M4B go into
  `<title> chapters/` beside it, and are only there to resume from.
- Finished audio is found by hash, so renaming and reordering cost nothing. Changed
  pronunciations change the sound, so they make every affected list convert again.
- `source` in the manifest is a hash of the text file's path. It only decides whether a
  file is moved or copied.
- Imports that the saved list, the last job or Undo still need are kept (`keep` in
  `document:import`); others are removed after 7 days.
- Esc does nothing during a conversion, because it is pressed by reflex. ⌘. stops it.

**The speech server**

- The interface calls it "speech server", never "sidecar", and says "menu bar icon", not
  "tray". `errors.test.ts` refuses such words in error texts.
- The state `error` carries a code in `errorMessage`. The raw text is only in Logs.
- "Use Another Port" moves the server to the next free port and saves it. A new port set
  while the old one is taken also starts the server at once.
- `launchOnLogin` is read from macOS, not from the settings file, and written only on a
  click.
- On macOS a connection to a closed port can fail with `EINVAL`, when the system picks
  that port for the client. The probe counts it as refused.

**The player bar**

- It is a grid row of its own, across the window. A clip heard to its end keeps the bar
  only in the view it came from, and where Generate shows its text.
- ✕ is Stop while generating, one element, so that a double click on Stop does not also
  close the clip.
- Seeking happens on release: on a stream it swaps the audio source, which can happen
  only once.

**Menus, keys and focus**

- The menu bar asks the page for its state (`menu:set-state`) and sends commands back
  (`on:menu-command`). The page answers a command by pressing its shortcut.
- Space is not a menu shortcut. A menu would take it from buttons and lists.
- `src/lib/focus.ts` remembers the focus per view. A click in the sidebar keeps it there.
- History and Audiobook are one Tab stop per list. The controls of the current row stay
  in the Tab order, because people who don't know the pattern would not find them.

**Text size and contrast**

- ⌘+, ⌘− and ⌘0 change the text of the editor, the reader and Studio's blocks
  (`--text-editor`, 11 to 30 px). Everything else keeps its size.
- `onAccent` is black or white, whichever stands out more on the darkened fill.
- The rules for Increase Contrast are at the end of `tokens.css`.

**Not verified on the development Mac**

- The release build with `xcodebuild` and the packaged app, as before. As of
  2026-12-30 CI had not built this branch: GitHub had no macOS runner for the first run.
- **VoiceOver was not used at all.** Names, roles and states were read from the
  accessibility tree only.
- Real key presses against the menu shortcuts and the global shortcuts, and whether the
  new defaults clash with other apps.
- The Dock icon and the menu bar icon's menu by eye, ⌘Tab, closing from full screen, a
  real start at login, switching the login item.
- The real open and save panels, Finder, and a drag from Finder; stand-ins were used.
- How browsers react to the server's refusals.
- A German conversion across a server crash, and a server that really lost its listener:
  tests with stand-ins only.
- Increase Contrast was emulated, and accents were sent to the page. The system settings
  were not switched.

## Known open

A maintainer's list. Remove an entry when it is done.

**Speech**

- The English voices misread some numbers: "2024" as "twenty four", "21st" as "first",
  "-5" without "minus", "2.5kg" as nonsense, "$3.50" without "dollars". The full list is
  in `freekoko-sidecar/NOTES.md` §13.
- An emoji in a chunk switches off phoneme links such as `[word](/phonemes/)`.

**Before the next release**

- A newer Xcode links `libswiftCompatibilitySpan.dylib` into the server, strongly and
  through `@rpath`, and the packaging hook does not copy it. Check the packaged binary
  with `otool -L` (`ARCHITECTURE.md` R16).

**Work and data**

- The audio file of a chapter that was removed from the list stays in the folder. Removing
  it needs a question, and a way to tell it from another book's file.
- Importing the same document again gives its chapters new paths. Renaming them after that
  copies the finished files and leaves the old names behind.
- Making a clip in Generate, or a single block in Studio, deletes the oldest recording at
  500 without a line of its own. Only History says so.
- `tts:generate` answers `tts_failed` both for a lost server and for a recording that
  can't be saved, such as on a full disk. Studio treats both as a lost server.
- While a Studio run waits for the server, edits to the block it waits for are not picked
  up. The block then counts as changed.
- A quit in the moment between two blocks of a Studio run is not asked about.
- A server stop while an M4B is being bound asks, although it would do no harm.
- A reserved port written into `config.json` by hand is not repaired; the server then
  never gets ready.
- A cover's metadata (EXIF) goes into the M4B as it is.

**Interface**

- Only the reading text can grow. A zoom for the whole window was deferred, so WCAG 1.4.4
  is only partly met.
- Without Increase Contrast the border of a text field has a contrast below 3:1. WCAG
  1.4.11 can be read as asking for 3. The owner has to decide.
- With a yellow or green accent in light mode, the focus ring in the sidebar is faint.
- Studio's blocks still have all their icon buttons in the Tab order.
- Play All always starts with the first block.
- Deferred on purpose: notifications for finished jobs, right-click menus on rows, a
  playback speed, dragging chapters, descriptions for the other German voices.

**Server**

- Abandoned work is bounded, not cancelled (`freekoko-sidecar/NOTES.md` §14).
