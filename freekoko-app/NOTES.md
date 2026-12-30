# freekoko-app — Notes

The P2 and P4 sections are history from the first build. Where they disagree with
"Redesign (2026-12-29)" at the end, that section is right.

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
- All 25 IPC channels of that time exposed via preload (57 now, see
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

5. **`outputDir` default is `userData/history`**, not `~/Music` as
   the ARCHITECTURE.md §3.5 suggests. The user's P2 spec explicitly says
   `app.getPath('userData') + '/history'` and we followed that spec. P5
   agent may reconcile if needed.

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
- A failure in hidden Generate sets `generateFailed`, which marks the sidebar entry.
- The player is not part of a view. `PlayerBar` hides itself while no clip is loaded.

**Voice picker popover**

- It uses the native Popover API and CSS anchor positioning, no library. The popover
  takes whichever side of its trigger has more room (`position-try-order: most-height`)
  and shrinks to fit, instead of preferring below.
- The test helper is `src/test/popover.ts`.

**Dialogs**

- Confirmations go through `dialog:confirm`, a native sheet from the main process.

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

- The draft of the Audiobook view (files, titles, cover) is local state and is lost when
  the renderer reloads. The running job is not; it lives in the main process.
- Cancelling an export stops whichever encode runs, including an audiobook's. The
  chapters stay; starting the job again repeats only the binding.
- Progress counts finished inputs, so an export of one recording jumps from 0 to done.
- `lib/audiobook.ts` copies the pattern of staged file names from
  `electron/import/staging.ts`. Change both.
- PDFKit gives no paragraph marks, so a PDF page usually becomes one long paragraph.

Not verified: the list in `.planning/PRD-voice-layer.md` §9.
