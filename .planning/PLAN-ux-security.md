# Plan: UX audit fixes and server hardening

Status: in implementation (2026-12-30). Branch `redesign-multimodel`, PR #2.

This is the shared brief for every worker on this change. Read sections 0 to 2 in full, then your lane in section 3. The findings themselves are not repeated here:

- **UX:** `.planning/UX-AUDIT.md` (101 findings in packages P1 to P10; section 3 has the seven that lose work, section 5 the vocabulary). Lane reports with steps and screenshots: `/tmp/fk-ux-audit/{A-shell,B-listen,C-make,D-settings,E-a11y}.md`.
- **Security:** `~/security-audit-skill/freekoko/run-1/REPORT.md` (overview, hardening notes) and `NEEDS-VALIDATION.md` (13 leads, each with trace, evidence and a test plan). The leads are source-traced but were never run. **You may run code**: the audit's no-execution rule bound the audit, not this work. Confirm a lead with a test before fixing it; if a lead turns out not to reproduce, say so, keep the cheap guard if there is one, and move on.

## 0. Rules for every worker

1. **Shared checkout.** Other workers edit the same tree at the same time. Touch the files your lane owns. In a file you do not own, make only the small edit your change needs, re-read it right before editing, and never reformat or reorder it. Never revert or "clean up" someone else's change. `shared/types.ts`, `electron/preload.ts`, `src/lib/ipc.ts`, `src/lib/errors.ts` and this file are append-only for everyone.
2. **Breakage that is not yours.** If typecheck, lint or a build fails in a file you do not own, another worker is probably mid-edit: wait a minute and retry (up to five times), then report it; do not fix their file.
3. **No commit, no push, no branch.** Do not touch `README.md`, `INSTALL.md`, `CLAUDE.md`, either `NOTES.md` or `.planning/ARCHITECTURE.md`; a docs worker does that at the end from section 5.
4. **Tests.** Each behaviour you change gets a test that fails without your change. Run your own test files as you go. Before you report, in `freekoko-app`: `npm run typecheck`, `npm run lint`, `npx vitest run`. For Swift: `swift build --build-system native` and `swift test --build-system native` in `freekoko-sidecar/` (plain `swift build` fails on this Mac); the three packages use plain `swift test` in their own directory. Report exact counts. A red test in someone else's area is reported, not fixed.
5. **Invariants.** The root `CLAUDE.md` lists them; they bind you. If a finding's proposed fix would break one, keep the invariant and solve the finding another way, and say so.
6. **The real app.** The owner uses this Mac and may run their own copy on port 5002. Never use port 5002 and never touch a process you did not start. To look at your change in the real app, launch your own copy with Playwright `_electron` (`freekoko-app/scripts/screenshot.mjs` shows how): run `npm run build` first, use a fresh temporary `--user-data-dir`, `--mute-audio`, and **the port assigned to your lane**. Set the port by writing the app's settings file into the profile before launch, then check with `lsof` that your server listens on your port and not on 5002 (the file is `<profile>/config.json`; write `{"port": <your port>, "launchOnLogin": false, "shortcuts": {"speakClipboard": "", "speakSelection": "", "togglePlayback": "", "stop": ""}}` so your copy also registers no global shortcut. Two workers guessed another name and ran on 5002 for a moment). Show the window with `showInactive()`, keep it in a corner, close everything when done. Shared `out/` builds: another worker may rebuild while you look; that is fine.
7. **Scope.** Implement every finding assigned to your lane unless section 2 defers it. Take the audit's fix as the default; you own the design inside your files and may choose a better fix that solves the same problem with less. If one finding turns out far larger than its estimate, do the rest first, then report it as open with what you learned. Do not add features nobody asked for.
8. **Words in the UI.** Use the vocabulary in `UX-AUDIT.md` section 5 and plain sentences: what happened, why, what to do next. Buttons in title case, "…" only when the button opens something that asks for more. Every new error code gets a text in `src/lib/errors.ts`.
9. **Local only.** No new dependency, no outbound network call, nothing that needs a signing certificate. Never log or quote text from `freekoko://` links.
10. **When done**, append a section to this file under section 5 (`### <lane>`): what you changed in two or three lines per finding ID, decisions that differ from the audit, new IPC channels, settings keys and error codes, anything left open. Then report (short): findings done / changed / left open with IDs, test counts, what you could not verify.

## 1. Decisions (owner)

1. **Speech from outside during a long generation** interrupts it, as today, and now says so: a notice with **Generate Again**. (A-03)
2. **Audiobook gets its own voice and speed**, copied from the app defaults when a list starts and stored with the list. This reverses decision D8 of the redesign. They are part of the resume hash already; what changes is where the values come from. (A-08, C-19)
3. **The Dock icon shows while the window is visible** and hides with it. `LSUIElement: true` stays. (E-06)
4. **History keeps its limit of 500, Studio recordings included, and now warns** before anything is pushed out and in the questions for Clear All and Delete. No exemption for Studio yet. (L6)
5. **Partial audio is always saved** when a stream ends early, whatever ended it (Stop, server stop, crash, quit, speech from outside). (L1)
6. **The server refuses what it has no reason to accept.** It is a local service for local programs: requests must name a loopback `Host`; an `Origin`, if present, must be a loopback origin; POST bodies must be `application/json`; `--host` accepts loopback addresses only. No CORS headers, as before. This is the main defence against web pages; each lead still gets its own fix.
7. **Bounds are on what is spoken, not on what is typed.** The 8,000 limit counts UTF-16 units (what the app and JavaScript callers already count), pronunciations cannot raise it, and a rendered reply has a maximum length in samples.
8. **Hostile text is stopped at our boundary and at the sink.** `KokoroTTSEngine.speakable` is the guard; the traps inside the vendored Misaki and Kokoro sources are also fixed there with checked conversions, recorded as upstream patches.
9. **The app watches its server.** While the server is "running", the supervisor checks that the port still accepts connections and restarts it when it does not; log lines can change the supervisor's state only while it is starting.

New error codes (server): `forbidden_origin` (403), `unsupported_media_type` (415), `server_busy` (429, with `Retry-After`), `audio_too_long` (400). The lane that owns `src/lib/errors.ts` (P9) adds their texts.

## 2. Deferred (not in this change)

macOS notifications for finished jobs; right-click menus on rows; a playback-speed control; a `source` field on recordings; dragging chapters; C-27 (short EPUB title pages, needs real books); whole-window zoom (E-07 covers the reading text only); descriptions for the German voices (B-12 shows what exists); reviewing the Electron app for security beyond the items in SEC-APP below.

## 3. Lanes

Each lane lists its findings by ID; look them up in `UX-AUDIT.md` (package tables and section 3) or, for security, by fingerprint in `NEEDS-VALIDATION.md`.

### Wave 1 (parallel)

**P1a — partial audio, stop and quit guards** · port 5021
Owns: `electron/ipc/handlers.ts` (stream part), `electron/main.ts` (`before-quit` only), a new shared "is work running?" query used by stop, restart and quit.
Findings: L1 (A-02, B-02, D-01) steps 1, 2 and 4; the quit question of L5 (ask before quitting while a book, Studio run, export or generation is running; reset `isQuitting` on cancel; no question on a signal or logout). The button labels and server notices belong to P1b; expose one function the sidebar, Settings and the menu bar menu can all call before stopping or restarting.

**P2 — Generate and reading along** · port 5022
Owns: `src/views/GenerateView.*`, `src/components/Reader.*`, `src/lib/format.ts`.
Findings: all of package P2 except the sidecar halves of B-15 and B-19 (SEC-1 and SEC-2 do those; do the app halves).

**P5a — Audiobook job safety** · port 5023
Owns: `electron/ipc/audiobook.ts`, `electron/import/*`, the file-name and resume logic in `src/lib/audiobook.ts`, a new saved store for the book list; the parts of `AudiobookView.tsx` these need.
Findings: L3 (C-01), L4 (C-02, C-08), L5 store half (C-03), C-07, C-09, C-17, C-22. Design the file naming for L3, C-07 and C-09 together. The staging clean-up must spare a saved list.

**P6 — Studio** · port 5024
Owns: `src/views/StudioView.*`, `src/lib/studio.ts`, `src/store/useStudioStore.ts`.
Findings: all of package P6; also E-17 for Generate All and the Studio half of A-14 (⌘S opens Export…).

**P7 — Voices and blends** · port 5025
Owns: `src/components/VoicePicker.*`, `BlendDialog.*`, `src/lib/voiceCatalog.ts`, `src/store/usePreviewStore.ts`.
Findings: all of package P7, including the preview block during a Studio run.

**P9 — Settings, Logs and messages** · port 5026
Owns: `src/views/SettingsView.*`, `src/views/settings/*`, `src/views/LogsView.*`, `src/components/About.tsx`, `ShortcutRecorder.*`, `src/lib/errors.ts`, `src/lib/accelerator.ts`; default shortcuts in `electron/store/SettingsStore.ts`.
Findings: all of package P9; the texts for the four new server error codes; lane D's table "Messages worth rewording". Settings gets panes (D-09): name the server pane so that `setTab('settings', 'server')` can open it (P1b uses it in wave 2).

**SEC-1 — the server's front door and request bounds** (Swift)
Owns: `freekoko-sidecar/Sources/FreekokoSidecar/` except `Engine/`; its tests.
Leads: `freekoko-sidecar:http-listener:host-authority-not-validated`, `…:no-idle-deadline-or-connection-cap`, `tts-handler:buffered-text-limit-counts-graphemes-not-speech`, `freekoko-sidecar:whole-audio-synthesis:abandoned-requests-keep-unbounded-engine-queue`, `freekoko-sidecar:text-planning:blocking-work-on-shared-cooperative-pool`; the server half of `request-path-log-marker:…` (bound what is logged of a path); decisions 6 and 7; the sidecar halves of B-15 (`[pause 5]` means seconds) and B-19 (text with nothing to say is `text_unpronounceable`, in `TTSHandler`).
Notes: a deadline must never cut off a legitimate long `/tts` or stream; read the pinned Hummingbird source before choosing one. `/tts` deliberately does not watch for a disconnect today (`NOTES.md` says why): keep what that protects while bounding the pending work. The app sends at most a few requests at once; choose limits it will never meet in normal use. The accept-loop lead is handled in the app (P1b).

**SEC-C — the three packages** (Swift)
Owns: `freekoko-sidecar/Packages/*`.
Lead: `audioexport:pcmfile-write:unchecked-uint32-byte-count-trap` (write in blocks or use a checked conversion). Then the hardening notes in `REPORT.md` section 6 that concern AudioExport, DocExtract and Dizione: do the ones that cost under an hour each and cannot change output for valid input (Dizione's golden fixtures must stay at zero differences); list the rest as open.

### Wave 2 (parallel, after wave 1)

**P1b — the server as the user sees it, and the app's watch over it** · port 5031
Owns: `electron/sidecar/*`, `electron/tray/TrayMenu.ts`, `src/components/ServerBlock.tsx`, `ServerNotice.tsx`, `src/lib/serverStatus.ts`, login item in `electron/main.ts`.
Findings: the rest of package P1 (L1 step 3, D-02/A-15, D-03, D-04, A-12/E-22, D-11/B-25, D-06, D-16, A-22), calling P1a's guard before every stop and restart.
SEC-APP: decision 9. The supervisor reacts to a port-conflict line only while starting and only for the bind failure itself (`request-path-log-marker:…`); while running it probes the port and treats repeated refused connections as a crash (`…:accepted-socket-error-ends-accept-loop`), never a slow answer. Show `server_busy` sensibly if a request meets it.

**P3a — the player bar** · port 5032
Owns: `src/components/PlayerBar.*`, `AudioPlayer.*`, `src/styles/shell.css`, `src/store/usePlayerStore.ts`, the shell layout in `src/App.tsx`.
Findings: A-01 (UX-AUDIT section 2, option 1, with its three added details), A-06, B-06, B-07/A-18/E-24, A-19, A-21, B-24, A-24, B-27, the rest of A-14/E-11.

**P4 — History and saving files** · port 5033
Owns: `src/views/HistoryView.*`, `src/components/HistoryItem.tsx`, `electron/history/HistoryStore.ts`, `electron/ipc/exportHandlers.ts`, the save part of `electron/ipc/handlers.ts`, `outputDir` in `SettingsStore.ts`.
Findings: all of package P4, with decision 4; the "Saved … Show in Finder" strip in History and Studio (Audiobook's is P5b's).

**P5b — Audiobook view** · port 5034
Owns: `src/views/AudiobookView.*`, the rest of `src/lib/audiobook.ts`.
Findings: A-08/C-19 (decision 2), C-18, A-13, C-16, C-20, C-21, the Audiobook strip of C-05/E-16.

**P8 — Mac menus, Dock and right-click** · port 5035
Owns: window and menu code in `electron/main.ts`.
Findings: all of package P8, with decision 3.

**SEC-2 — hostile text in front of Kokoro** (Swift)
Owns: `freekoko-sidecar/Sources/FreekokoSidecar/Engine/`, `upstream-kokoro/` patches, `KokoroHostileTextTests`.
Leads: `kokoro-speakable-run-cap-bypassed-by-markdown-link`, `kokoro/speakable-word-limit-exceeds-fallback-g2p-position-table`, `misaki-num2word-int-min-abs-overflow-trap`, `misaki-getnumber-non-finite-double-to-decimal-trap`, `kokoro-predicted-frames-unbounded-before-metal-allocation`; decision 8; the engine half of B-19; the hardening note about keeping one English front end per variant, if cheap. Engine tests need `FREEKOKO_TEST_RUN_ENGINE=1` and the metallib beside the test bundle (see `TTSStreamHandlerTests`).

### Wave 3 (parallel, after wave 2)

**P3b — jobs, focus and notices across the shell** · port 5041
Owns: `src/App.tsx`, the sidebar, `src/lib/speak.ts`, `src/hooks/useSpeakRequests.ts`.
Findings: A-05/C-10 (without notifications), A-03 (decision 1), A-09/E-18, C-11/A-10, A-11/C-23.

**P10 — keyboard, focus and contrast** · port 5042
Owns: `src/styles/tokens.css`, `base.css`, `controls.css`, `electron/appearance.ts`; small edits in views.
Findings: all of package P10. E-09 for History and Audiobook.

### Then

Reviews (read-only, fresh agents): the main process and data safety; the renderer and its words; the server changes against the 13 leads; a run of the real app through the seven work-losing cases. Fix workers for what they find. A docs worker updates `README.md`, `INSTALL.md`, `CLAUDE.md`, both `NOTES.md` and `ARCHITECTURE.md` from section 5. The owner verifies, commits, pushes and reads CI.

## 4. Known state of CI

The first run on PR #2 did not test anything: GitHub could not provide a macOS runner ("The job was not acquired by Runner of type hosted"). So this branch has never had a CI build. Expect the first real run to show problems the development Mac cannot (it has no Metal Toolchain and builds with `--build-system native`).

## 5. Implementation record

(Workers append here.)

### SEC-C

Files: `freekoko-sidecar/Packages/AudioExport`, `Packages/DocExtract` (sources, tests, package READMEs). Dizione is unchanged. No new IPC channels, settings keys or error codes; the public Swift API is unchanged.

- **`audioexport:pcmfile-write:unchecked-uint32-byte-count-trap`** — fixed. `PCMFile.write` writes blocks of 32,768 frames. The trap was observed before the fix with 4 GiB of reserved, untouched address space and a file open for reading; the same test now gets `encode_failed`. FLAC and AAC bytes are identical before and after (5 lengths, 100 to 1,000,003 samples).
- **AudioExport hardening** — input sample rate must be 1 Hz to 1 MHz, else `input_unreadable` (a NaN rate in a CAF did trap); NUL in a manifest path is `invalid_manifest`; a cover that must be converted may have at most 500 million pixels (a 124-byte TIFF can claim 60,000 × 60,000; JPEG and PNG are embedded undecoded, as before); the temporary file for HTTP AAC/FLAC lies in a 0700 directory, still named `freekoko-<UUID>`; `nearestBitrate` checks its two status codes (no test: cannot be provoked).
- **`docextract:markup-parse:html-fallback-unpinned-encoding-declaration`** — the audit rejected this partly because the last step was unproven. It holds: a second XML declaration at the very start made the HTML fallback decode UTF-7 and expand an entity from a hidden DTD. Now `parse_failed`, tested in both modes.
- **DocExtract archives** — ZIP64 sizes and offsets of 2^60 and more are refused before ZIPFoundation sees them (it did trap; no upstream fix needed); names and extra fields count against 200 MB, shared local headers included; a wrong CRC-32, an entry that is not a regular file and a missing section are `parse_failed`, not a shorter book. A missing cover or contents page is still tolerated. Checked against EPUBs from ditto, zip and Python (streamed, ZIP64, unsigned data descriptors): 11 of 11 extracted in full.
- **DocExtract, rest** — memory is the peak footprint (`proc_pid_rusage`), not the resident size; post-processing and JSON encoding run inside the time and memory limits; titles have at most 5,000 scalars besides 300 characters; `XMLDocument` and `PDFDocument` are kept alive for the whole walk. The last item and the move inside the limits have no test of their own.

Behaviour to know: an EPUB whose spine names a file the archive lacks used to import without that section and now fails.

Open:
- Dizione's lexicon stays memory-mapped: the reported fault did not reproduce (macOS 27.3, file truncated while mapped), and reading it costs 30 MB of memory for good.
- Removing stale `freekoko-<UUID>` items at start, and limiting simultaneous AAC/FLAC encodes: both belong in `freekoko-sidecar/Sources/`.
- Stripping EXIF from covers: changes the output for valid input; owner's decision.
- 50 MB file limit in DocExtract: would refuse larger valid files that the subcommand reads today; the app already has the limit.
- An `itemref` in the spine without a manifest entry, or with a remote one, is still skipped silently: how common this is in real books is unknown.

### P6

- **L7 (C-15)**: "Start with an Empty Block" is hidden while the paste box holds text. The box's text now lives in the view, so Undo cannot lose it either. A script with names but no lines says so instead of doing nothing.
- **E-02 (Studio half)**: ⌃⌘↑ and ⌃⌘↓ move a block from anywhere in it; ⌥↑ and ⌥↓ work only outside text fields (from the row's buttons). **Open for the Audiobook lanes:** chapter titles in `AudiobookView.tsx` still have the old behaviour.
- **C-12**: names that differ only in case are one speaker, in detection, cast, voice lookup and rename; the most common spelling wins. A name that occurs once and has a lower-case word after the first ("He said") starts unticked and stays in the text. "Merge into…" per speaker in the cast.
- **C-13**: the name in the cast is a field. Return or leaving it renames all of the speaker's blocks and keeps voice and recordings; Esc reverts. A name already in use merges the two, with the voice of the existing speaker; undoable.
- **C-14**: a text over 8,000 characters, however it arrives, goes on in new blocks with the same speaker and settings, says so, and can be undone until one of the blocks is edited. Without room (500 blocks) nothing changes and the block says why. There is no `maxLength` any more; spaces at the ends don't count, as they are not sent.
- **C-24, E-17**: a line beside Generate All says what is missing ("1 block changed, 2 not generated. Generate to export.") or why the button is off; it also describes the disabled Export… and Play All. Create Script has one too. A changed block's Play button says "Play the previous version".
- **C-25**: one Undo (button in a strip, or ⌘Z) for removing a block, New Script, merging and splitting. It keeps edits made since. ⌘Z in a text field belongs to the text once something was typed. Lost on quit; a new script ends the Undo of the old one. Both questions stay and now say this.
- **A-20**: the usual composer at the bottom with Default voice, Speed and Generate All; the cast has only the speakers.
- **C-28**: the pause is in seconds, with "Not heard in Play All." Stored as `gapMs`, as before.
- **A-14 (Studio half)**: ⌘S opens Export…. Studio handles the key before the player, also when there is nothing to export or a sheet is open, so P3a needs no exception for Studio.
- **Differs from the audit**: moving a block has no Undo (moving back does it). The paste itself is not intercepted; without the field's limit every way in is covered.
- **For later lanes**: `useStudioStore` has `undoable`, `undo()` and `renameSpeaker()`; `updateBlock` returns the ids of the blocks the text went to. `sameSpeaker` in `lib/studio.ts` compares names. The Undo strip uses `.studio-strip`. C-05, C-10, C-11 and C-23 are untouched.
- No new IPC channels, settings keys or error codes.

### P9

- **D-09**: Settings has five panes in a `Segmented`: General, Pronunciation, Shortcuts, Advanced, About. Only the open pane is mounted. **To open the port: `setTab('settings', 'server')`** (from main: `navigate({ tab: 'settings', section: 'server' })`); it opens Advanced and focuses and selects the Port field. Other sections: `voice`, `saving`, `startup`, `pronunciation`, `shortcuts`, `integrations`, `about`. `system`, `generation` and `storage` are gone.
- **D-05, A-23**: texts name Start Server in the sidebar, the menu bar icon and "Settings > Advanced". Advanced has Restart Server / Start Server beside the server's state. It uses the `supervisor:restart` channel, so P1b's guard belongs in that handler.
- **E-03**: new installs get ⌃⇧⌘S, ⌃⇧⌘P and ⌃⇧⌘. (`shared/shortcuts.ts`). Stored shortcuts stay; a stored one that is unusable gets the new default. Every shortcut with ⌃⌥ shows a note about VoiceOver, also with ⇧ or ⌘, which VoiceOver uses too.
- **D-10**: Copy All (what the filter shows), Show in Finder, one line of guidance, filter All / Warnings and Errors / Errors. `setTab('logs', 'problems')` opens the filtered list; View Logs in `ServerNotice` does so. Until P1b logs unexpected exits (D-04), that list can be empty after a crash.
- **D-12, D-20**: speed is the `SpeedSlider`, saved 400 ms after the last change, as in Generate. The port saves on Return and on leaving; an unusable one goes back on leaving with "Kept 5002. …". The restart notice appears only once the new port is saved.
- **D-13**: `VoicePicker` in Settings, with the caption from the audit.
- **D-14, D-15**: the permission is in the Speak Selection row, and an alert once a shortcut is recorded without it. ✕ clears a shortcut; Restore Defaults also clears Speak Selection, which has none.
- **D-17**: `src/store/usePronunciationDraftStore.ts` (localStorage `freekoko.pronunciation-draft`) keeps the rows, mistakes included, until Save or Discard.
- **D-18, D-19, D-21, D-22**: as in the audit. The log detail has local time, copied text UTC.
- **E-26**: "Load More", "Clear All", "Move Up", "Separate Files", "One Audiobook (M4B)".
- **Messages**: `errors.ts` reworded against section 5 of the audit, texts for the four new server codes. `errors.test.ts` refuses words such as "tray", "sidecar" and "directory" there. Assertions on the old texts were updated in other lanes' tests.
- New IPC channel: `logs:reveal` (invoke). No new settings keys or error codes of its own.
- For the docs: README (table "Speak from any app") and INSTALL still name ⌃⌥S, ⌃⌥P and ⌃⌥.; README's port steps now lead to Settings > Advanced > Port.
- Open: `server_stopped` (P1a) says what happened but names no next step. Sentences in `lib/serverStatus.ts` and `lib/audiobook.ts` belong to P1b and P5b.
- Not observed: the Accessibility prompt, global shortcuts firing, Finder opening, VoiceOver. Whether the new defaults clash with other apps was not checked beyond macOS's reserved list in the app.

### P5a

**What changed**
- **L3 (C-01):** Before it converts, the job compares the output folder with its manifest. If files exist that hold something else, nothing is done and `audiobook:start` returns their names in `replaces`; the view asks "Replace 2 files in “x”?" (Choose Another Folder… / Replace / Cancel) and starts again with `replace: [names]`. Only names the user was shown count; anything else asks again.
- **C-07:** Files are named from the chapter title (`001_The Arrival.wav`), sanitised like the M4B's name. After a rename, Convert renames the finished file.
- **C-09:** Finished audio is found by hash under any name in the manifest and gets its new name, chapters that trade places included, without being spoken again. For an M4B the WAVs live in `<title> chapters/`, and a line under the book fields says why. A changed M4B still gets a number. Rows keep their status when they move, and a strip says "Convert again to apply your changes. Finished audio is kept."
- **L4 (C-02, C-08):** Import Book… replaces the list silently only if everything was converted (M4B included) and nothing was edited since. An empty list is just filled. In every other case it asks: Add to This List / Start a New Book / Cancel. The question comes after the book has been read, so a dismissed picker asks nothing.
- **L5, store half (C-03):** New store `src/store/useAudiobookStore.ts` (`freekoko.audiobook`): list, folder, titles, output kind, book details, `edited`, `lastRun`. It validates field by field in `merge`. After a relaunch a strip says that Convert continues an unfinished list.
- **Staging clean-up:** `document:import` takes `keep` (chapter files in use); imports they belong to are spared, and without `keep` nothing is removed.
- **C-17:** "3 of 4 converted. The M4B was not created because 1 chapter failed.", with Remove Failed beside Retry Failed.
- **C-22:** Own codes and texts for protected, damaged, missing, too large (limits stated), too long and too complex files; text files no longer get the advice about scanned pages. Errors name the file, also when it was picked in the dialog.

**For the docs worker**
- The manifest stays at `<outDir>/.freekoko-audiobook.json`, also for the WAVs in `<title> chapters/`. Its values are now `{ hash, source }`, where `source` is a hash of the text file's path; the older plain strings are still read. `source` never decides whether audio is the same. It only decides between moving a file (same chapter) and copying it (may be another book's). Names that point out of the folder are ignored.
- Files change names by way of temporary ones, and the manifest lists each file at every step, so a crash in between loses nothing.
- New invoke channel `dialog:choose` (index of the button, or `null` for Cancel), registered in `importHandlers.ts`. Additive fields: `AudiobookJob.replace`, `AudiobookResult.replaces`, `IpcError.fileName`.
- New error codes: `folder_unavailable`, `import_protected`, `import_damaged`, `import_no_text`, `import_file_too_large`, `import_too_long`, `import_too_complex`, `import_not_found`. `import_too_large` is no longer sent. No settings keys.

**Differs from the audit:** the question also comes when the same book is converted again with another voice or changed text, because finished audio is replaced then too.

**Left open**
- The WAV of a chapter removed from the list stays in the folder; the app never deletes finished audio unasked.
- Importing the same document again gives its chapters new paths, so renaming them after that copies the finished files and leaves the old names behind.
- For P5b: switching between separate files and M4B after a finished job shows no "Convert again" strip. The new store is the place for the audiobook's own voice and speed; add them to `readSaved` and decide whether `NEW_BOOK` resets them.

### P7

- **B-11, E-10**: Delete asks, and says which voice becomes the default if the blend was it. Cancel and Esc ask when there are unsaved changes. A change of view keeps them: the picker's button then reads "Resume New Blend…" or "Resume Editing…". Drafts are held in memory for all pickers together (`blendDrafts` in `BlendDialog.tsx`), one per blend; lost on quit, like the pronunciation sheet's.
- **B-12**: descriptions show in every list. A model with recommended voices lists only those until "Show All 74 German Voices" is pressed (also under All). It opens in full when the current voice is not a recommended one; a search always covers all.
- **B-13**: a language or gender filter that hides the current voice is not applied on opening; the remembered choice itself stays. Added: if the current voice isn't listed at all (German still loading), Return does nothing instead of choosing the first voice.
- **B-14**: search matches from the start of a word. The gender filter stays active in a search, the language filter does not; "No voices match" names an active gender filter.
- **D-07**: "Loading German voices…", then after 30 s "The German voices couldn't be loaded. Restart the server, or install freekoko again." The server can't tell slow from failed, so on a very slow start the second text can show early; it goes away when the voices arrive.
- **E-28**: the picker closes when focus moves outside picker and trigger, and leaves the focus there; `aria-haspopup="dialog"`.
- **B-26**: no ids or grades in the rows (ids are still searchable; grades still decide the order), "American"/"British"/"German", headings "English voices"/"German voices". The player bar and History now say "Male 10 · German" (`resolveVoice().family` replaces `modelName`; two small edits in `PlayerBar.tsx` and `HistoryItem.tsx`).
- **Names from the server**: "Studio 04" is now **"Voice 04"** and the parameter "Strength" is **"Emotion strength"** (`KartoffelEngine.swift`, display names only; ids, `/health` and `/voices` without `?model=` are unchanged). `/voices?model=kartoffel-nano` and `/models` show the new names; a cached catalogue shows the old ones until the server has run once.
- **Previews** are blocked during a Studio run (also the respelling previews in Settings, which use the same check).
- **Open**: the language filter still says "Deutsch", the language in its own words, beside headings that say "German voices". The Default voice list in Settings builds its own labels (`SettingsView.tsx`, P9); `familyOf` in `voiceCatalog.ts` gives the plain name. Descriptions for the other German voices are deferred (section 2).
- For the docs worker: any mention of "Studio 01…23", "Strength", or ids and grades in the picker is out of date.
- No new IPC channels, settings keys or error codes.

### SEC-1

Files: `freekoko-sidecar/Sources/FreekokoSidecar/` except `Engine/` (new: `FrontDoor.swift`) and its tests (new: `FrontDoorTests.swift`). Every lead was shown by a failing test before its fix, except the idle connection, which follows from the unset options; all reproduced.

- **`http-listener:host-authority-not-validated`, decision 6** — `FrontDoorMiddleware`, for every route and unknown paths. `Host` must be `localhost`, `127.0.0.0/8` or `[::1]`, any port; missing or doubled is refused. `Origin`, if present, must be http(s) on such a host, so `null`, `file://` and browser extensions are refused. A POST needs `Content-Type: application/json` (parameters allowed). `/v1/*` answers in OpenAI's error shape. `--host` accepts loopback only and else exits with a usage error. The app's client, the CLI and the README's `curl` examples were run against the real binary with both models: unchanged.
- **`http-listener:no-idle-deadline-or-connection-cap`** — at most 64 connections; more wait in the listen backlog. A connection has 30 s to send a complete request, counted from its opening, from the end of the last answer and from the request's head; trickling bytes do not extend it, and answering does not count, however long it takes. **Not Hummingbird's `idleTimeout`**: tried, it cut a slow reader's 39 MB WAV off at 2 MB, because it takes a queued response for finished.
- **`buffered-text-limit-counts-graphemes-not-speech`, decision 7** — `/tts` and `/v1/audio/speech` count 8,000 UTF-16 units, and again after pronunciations without exception. 5,000 emoji (10,000 units) were accepted and are now `text_too_long`. A rendered reply has at most 45 minutes of audio, checked after each chunk; streams have no such limit.
- **`whole-audio-synthesis:abandoned-requests-keep-unbounded-engine-queue`** — whole-audio requests in progress may have 32,000 units of text together (four of the largest, or many small ones), encoding included; beyond that `server_busy` at once, with `Retry-After: 10`. `/tts` still finishes for a client that half-closed, and so also for one that left.
- **`text-planning:blocking-work-on-shared-cooperative-pool`** — reproduced: with 32 bodies of 3.6 MB one `/health` took 13 to 22 s (debug build, 16 cores), now 1 to 2 ms. Decoding, validation, planning, the plan's JSON and all encoding run on a queue of 4 threads; so at most 4 encodes run at once. `TextChunker` keeps a running length instead of recounting (chunks can differ only when a sentence starts with a combining mark).
- **`request-path-log-marker` (server half)** — the log has the route's path, or `NotFound`; never the client's text.
- **B-15** — `[pause 5]` means 5 s, also `[pause 0.8]`. `[pause5]` and `[pause 5 ]` stay text.
- **B-19 (`TTSHandler`)** — a text of only pauses, punctuation and white space, after pronunciations, is `text_unpronounceable`, on `/tts/plan` too; blank text stays `text_empty`. Signs that are read out (`% ‰ & @ # § * / \`) and symbols such as `€` or emoji still go to the engine.
- **Hardening notes** — `freekoko-<UUID>` leftovers in the temporary directory older than an hour are removed at start; an overflowing `speed` has a test.

| New answer | Status | When |
|---|---|---|
| `forbidden_origin` | 403 | `Host` or `Origin` is not loopback |
| `unsupported_media_type` | 415 | a POST that is not `application/json` |
| `server_busy` | 429, `Retry-After: 10` | 32,000 units already in progress |
| `audio_too_long` | 400 | more than 45 minutes on a whole-audio route |

For other lanes: `lib/audiobook.ts` compares a message with "Text produced no usable chunks."; the server no longer sends it (P5b can drop the line). SEC-2: `TTSHandler.render` is private now, use `wholeAudio`. New HTTP tests must send the content type.

Open:
- A client that sends requests and never reads the answers keeps its connection. A deadline there would also end a paused player. 64 of them block the server until they close; only a program on this Mac can do that.
- Clients that leave during the one chunk that `/tts/stream` synthesises before its header still cost that chunk, up to 64 at once.
- Not checked: browsers' own behaviour, and the Xcode build (`make sidecar`). `Server.swift` and `FrontDoor.swift` now import `HummingbirdCore`, `Logging` and `NIOHTTPTypes`, which are indirect dependencies like `NIOCore` before; CI must confirm it.

### P1a

- **L1 (A-02, B-02, D-01), steps 1 and 2:** `/tts/stream` audio that has arrived is saved as a partial recording however the stream ends. A failure travels in `on:tts-done` as the additive field `error?: { code, message }`; `on:tts-error` now only comes when nothing was saved. Generate and speech from outside say "The audio is incomplete. … The part made so far is saved in History." Renderer code that wants every failure uses `onStreamFailure` (`src/lib/ipc.ts`; `saved` tells the two apart), not `onTtsError`. Failures are now logged too, by code only, since a message may quote link text.
- **L1, step 4:** `electron/runningWork.ts`. `trackWork(kind, run)` counts audiobook, Studio block, stream and export; `workEndedBy(action)` answers "what would be lost?"; `confirmInterruption('stop' | 'restart' | 'quit')` asks if needed and resolves to whether to go ahead.
- **For P1b:** `if (!(await confirmInterruption('stop'))) return supervisor.status();` in the `SUPERVISOR_STOP` and `SUPERVISOR_RESTART` handlers (`electron/ipc/handlers.ts`) covers the sidebar and Settings without a new channel; do the same in the menu bar menu's `onStop` and `onRestart` (`electron/main.ts`). Not wired yet: stopping the server still does not ask.
- **L5, the question (A-07, C-03):** `electron/quit.ts` (`QuitFlow`), used by `before-quit`. Asks if work is running; Cancel leaves the app as it was (`isQuitting` is only set once quitting is decided). On quit, open streams are saved before the server stops. No question on SIGTERM, SIGINT, logout or shutdown; those also close a question that is already open.
- **Found on the way:** Electron replaces signal handlers registered before `ready`, so the old SIGTERM handler never ran. They are now registered after `ready`; keep it that way.
- **Differs from the audit:** stopping or restarting the server does not ask about an export, which has its own process and survives. A Studio block (`tts:generate`) that breaks is not saved: Studio regenerates it, and half a block would only fill History.
- **New:** error code `server_stopped` (text in `errors.ts`). No new IPC channel or setting.
- **Open:** a Studio run counts only while a block is being generated, so a quit in the few milliseconds between two blocks is not asked about. While an audiobook is bound into its M4B, a server stop asks although it would do no harm.
- **Checked in the real app (port 5021):** server stop, server killed, quit then Cancel then closing the window, SIGTERM with and without the question open, logout (simulated with the `shutdown` event).

### P2

- **L2 (B-01, E-01)**: Re-use Text is typed over the draft, so ⌘Z brings the draft back (the text, not the previous voice). The button is off during a generation (`HistoryItem.tsx`). The insert must not run inside a React effect: React writes the old value back for a moment and undo then returns garbage. Hence the `queueMicrotask`.
- **A-04, B-03**: strip "Reading a clip. Your draft is unchanged." with Back to Draft and Use This Text (undoable). Generate is off with a reason and there is no estimate. Edit Text is hidden then, because the strip replaces it. In `usePlayerStore.ts`, `start` and `play` close the reader when the text differs; a queue keeps it open.
- **B-04**: after a mouse click on Generate or Stop, focus moves to the reader; after a key press it stays on the button.
- **B-05**: Stop also pauses; Play or Space goes on. New `stopGenerating()` in `src/lib/speak.ts`: **P3a can use it for A-06**.
- **B-15 (app)**: the note under the editor also covers malformed pauses and shows the right form. `PAUSE` in `src/lib/format.ts` mirrors `SpeechPlan.swift`; change both together.
- **B-16**: "About 2 h of audio", pauses counted, hidden while generating.
- **B-17**: Edit Text is off during a generation, with a note under the reader. If Show Text is switched off meanwhile, a text beside Stop says why the draft is locked.
- **B-18**: "Generate Again" when voice, speed or emotion differ from the loaded clip of the same text (`ClipInfo` gained `params`). It has no ⌘↩ hint, for width; the shortcut works.
- **B-19 (app)**: no Try Again for `text_empty` and `text_unpronounceable`. The wording is P9's.
- **B-22**: following stops once the user scrolls the current sentence out of view, and resumes with "Back to Current Sentence", by scrolling back to it, or by choosing a sentence. It also stays off across a change of view.
- **E-17**: reasons are visible beside Generate. Generate All and Create Script are P6's.
- **E-20**: `.txt` and `.md` up to 5 MB can be dropped on Generate and on Studio's paste field (small edit in `StudioView.tsx`), undoable. Other files get a sentence pointing to Audiobook. New `src/lib/textFile.ts`. From 100 lines on it inserts as escaped HTML, because `insertText` took 33 s for 200 KB; trailing line breaks are dropped in that case.
- **E-21**: a 720 px column in editor, reader and notes.
- **E-27**: `aria-keyshortcuts`, `aria-current`, and a visible line under the reader in place of a tooltip, which would cover the text.
- No new IPC channels, settings keys or error codes.

**Checked in the real app (port 5022)**: undo after Re-use Text, also after a visit to the reader; Stop, then Space; Space after a click; scrolling away and back; drops of 0.2, 1 and 4.9 MB (synthetic drop events) with undo; widths 760, 960 and 1600.

**Not checked**: a drag from Finder, ⌘Z as a real key press (Electron's `undo()` was called), VoiceOver, dark mode, and the B-15 and B-19 answers of the new server (the copy used was built before them).
