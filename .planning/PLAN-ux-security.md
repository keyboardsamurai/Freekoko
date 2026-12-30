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

### P4

- **L6 (B-10, C-04)**: from 450 recordings on, History shows "History keeps the newest 500 recordings. Save the ones you want to keep."; at 500 it adds that each new one deletes the oldest. Studio says before a run how many recordings Generate All will delete, also as the button's description. Clear All names the blocks of the Studio script it takes and, during a search, that hidden recordings go too; Delete names the block. The limit itself is unchanged.
- **B-08, C-06, D-08**: `outputDir` defaults to `~/Music/freekoko`, created when a save panel opens or Settings shows the folder, not at launch. A stored value equal to the old default (`<userData>/history`) or unusable is replaced at start; any other stays. WAVs are named after their text, like the other formats, and names end at a whole word. The app does not remember the last folder used.
- **C-05, E-16**: `src/components/SavedNotice.tsx`: "Saved Hello.m4a", Show in Finder, Dismiss; stays until dismissed or the next save. In History and Studio.
- **B-09**: search over the text (every word, any order, all pages) and a heading per day. The number of matches is announced.
- **B-20, E-14**: the loaded row shows Pause or Play and calls `controls.toggle()`; it has an accent edge. Also a 2 px underline for the spoken sentence (`Reader.css`) and a filled Show Text button (one rule in `AudioPlayer.css`).
- **B-21, E-15, E-19 (History)**: row buttons are always visible, quiet until the row is in use; row and controls carry the first words of the recording.
- **B-23**: Re-use Text passes on speed and the model's parameters, and both become the current defaults, as the voice did before. The row shows the emotion unless it is Neutral.
- History passes `'history'` to the player's `play`.
- **For other lanes**: `useAnnouncement(text, delay?)` (`src/hooks/`) has the shell's live region say something; it uses the new field `announcement` in `useAppStore`. `SavedNotice` and `.notice-plain` can be used in any view. `chooseDestination` and `ensureOutputDir` are exported from `exportHandlers.ts`; `HISTORY_LIMIT` from `useHistoryStore.ts`.
- New invoke channel: `file:reveal` (`{ path }`; `invalid_path` or `open_path_failed` if there is no such file). No new settings keys or error codes.
- **For the docs worker**: README and INSTALL on where files are saved, "Starting over" (saved files are no longer in the folder it deletes, but files saved there earlier are), WAV names, and `freekoko-app/NOTES.md` deviation 5.

Open:
- Save Audio… in the player bar (P3a) still finishes without a word; `SavedNotice` needs a place in the shell for that (P3b). The player does not show the emotion either.
- Files that were saved into the old default folder stay there; nothing moves them or points to them.
- Generating a single block again in Studio, or a clip in Generate, deletes the oldest recording at 500 without a line of its own; only History says so.
- Found, not changed: `HistoryStore.init` replaces an `index.json` it cannot read (damaged, or a read error) with an empty one. The audio files stay, but the list is lost without a word.

**Checked in the real app (port 5033, 499 made-up recordings)**: migration, Play/Pause, WAV and M4A saves, search, Re-use Text with emotion, a Studio run past the limit and its export, both questions, light and dark, width 760. The save panel, message box and Finder were replaced by stand-ins. **Not checked**: the real save panel, Finder, VoiceOver, and creating `~/Music/freekoko` itself (a temporary folder was used).

### P8

- **E-05**: one `context-menu` handler in `electron/main.ts`, template in `electron/contextMenu.ts`: spelling suggestions, Learn Spelling, Cut, Copy, Paste, Select All in text fields; Copy for selected text elsewhere; otherwise no menu.
- **E-06**: `electron/dockIcon.ts`. The icon follows opening and closing, **not** the window's `show` and `hide` events: the icon must stay while the window is covered, minimised or hidden with ⌘H, which is when it is needed. Electron ignores `dock.hide()` for a second after `dock.show()`, so an early close hides it again a moment later. Every way of opening the window must go through `showMainWindow()`. `LSUIElement` is unchanged.
- **A-16**: a sheet on the first close, then the window closes. Remembered as `closeExplained` in `config.json`, beside `windowBounds` and outside `AppSettings`. Quitting while it is open closes it and leaves the window for the quit question; it then comes again next time.
- **A-17, E-08**: `electron/appMenu.ts`. New File, Playback and Help menus, and the roles Services, Paste and Match Style, Full Screen, Bring All to Front. Items are off when there is nothing for them to do; the names follow the view (Generate, Generate All, Convert; Save Audio…, Export Script…).
- **How menu commands reach the page**: `src/hooks/useAppMenu.ts` presses the command's shortcut in the page, so the handlers and checks of each view apply unchanged. A view that changes a shortcut changes `KEYS` there and the accelerator in `appMenu.ts`. The hook also reports the state that the menu needs.
- **New shortcut**: ⇧⌘O for Import Book… (small edit in `AudiobookView.tsx`), so that the menu command works like the others.
- **Differs from the audit**: Space is a tooltip on Play/Pause, not a menu shortcut, which could take Space from buttons and lists. No ⌘1 to ⌘6 tooltips in the sidebar: they would become VoiceOver descriptions there, and the View menu lists them. Help opens the project page in the browser, on a click only; the README is not in the app. New Script is not in the menu.
- **IPC**: `menu:set-state` (invoke), `on:menu-command` (push). `HandlerDeps` gained `setMenuState`. No new error codes or `AppSettings` keys.
- **For P10**: text size commands (E-07) belong in the View menu of `appMenu.ts`.
- **For P5b**: moving a chapter with ⌥↑ and ⌥↓ is still not named anywhere in Audiobook (Studio's tooltips name its keys).
- **For the docs**: README's "There is no freekoko window" and "tray-only, no Dock icon" in `CLAUDE.md` and `ARCHITECTURE.md` have changed; two more IPC channels.
- **Checked in the real app (port 5035)**, in a copy of Electron with `LSUIElement` set: Dock state on open, minimise, ⌘H, close, reopen and a close within a second; no Dock icon and no window with a simulated start at login; a suggestion applied; menu commands for files, books, generating, play, pause, text and saving; the sheet; quitting and SIGTERM while it is open.
- **Not checked**: the Dock and menu bar by eye, ⌘Tab, real key presses against the menu shortcuts, closing from full screen, a real start at login, the packaged app, VoiceOver. Which app gets the focus after closing was seen only as "not freekoko", since other workers' copies took it.

### P3a

- **A-01**: the bar is a grid row of its own across the window (`.app-shell > .player-bar`). It starts with the source, a button that opens its view: Generate, "Studio / Block 2 of 4", History, From another app (opens Generate with the text showing). A clip heard to its end hides the bar (`hidden`, still mounted, its keys off) except in the source's view and where Generate shows its text. Logs and Settings sit below History.
- **Store**: `usePlayerStore` has `origin` (`generate`, `studio`, `history`, `external`) and `finished`. `start`, `play` and `playQueue` take the origin as last argument, defaulting to generate, history and studio; `speak` and `speakWhen` pass it on. The block number is looked up in the script by recording id, so it follows edits and is missing once the block has another recording.
- **A-06**: ✕ is Stop while generating (`stopGenerating()`), one element. The second click of a double click on Stop does not close the clip.
- **B-06**: once the recording is saved the bar seeks, on release, for drags and keys, with the target time on the left. Differs from clicking a sentence: a paused clip stays paused.
- **B-07, A-18, E-24**: text and label on two lines with a fixed share. The voice name is cut before the speed is.
- **A-19**: Generate's composer keeps 56 px free while no bar shows (CSS `:has()` in `GenerateView.css`; the views layer beats the shell layer).
- **A-21**: up to 930 px wide the estimate is hidden, and the composer fits one row at 760 px. Still two rows with a reason beside Generate or with Emotion strength. Minimum height unchanged. Merging the notices is P1b's and P3b's.
- **B-24**: a missing file offers Generate Again instead of Save. A clip that belongs to a Studio block regenerates that block, which repairs the script, and opens Studio. Failures use `speakError`.
- **A-24**: "Couldn't generate audio." with Show and ✕ in the bar's row (`.player-failure`), only when no clip is showing there; warning icon in the sidebar.
- **B-27**: hours in `formatDuration`, which the player now uses too.
- **A-14, E-11**: Space and ⌘S are ignored while `dialog[open]` exists.
- **Focus**: when the bar goes with the focus in it, the focus moves to the current sidebar item. P3b may replace this with its own focus memory (`hadFocus` in `PlayerBar.tsx`).
- No new IPC channels, settings keys or error codes.
- **Checked in the real app (port 5032)**: a playing clip in all six views, light and dark, at 760×520, 960×680 and 1600×950; Stop from Settings; drag on a live stream; End key; Play All to its end from History; speech by link; server killed during a generation; missing file. **Not checked**: VoiceOver, a real recording over an hour (long times were written into the page).

### P1b

- **L1 step 3, A-12, E-22**: "Start Server", "Stop Server", "Restart Server" everywhere; the menu bar menu has "Stop Speaking". `stopServer` and `restartServer` (`electron/ipc/handlers.ts`) ask P1a's question first; the sidebar, Settings and the menu bar menu all go through them. Playback items in the menu bar menu are still always enabled (E-22's optional half).
- **D-02, A-15**: "Change Port…" opens Advanced with the port selected.
- **D-03**: "Use Another Port" in the notice, the sidebar and the menu bar menu takes the next free port, saves it and starts. If that fails, the window opens the Port field. While the port is taken, saving another one in Settings also starts the server at once (`setPort`).
- **D-04**: `LogCapture.append(level, event, msg, fields?)`. Logs now has unexpected exits (code and signal), failed starts, a taken port, giving up. **Every `log.warn` and `log.error` of the main process appears there by itself** (event `app`), through an electron-log transport (`logsViewTransport`): other lanes need do nothing. Errors from the server appear by code only, since their message may quote a text.
- **D-11, B-25**: `ServerStatus.gaveUp` (additive). While it restarts, a plain strip "quit unexpectedly. Restarting it…" with View Logs, and Stop Server in the sidebar ends the attempts; `isServerFailure` is false then. After that "keeps quitting" with Restart Server. Generate holds back a failure that can be tried again until the server runs.
- **D-06**: `errorMessage` of the state `error` is now a code (`binary_not_found`, `spawn_failed`, `health_probe_timeout`); the raw text is only in Logs. The menu bar tooltip repeats the first line of its menu. A program that can't be run is reported at once, not after 30 s.
- **D-16**: `SettingsStore.loginItem` stands in for the stored `launchOnLogin`: read from macOS, written only when that setting is set. Read again when the window gets the focus. If macOS refuses, Settings says so.
- **A-22**: "Speech server" over the state, button in its own row; the port and its copy button are gone from the sidebar (Settings > Advanced has the address).
- **`request-path-log-marker` (app half)**: only the raw line `Error: bind(…(errno: 48)` counts, and only from a server that never got ready. The test with `/addrinuse` failed before.
- **`accepted-socket-error-ends-accept-loop`, decision 9**: while running, a TCP connection every 5 s (`electron/sidecar/port.ts`), after a refusal every second; three refusals in a row end the server (SIGKILL) and the normal restart follows. Time-outs never count. The loss inside NIO itself was not provoked; a stand-in server that closes its listener and lives on was replaced after 6.5 s. Such a restart cuts off a generation still running on an open connection; its part is saved.
- **`server_busy`**: only voice previews can meet it; code and text get through (tested).
- **Found on the way**: a server that ignored SIGTERM was never killed, because `child.killed` is true once any signal was sent; now SIGKILL after 5 s. A child that exits after its successor has started no longer disturbs that one. On macOS, connecting to a closed port can fail with `EINVAL` when the system picks the same port for the client; it counts as refused.
- New IPC channel `supervisor:start-on-free-port`. New error codes `no_free_port`, `login_item_blocked`, `settings_save_failed`. No new settings key.
- For the docs: README's steps for a taken port can become "click Use Another Port"; `ARCHITECTURE.md` R9 and the channel count.
- **Checked in the real app (port 5031)**: taken port, Change Port, Use Another Port, Cancel in the question (dialog answered by a stub), a kill during a generation, 16 s of SIGSTOP without a restart, giving up, stop. Use Another Port moved the copy to 5033, P4's port, for about 80 s.
- **Not checked**: switching the login item on or off for real, the menu bar menu by hand, VoiceOver.
- Open: Generate's hint says "Start the server to generate." also while it restarts by itself.

### P5b

- **A-08, C-19 (decision 2)**: a list takes the app's voice, speed and emotion settings when it starts and keeps them in `useAudiobookStore` (`voice`, `speed`, `params`). Emotion settings are included because they are in the resume hash too. An empty list follows the defaults. `NEW_BOOK` resets the three to follow the defaults again, except when they were changed after the last book was finished: then they are meant for the next one. Nothing in Audiobook writes the app's defaults any more. If the voice settings differ from those of the last conversion, a strip says "Convert makes every chapter again." (`ranWith` in the store; only a hint, the manifest's hash still decides).
- **C-18**: the main process sends the length of every text (`AudiobookFileState.chars`) and, from the third part on, `AudiobookState.secondsLeft`, measured in the current run and without chapters that are already converted. The bar is weighted by length. Text files count exactly, not by file size. Real run, 8 chapters: "about 3 min left" with 177 s to go. Making the M4B at the end is not in the estimate.
- **A-13**: Esc does nothing in Audiobook (`useRunKeys` has `escStops`); ⌘. and Stop end the conversion.
- **C-16**: titles get two thirds of the free width. Up to 860 px of window width the character count is hidden and the rows below the list are tighter. The progress bar inside a row is gone; the strip shows the same.
- **C-20**: "Separate files (WAV)", "One audiobook (M4B)", worded as in the vocabulary. That undoes P9's title case for these two choices (E-26); the owner can decide. One line below mentions Apple Books in both cases.
- **C-21**: as in the audit. Import Book… is in the toolbar only once the list has chapters.
- **C-05, E-16**: "8 files converted. Saved “The Harbour.m4b”." with Show in Finder, which selects the M4B (P4's `file:reveal`) or opens the folder of the separate files. The end was announced before and now names the result; new is "Added 12 chapters from “…”." after an import. After a relaunch a converted list offers Show in Finder too.
- **E-02 (Audiobook half)**: ⌃⌘↑ and ⌃⌘↓ move a chapter from anywhere in its row and are named in the tooltips; ⌥↑ and ⌥↓ work only outside title fields.
- **B-21, E-19 (Audiobook half)**: row buttons are visible at rest. Their names already held the chapter's title.
- **From P5a**: switching the kind of output after a finished conversion now shows "Convert again to apply your changes."
- **From SEC-1**: a refused chapter carries the server's code (`AudiobookFileState.code`), so its text comes from `errors.ts`; the comparisons with server messages are gone.
- No new IPC channels, settings keys or error codes. Additive fields: `chars`, `code`, `secondsLeft`. For the docs: `CLAUDE.md` can say that an audiobook owns its voice and speed, as a Studio script does; decision D8 is reversed for Audiobook.
- **Open**: the audio file of a chapter removed from the list still stays in the folder. Removing it safely needs a question and a way to tell it from another book's file, so it was not cheap. A change to the pronunciations in Settings still makes finished chapters convert again, without a hint, because it changes how they sound.
- **Checked in the real app (port 5034)**: import, both kinds of output, ⌥↑ and ⌃⌘↑ in a title, Esc, ⌘., a changed speed in Generate followed by a resume that skipped the finished chapter, the M4B, sizes 760 × 520 and 960 × 680, dark mode (before the last spacing changes). **Not checked**: Finder itself and the open panels (stubs), VoiceOver, German voices in the running app (tests only), a relaunch in the running app (tests only).

### SEC-2

Files: `Engine/KokoroTTSEngine.swift`, `KokoroHostileTextTests.swift` and six vendored files (below). Every new test was run against the old code too, where each fails. The sinks are tested without the guard, by calling `KokoroEngine` directly. 3,600 random texts of hostile pieces went through the front end without a crash, 0.7 s at most each (debug build; not kept as a test).

- **`misaki-num2word-int-min-abs-overflow-trap`** — reproduced: `9223372036854775808.5` ends the process in `toCardinal`. So do `9223372036854775807.5`, the same with `$`, and by a second way a 1 with 63 zeros in a number with several points. Such numbers are now read digit by digit.
- **`misaki-getnumber-non-finite-double-to-decimal-trap`** — reproduced: `Decimal(Double.infinity)` ends the process; four links with 90 nines and `.5` reach it. Read digit by digit now.
- **`kokoro/speakable-word-limit-exceeds-fallback-g2p-position-table`** — the out-of-range read is real, a crash was not seen: two runs of the old code gave different phonemes for the same 200-character word, so it read stray memory. Longer words go to the network in pieces of 62; the guard puts a space after 62 letters (capitals start anew, so camelCase and acronyms stay whole).
- **`kokoro-speakable-run-cap-bypassed-by-markdown-link`** — reproduced: 9.6 s against 0.9 s for the same text capped (debug build), now 0.8 s. The guard counts what the front end reads, without link targets.
- **Same lead, found on the way: line breaks.** The front end joined the words around a line break into one, which passed both limits and also garbled ordinary text: "Buy milk⏎Buy bread⏎Call mother" was one unknown word. **A line break is now a space; this is the one intended change to how valid text sounds.**
- **`kokoro-predicted-frames-unbounded-before-metal-allocation`** — not reproduced at accepted speeds: at 0.5 the most seen was about 2,300 frames in one pass (4.9 GB peak on this 128 GB Mac; smaller Macs not measured). The cheap guard is in: over 3,000 frames (75 s) the piece is halved, like the token limit. Its test uses speed 0.2, which the API refuses.
- **B-19 (engine half)** — punctuation alone, and signs without a reading (`***`, `@`, `$`), throw `NothingToPronounceError` instead of speaking the model's padding: 0.1 s of silence in a longer text, else `text_unpronounceable`.
- **Hardening note** — one English front end per variant is kept, for the life of the process. Six alternating US/British requests now take as long as six with one voice (before: 2.6 times).
- **Valid text**: 29 texts (years, ordinals, currency, versions, long words, URLs, camelCase, links with phonemes, π to 35 places, `Int64.max`) were compared before and after, US and British. All phonemes are identical, except in one with an emoji before a link, which the old front end cut in the wrong place when called without the guard. The 14 of them that were also synthesised have identical lengths; the samples differ from run to run in the old code too.

For "Upstream patches" in `CLAUDE.md` (each spot is marked `freekoko patch` in the source; paths under `upstream-kokoro/LocalPackages/`):

- `MisakiSwift/Sources/MisakiSwift/English/EnglishG2P.swift` — a word has at most 100 parts (`maxWordParts`), because `phonemize` is cubic in them; a line break (`.paragraphBreak`) separates words; links are cut by `Range(_:in:)` instead of UTF-16 offsets used as character offsets, which crashed after an emoji.
- `MisakiSwift/Sources/MisakiSwift/English/Num2Word/EnglishNum2Word.swift` — `convert` reads a number that does not fit an `Int` digit by digit (new `digits`); `intValue` wraps and `abs(Int.min)` ends the process.
- `MisakiSwift/Sources/MisakiSwift/English/Lexicon/Lexicon.swift` — `getNumber` converts a `Double` to `Decimal` only below 2^63; infinity ends the process.
- `MisakiSwift/Sources/MisakiSwift/English/FallbackNetwork/EnglishFallbackNetwork.swift` — words longer than the position table (62 letters) go in pieces; MLX does not check the index.
- `kokoro-ios/Sources/KokoroSwift/TTSEngine/KokoroTTS.swift` — `Constants.maxFrameCount` (3000) and `KokoroTTSError.tooManyFrames`, checked before the alignment matrix; text without a phoneme returns no samples. `KokoroTTSEngine` halves on any `KokoroTTSError`, so a new case there must mean "too long".
- `kokoro-ios/Sources/KokoroSwift/TextProcessing/MisakiG2PProcessor.swift` — keeps one `EnglishG2P` per variant.

`NOTES.md` §13 needs an update: it says that `upstream-kokoro/` is unchanged and that Kokoro renders punctuation alone. The four MisakiSwift files were read-only on disk (left over from a SwiftPM checkout); they now have the mode git records.

Open:
- **Kokoro does not say short decimals.** Not mine, found while comparing and left alone, because ordinary numbers were to stay as they are: "3.14", "$3.50", "1.5 million", "2.5kg" and "10.5" lose the number without a word; "3.14" alone is now `text_unpronounceable`. `Lexicon.getSpecialCase` takes a word with a point and parts under three characters for an abbreviation such as "U.S.". A likely one-line fix is to require letters only (`word.filter { $0 != "." }.allSatisfy(\.isLetter)`). Users hear this; worth its own decision.
- Whole numbers from 2^63 on without a point still go to the fallback network, which makes nonsense of them. Harmless.
- `U+2488` ("⒈") as a hidden decimal point is stopped by the sink only, not by the guard.
- Not checked: the Xcode release build (`make sidecar`), and Macs with less memory.

### P10

- **E-04**: buttons, sliders, menus and segments that are off for a while use `aria-disabled` and a guard, not `disabled`, so the focus stays: Refresh, Clear All, Save Audio…, Insert Pause, Install, the buttons in the pronunciation sheet, everything in Audiobook that a conversion locks, and the shared `SliderField`, `ParamField` and `Segmented`. After Delete the next recording has the focus (else the one before, else "Go to Generate"); after Load More the first new one; after Dismiss, Try Again and Clear Search something that stays. Change… had been done by P9.
- **E-07**: View > Bigger Text (⌘+, also ⌘=), Smaller Text (⌘−), Actual Size (⌘0), on in Generate and Studio, where the text is. Seven sizes, 11 to 30 px (normal 15). Store `src/store/useTextSizeStore.ts` (localStorage `freekoko.text-size`), which sets `--text-editor`; the line height follows. The reader keeps the current sentence in view.
- **E-09**: in History and Audiobook, Tab reaches one row and then that row's controls; ↑ and ↓ move between rows, ⌫ or Delete removes the row. 50 recordings are 5 stops instead of 200. In a title or a menu the keys keep their usual meaning. `src/lib/rows.ts` (`handleRowKeys`, `data-rows`, `data-row`). **As the audit proposed, the controls of the current row stay in the Tab order**: strictly one stop would hide them from people who don't know the pattern.
- **E-12**: `--focus-ring` (= `--accent-text`) everywhere except in the sidebar, which keeps its own.
- **E-13**: placeholders use `--fg-secondary`; "Book title" and "Author" are visible labels.
- **E-23**: text fields are white (`--bg-content`), grey only while they are read-only or disabled. Pop-up menus stay grey, like buttons.
- **E-25**: `langOf` in `voiceCatalog.ts`; on the draft, the reader's text, Studio blocks and History texts. Not on empty fields, whose placeholder is English.
- **E-29**: `onAccent` is black or white, whichever stands out more on the darkened fill; hover moves away from the text colour. Under Increase Contrast (now at the end of `tokens.css`): ring and secondary text in the text colour, stronger tints and borders. The selected sidebar item shares `--bg-selected` and gets stronger there too; the sidebar is otherwise unchanged.

Contrast, light / dark. "After" was read from the running app's own colours, "before" computed from the old tokens. Ranges are over the eight macOS accents.

| Pair | Needed | Before | After |
| --- | --- | --- | --- |
| Focus ring on content | 3 | 1.26–2.27 / 1.78–3.63 | 5.73–10.48 / 5.90–12.19 |
| Focus ring on raised | 3 | 1.21–2.20 / 1.71–3.48 | 5.27–9.63 / 5.34–11.04 |
| Placeholder, Generate and Studio | 4.5 | 3.82 / 4.48 | 6.04 / 7.04 |
| Placeholder, title and speaker | 4.5 | 3.34 / 3.55 | 6.04 / 7.04 |
| Placeholder, voice search | 4.5 | 3.10 / 3.09 | 6.04 / 7.04 |
| Main button, orange | 4.5 | 3.74 / 3.74 | 4.66 / 4.66 |
| Main button, green | 4.5 | 3.93 / 3.93 | 4.89 / 4.89 |
| Main button, yellow | 4.5 | 5.91 / 5.86 | 7.38 / 7.30 |
| Main button, other accents | 4.5 | 4.98–9.45 / 5.43–7.80 | unchanged |
| Main button under the pointer, worst accent | 4.5 | 2.94 / 2.94 | 5.56 / 5.56 |
| Accent text on content, yellow | 4.5 | 3.36 / 12.22 | 6.03 / 12.19 |
| Secondary text on a selected log line | 4.5 | 4.63 / 4.25 | 4.63 / 4.65 |
| Increase Contrast: secondary text on content | 4.5 | 6.04 / 6.40 | 16.83 / 13.36 |
| Increase Contrast: focus ring on content, blue | 3 | 1.98 / 2.06 | 16.83 / 13.36 |
| Increase Contrast: selection tint | – | 1.20 / 1.35 | 1.61 / 1.91 |
| Increase Contrast: field border | 3 | 1.69 / 2.05 | 5.74 / 6.77 |

- **Interfaces**: `MenuCommand` gained `text-bigger`, `text-smaller`, `text-reset`; `AppearanceInfo.onAccent` is `#000000` instead of `#1d1d1f`. No new IPC channels, `AppSettings` keys or error codes.
- **For the docs**: the shortcuts for text size, ↑/↓ and ⌫ in lists.

Open:
- Whole-window zoom (deferred), so text outside the editor, reader and Studio blocks can't grow: WCAG 1.4.4 is only partly met.
- Without Increase Contrast, the border of a text field has 1.69 / 2.04. WCAG 1.4.11 can be read as asking for 3; that would be a much heavier line than macOS draws, so it is the owner's decision.
- The sidebar's focus ring is the plain accent, as told; with a yellow or green accent in light mode it stays faint.
- ⌫ in Audiobook removes a chapter without a question, like the row's Remove button, which has none.
- Studio's blocks still have their icon buttons in the Tab order.
- Import Book… and other buttons beyond this list were not searched for focus loss after native panels.

**Checked in the real app (port 5042)**: the contrast table with all accents in light and dark, Tab order, ↑/↓, ⌫ with its question (answered by a stub), Refresh, Load More, text sizes and a reload, names, roles and states in the accessibility tree, 960 × 680 and Audiobook at 760 × 520. Accents were sent to the page and Increase Contrast was emulated; the system settings were not switched. **Not checked: VoiceOver (it was not used at all)**, the new menu shortcuts as real key presses (the menu items were clicked by code), the effect of `lang` on speech.

### P3b

- **A-05, C-10**: the sidebar item of Studio and Audiobook has a ring while its job runs, then a dot, or a warning if something failed, until the view is opened. The text is the item's description for VoiceOver and its tooltip. The menu bar icon's menu has the same text as a line that opens the view ("Converting audiobook, 2 of 12", then how it ended). A job that ends in the open view while the window is closed or behind others stays in that menu until the window is in front again. Files: `src/hooks/useJobs.ts`, `src/components/SidebarMark.tsx`.
- **A-03 (decision 1)**: "Stopped generating your text to speak something else. The finished part is in History." with Generate Again. The second sentence is missing if no part was finished. Speech from outside that replaces other speech from outside says nothing. The notice goes with Generate Again, any generation of the user's own, or Dismiss. `speak()` in `src/lib/speak.ts` notices the interruption, also before the server has answered.
- **A-09, E-18**: `src/lib/focus.ts` remembers the focused element per view. A view shortcut, the menus and the first launch put the focus there, else on the view's text (Generate, Studio), else on its title (`Toolbar`'s heading takes focus now). A click in the sidebar keeps the focus there. `useKeepFocus` does the same for the player bar and the shell's notices when their focused button goes; it replaces `hadFocus`.
- **C-11, A-10**: Play All scrolls to the spoken block, also on coming back to Studio, unless a text field has the focus. Previous Block and Next Block in the player while a queue plays (`usePlayerStore.skip`); they are off at the ends. The block number was P3a's.
- **A-11, C-23**: the shell's notices are above the view (`src/components/ShellNotices.tsx`). A failure that was the server's fault goes when the server runs again, and is hidden where the view's own strip already names the cause. Any failure goes when new speech starts. "The audio is incomplete…" and "No text is selected" are not the server's state and stay. "Generation stopped. When the server runs again, press Generate All to continue." goes when it does. The line "Couldn't speak: …" in the menu bar icon's menu also goes when the server runs.
- **From P4**: Save Audio… in the player ends with `SavedNotice`, in every view.
- **From P1b**: "Waiting for the server…" while it starts or restarts by itself, in Generate, Studio and Audiobook (`serverHint` in `src/lib/serverStatus.ts`).
- **E-22, optional half**: Pause/Resume and Stop Speaking in the menu bar icon's menu are off without a clip. Stop Speaking is also on while the server starts, because it cancels speech that waits for it.
- **A-21**: the reason and the estimate in Generate stand above the button, level with the field labels. The composer has one row at 760 px, and the estimate no longer has to go there.
- **Differs from the audit**: the notices are above the toolbar, not under it: the toolbar belongs to the view, and a notice must not be announced again with each change of view.
- **IPC**: no new channel. `MenuState` gained `jobs` (`MenuJob[]`); main passes it to the menu bar icon's menu and rebuilds the application menu only if something else changed. No new settings keys or error codes. New in `useAppStore`: `interrupted`, `savedPath`, `endedJobs`, `speakErrorByServer`; use `showSpeakError(text, code)` rather than setting `speakError`. New in `useStudioStore`: `runFailed`.
- **For the docs**: `CLAUDE.md` could name `focusView` and `ShellNotices` as the places for focus and for notices that belong to no view.

Open:
- Studio's composer still has two rows at 760 px when a note shows beside Generate All; its notes are too long for the space above the button. So has Generate's with a voice that has Emotion strength (not looked at: the German voice was not picked in my run).
- After a crash the server is back within about two seconds, so "Generation stopped" shows only briefly to someone watching Studio. The note beside Generate All still says how many blocks are missing.
- Play All pressed again still starts from the first block (C-11 mentions it, the plan does not).

**Checked in the real app (port 5041)**: focus at launch and in all six views, interruption by a link and Generate Again, saving (panel replaced by a stand-in), a Studio run watched from History in light and dark, Next Block to the end of a queue, the server killed during a run, sizes 760 × 520 and 960 × 680. `on:navigate` was sent as the menu sends it. **Not checked**: real ⌘1 to ⌘6 presses, the menu bar icon's menu by eye (its template is tested), a real audiobook conversion watched from another view (tests only), closing the window during a job, VoiceOver.

### FIX-R

- **R1, R2**: one Undo (strip and ⌘Z) for Remove, ⌫ and Remove Failed. Remove Failed asks first, with the number. An emptied list keeps title, author, cover and voice for text files added to it; importing a book into it takes the book's own details and keeps the voice. Dismissing the strip, Clear List or a new book ends the Undo; ⌘Z in a title belongs to the title once something was typed. `undoable` in `useAudiobookStore` is not saved, and its files count as in use when a document is imported.
- **R3, R15**: History's days are keyed by their date, so rows survive new recordings and midnight. Ages refresh every 10 s while the view is open. In Studio a band runs along the progress bar and "Generating…" pulses; under Reduce Motion both stand still.
- **R4, R5**: `selectBarShown` in `usePlayerStore` decides for the bar and the menu; `canExport` in `useStudioStore` is kept by the view. ⌘. pauses the player in any view whose own work isn't running (`useAppMenu.ts`).
- **R6, R12**: a Studio run that loses the server shows "Waiting for the server…" (strip, sidebar, menu bar icon's menu; `waiting` in the store) and tries the same block again, up to three times (after 1, 5 and 15 s, once the server runs). A user's restart is survived, too. German voices that are still loading after a restart are waited for. If the server was stopped or gave up, the run ends without a block error; its message stays until dismissed or the next run or script. A block that fails all tries is marked and the run goes on; if the next block does the same, the run ends. Stop while waiting takes effect at once and then reads "Stop".
- **R7**: one `savedPath`, shown by the shell only; cleared by speech, a Studio run, a conversion, a save or export, and a new script.
- **R8, R9, R10, R11, R16** and the nits as asked. `missingSections` has a strip of its own with the names as tooltip. Clear List's question now mentions the order.
- **R13**: "Failed" in the block's header with the reason under it, above the text. A run of several blocks scrolls to the first failure when it ends, or when Studio is opened again, but not if something was typed during the run.
- **R14**: at small widths the bar says "Generating… 2 of 58". When the server runs again, Generate drops a failure that was the server's; for a partial recording "The audio is incomplete. The part made so far is saved in History." stays, with Try Again.
- **Strings**: every row applied. Searching voices for "Deutsch" still works. A stopped conversion ends with "Click Convert to continue."
- No new IPC channels, settings keys or error codes. The audiobook's waiting state comes from FIX-M's `waitingForServer`.
- **For the docs**: ⌘. pauses playback; ⌘Z in Audiobook; a Studio run survives a server crash.

Open:
- `tts:generate` answers `tts_failed` both for a lost server and when a recording can't be saved (full disk). Studio treats both as a lost server: three tries, then "This block failed several times…". A code of its own from the main process would tell them apart.
- While a run waits, edits to the block it waits for are not picked up; the block then counts as changed.

**Checked in the real app (port 5062)**: Remove, ⌫, ⌘Z, all chapters failed and Remove Failed (cancelled, confirmed, undone); server killed during a Studio run and during a conversion, both carried on; server stopped during a run and started again; Stop while waiting; one "Saved" strip and its end; ⌘. in History; the bar at 760 × 520; Generate after a crash; a block that can't be spoken; an EPUB with a missing section; the voice picker at launch. Message boxes and file panels were stand-ins. **Not checked**: VoiceOver, dark mode, a real ⌘. or ⌘Z by way of the macOS menu (keys were sent to the page), German voices after a restart and R3, R4, R9, R10 in the running app (tests only).

### FIX-S

Files: `freekoko-sidecar/` (`Package.swift`, `Server.swift`, `FrontDoor.swift`, `Handlers/TTSHandler.swift`, tests, new `NumberPhonemeTests.swift`), `Packages/DocExtract` (with its README) and three vendored files. No new error codes. All eleven items are done; each behaviour has a test that failed with the fix taken out (S3: compared with a recording of the old phonemes; S10 is a build matter).

- **S1** — the one chunk that `/tts/stream` speaks before its header goes through the same admission check as whole-audio requests (`admitted`) and can answer `server_busy`. With the reviewer's 80 abandoned streams the next `/tts` now gets its 429 at once instead of waiting 52 s.
- **S2** — a refusal by `FrontDoorMiddleware` carries `Connection: close`, and `RequestDeadlineHandler` closes after any answer with that header: at once when the request has arrived in full, else when it has or after 1 s. Closing on unread bytes would reset the connection and could cost the client the answer. `/health` behind 64 refused requests: a few ms (was 30 s). The old deadline test needed no change.
- **S3** — the three changes together. 27 US and 4 British inputs (decimals, currency, versions, IP address, negatives) and 14 that must not change (abbreviations, whole numbers, "2024", "$5") are checked phoneme by phoneme. The hostile-text tests are green.
- **S4** — a request costs at least 400 units of the 32,000, so at most 80 are pending.
- **S5** — `maxFrameCount` 1500 (37.5 s). A 400-character chunk at normal speed is not affected. Below a speed of about 0.65 a full chunk is now halved, with 0.15 s between the halves. The memory figures are the reviewer's, not measured again.
- **S6** — an impossible ZIP64 end record is refused only when the file also has a ZIP64 locator.
- **S7** — jobs over 65,536 bytes, characters or samples share 3 threads, smaller ones have 2 of their own. A tiny plan behind twelve 4 MB plans: a few ms (debug build; was 3.7 s).
- **S8** — `StalledReaderHandler` looks every 2 s at what the client has not acknowledged (NIO's buffer and the socket's). When all 64 places are taken, the client that has taken nothing for longest is closed, if that is over 60 s. One that waits for synthesis is never counted as stalled, and one that takes even a little starts anew. Real binary: `/health` behind 64 clients that never read was answered after 66 s; before, not until they left.
- **S9** — missing sections are skipped and listed in `missingSections: [String]`, left out when empty: paths from the archive's root (`OEBPS/ch3.xhtml`), or the `idref` when the manifest has no usable entry for it; that case was skipped silently before (SEC-C's open point). A missing cover or contents page is still not mentioned. `parse_failed` when no section with text is left.
- **S10** — every directly imported module is declared, for the tests too. The versions in `Package.resolved` are unchanged. `mlx-swift` is `exact: "0.30.2"`, like MisakiSwift's: change both together.
- **S11** — `%` in a host is refused.

| Limit | Value |
|---|---|
| Least cost of a pending request | 400 units of 32,000 |
| Predicted frames in one pass | 1500 (was 3000) |
| Large jobs at once; small ones beside them | 3; 2 (size limit 65,536) |
| A client that takes nothing, only when all 64 places are taken | 60 s |
| Rest of a refused request | 1 s |

For "Upstream patches" in `CLAUDE.md` (paths under `upstream-kokoro/LocalPackages/`, each spot marked `freekoko patch`; these change SEC-2's entries for the same files):

- `MisakiSwift/Sources/MisakiSwift/English/Lexicon/Lexicon.swift` — `getSpecialCase` takes a word with points for an abbreviation only if the rest is letters, else "3.14" is lost; `getNumber` makes its `Decimal` from the text, and only below 2^63: from a `Double`, infinity ends the process and 1.06 becomes 1.0600000000000001024.
- `MisakiSwift/Sources/MisakiSwift/English/Num2Word/EnglishNum2Word.swift` — `toDecimal` rounds down before `intValue`, which wraps for a number with many decimals (123.456 gave -61). The digit-by-digit reading beyond `Int` stays. These two files' three changes belong together: any one alone gives wrong numbers.
- `kokoro-ios/Sources/KokoroSwift/TTSEngine/KokoroTTS.swift` — `Constants.maxFrameCount` is 1500.

Open:
- Abandoned work is bounded, not cancelled: 80 abandoned one-chunk streams still keep the engine busy for about 50 s, and other requests get `server_busy` meanwhile. Dropping them needs the connection's state in the request context.
- Older misreadings, left alone: a unit attached to a number ("2.5kg") is nonsense, "21st" is read "first", "2024" is "twenty four", "-5" has a dash instead of "minus".
- Not checked: the Xcode release build (`make sidecar`). A plain `swift build` resolves, then stops at the nine `.metal` files of `mlx-swift` (no Metal Toolchain here), and at nothing else. In a copy without those files it builds the server and its tests to the end with the default build system.

### FIX-M

**What changed**
- **M1:** `electron/question.ts` has `ask(showWindow, options)`, now the only caller of `showMessageBox` (quit, stop, restart, `dialog:confirm`, `dialog:choose`, the first close). It shows the window first (`showMainWindow`, which now resolves with the window once it is visible, and waits at most 5 s for the page) and rejects if there is none to hang the question on. Then quitting goes ahead, while stopping and restarting the server do not.
- **M2:** as listed. Damaged files are kept as `index.damaged-<timestamp>.json` (`electron/setAside.ts`). A failed `init()` is tried again by the next call.
- **M3:** new `electron/log.ts`: all of main imports the log from there. A hook replaces every `Error` by its code (`open EACCES`, `voice_not_found`) or, without one, its class and the first stack frame, for the file, the console and the Logs view alike. **Messages of errors are never logged any more.** The audiobook lines that named the text file and the M4B say "chapter 3" or nothing. All other log calls were checked: they hold only fixed words, numbers and codes. For new code: never put a path or a text into the line itself.
- **M4:** a chapter fails with `chapter_changed` or `chapter_in_the_way`. The second is checked before speaking and again before the rename.
- **M5:** copied instead of moved if the same subfolder also has finished files of texts that are not in the job. Exception: a file whose name this job needs itself is still moved, otherwise reordering chapters in a shared folder would ask to replace the user's own files.
- **M6:** as listed.
- **M7:** the same question asked again shares the answer; another one (stop while restart is asked) is answered with no. Quitting closes any open question and asks its own. In `restart()`, a later `stop()` has the last word.
- **M8:** as listed; the 60 s timer now ends with its server. After giving up, a start by the user gets three new tries.
- **M9:** kept as `config.damaged-<timestamp>.json`.
- **M10:** `tts:generate` has no deadline. It ends when the server stops, or with `timeout` when nothing at all arrives for 5 minutes (a limit of Node's `fetch`). Previews keep their 120 s.
- **M11:** the job waits for the supervisor and starts the same chapter again, on the new port if that changed. It also waits up to 60 s for the German model, which loads after the server is up. A chapter that loses the server three times fails (`chapter_stops_server`) and the others go on. If the server is stopped or the supervisor gives up, the job ends with `sidecar_unreachable` as before, and the message names Convert. Stop ends the wait at once. Restart Server during a conversion no longer ends it either.
- **M12, M13:** as listed. Names in `missingSections` can be paths such as `OEBPS/ch3.xhtml`, so the interface should show their number.
- **Nits:** all four. A stream that ends without all its announced chunks is an error (`stream_incomplete`) in `fetchTTSStream`, so for speech, Studio and Audiobook.

**Contract (additive):** `AudiobookState.waitingForServer?: boolean`, true while the job waits (`running` stays true, the file stays `converting`, `chunkIndex`, `chunkTotal` and `secondsLeft` are absent). `ImportedBook.missingSections?: string[]`, never empty. New codes with texts: `chapter_changed`, `chapter_in_the_way`, `chapter_stops_server`. No new channels or settings. `no_window` is no longer sent; its text can stay.

**For the docs worker:** the invariants `ask()` is the only way to a message box and `electron/log.ts` is the only log belong in `CLAUDE.md`. Its sentence on resuming can add that a conversion survives a server crash.

**Port:** the assigned 5061 cannot work: it is on the fetch standard's list of blocked ports, so the app never reaches its own server there. Settings refuses it already. Ports 5074 to 5077 were used.

**Checked in the real app:** quit during a generation with the window hidden, and stop, stop and restart at once with it minimised (one sheet on a visible window, main process alive, SIGTERM ends the app in 0.5 s, partial recording saved); server killed in the middle of a chapter (both files made); server stopped during a conversion; damaged history index; damaged `config.json` (without a server, as the default port is 5002); a `freekoko://` link with a made-up voice (nothing of it in the log file or in Logs); a Studio block whose server was frozen for 125 s in the middle: finished after 132 s with its audio.

**Not checked:** a German conversion across a crash (tests only), a real lost listener (tests only), the tray menu by hand, VoiceOver.

**Open:** a reserved or invalid port written into `config.json` by hand is not repaired; the server then never gets ready.

## 6. Review findings to fix (fix round)

Four independent reviews ran on commit `49aa86f`. Everything below was reproduced by the reviewer unless marked "(read)". Each item names its fix lane: **FIX-S** (Swift), **FIX-M** (main process, `freekoko-app/electron`, `shared`), **FIX-R** (renderer, `freekoko-app/src`). Rules of section 0 apply. Each fix gets a test that fails without it. Reviewers' scripts and pictures: `/tmp/fk-secreview/` (with `trial-fixes.patch`, the server reviewer's own trial fixes: read it, do not apply it blindly), `/tmp/fk-review-main/`, `/tmp/fk-review-renderer/`, `/tmp/fk-final/`.

### FIX-S

- **S1 (major).** Abandoned `/tts/stream` requests still pile up: a text of one speech chunk is synthesised before the header, outside the pending budget (`Handlers/TTSHandler.swift:211`). 80 one-chunk streams, each reset at once, got no 429 and made the next `/tts` wait 52.7 s. Put that synthesis through the same admission check as `wholeAudio` and answer `server_busy`.
- **S2 (major).** A refused connection (403, 415) stays open until the 30 s deadline and counts toward the cap of 64 (`FrontDoor.swift:129`): 64 refused requests made `/health` take 30 s. Close the connection after refusing. `testAnUnfinishedRequestIsClosedAtTheDeadline` then needs its expectation for the refused case changed.
- **S3 (major, older defect, owner wants it fixed).** Decimals are dropped or misread: "3.14", "$3.50", "10.5" produce no phonemes; "1.5 million" keeps only "million"; "123.456" is spoken as "minus sixty-one point four zero four…"; "1,234.56" as "minus six hundred ten point…". Cause: `Decimal(Double)` and a wrapping `intValue` (`upstream-kokoro/…/Num2Word/EnglishNum2Word.swift:209`, `…/Lexicon/Lexicon.swift:574`). The one-line fix in SEC-2's record is wrong alone ("1.06" becomes "zero point zero six zero zero…"). Ship three changes together: the letters-only check; `Decimal(string: num)` instead of `Decimal(d)`; `NSDecimalRound(…, .down)` before `intValue`. With all three the reviewer read every tested decimal correctly, the hostile-text tests passed, and "U.S.", "e.g.", "p.m.", "J.R.R.", "Ph.D." were unchanged. Add tests on phonemes for a table of decimals, currency and version numbers. Record the vendored edits for `CLAUDE.md`.
- **S4 (minor).** Tiny requests are almost free in the pending budget (`TTSHandler.swift:368`): charge a minimum of about 400 units per request.
- **S5 (minor).** Lower the predicted-frame cap from 3,000 to about 1,500 (`upstream-kokoro/…/KokoroTTS.swift:397`): peak memory measured 2.7 GB at 962 frames and 4.7 GB at 2,315; a full chunk at normal speed is 962 frames and stays unaffected.
- **S6 (minor).** A valid EPUB is refused as damaged when a stored entry happens to contain the bytes `PK\x06\x06` (`Packages/DocExtract/Sources/DocExtract/EPUBExtractor.swift:292`). Refuse only if a ZIP64 locator (`PK\x06\x07`) is present too.
- **S7 (minor).** Large plans delay everyone: behind twelve 4 MB plans a tiny `/tts/plan` took 3.7 s (release), and the app gives up on a plan after 5 s and loses its sentence timings. Allow at most 3 large jobs at once so a small one always finds a worker.
- **S8 (owner decision).** A client that never reads keeps its connection; 64 of them block the server. When the cap is reached, close the connection that has gone longest without accepting a byte, if that is over 60 s. Never otherwise: a paused player must not be cut off.
- **S9 (owner decision).** An EPUB that lacks a section named in its reading order imports without it and says so: skip the section, add an optional `missingSections` list (names or count) to the `extract` output, keep `parse_failed` when nothing readable remains. Wrong checksums and exceeded limits stay errors. FIX-M passes the field on, FIX-R shows it; agree on the field name `missingSections: [String]` in the JSON.
- **S10 (CI).** Declare in `Package.swift` every module a target imports directly (`HummingbirdCore`, `Logging`, `NIOCore`, `NIOHTTPTypes`, `HTTPTypes`, `MLX`), so the default build system and Xcode cannot trip over them.
- **S11 (nit).** `Host: [::1%25evil.com]` is accepted: refuse `%` in a host (`FrontDoor.swift:20`).

### FIX-M

- **M1 (major).** With no visible window, the quit/stop/restart question is shown without a parent, which on macOS is synchronous: the main process froze, SIGTERM was ignored for 10 s, and the partial recording was lost (`electron/runningWork.ts:67-72`). Show the main window first (through `showMainWindow`, so the Dock icon follows) and always attach the question to it.
- **M2 (major).** `HistoryStore.init` replaces the index with an empty list after any read error (`electron/history/HistoryStore.ts:81-91`): truncated file, unreadable file (`chmod 000`), or an entry with a wrong type (dropped silently, made permanent by the next write). Behaviour wanted: missing file as now; any other error or non-array JSON: rename to `index.damaged-<timestamp>.json`, log, start empty; if the rename fails, throw and write nothing; if entries were filtered out, copy the file aside before the first write; one shared `init` promise (two overlapping `init()` calls on a fresh folder failed 50 of 50 times).
- **M3 (major, privacy).** Text reaches the logs by two routes. (a) Saved files are named after their text and Node's error message contains the path: `electron/ipc/exportHandlers.ts:157`, `:192`, `electron/ipc/handlers.ts:469` logged `… open '…/My bank PIN is 4711 please remember.srt'`. (b) `electron/ipc/handlers.ts:670` passes the whole error to `log.warn`, and the file transport wrote a link's voice value. Log only the error code in these places, and look for other log calls that can carry a path made from text or a value from a request or a link.
- **M4 (minor).** A finished chapter can be overwritten without the Replace question when its text, or the slot, changes during a long run (`electron/ipc/audiobook.ts:414`, `:478`, `:524`). Before the rename: if the target exists, was not in place at planning time and is not in `job.replace`, fail that chapter; also fail it if its hash differs from the planned one.
- **M5 (minor).** A second list that shares a source file takes a file out of the first list's finished set (`audiobook.ts:217-222`): copy instead of move when the manifest holds files whose sources are not in this job.
- **M6 (minor).** `HistoryStore.add` deletes the evicted WAV before writing the index (`HistoryStore.ts:122-135`): write the new list first, then assign, then delete; remove the new WAV if the write fails.
- **M7 (minor).** Questions stack (stop, stop and restart together gave three), and a confirmed Stop can end with the server running (`electron/ipc/handlers.ts:75-83`, `electron/sidecar/SidecarSupervisor.ts:297`): share one pending question; in `restart()` skip `start()` if a stop was requested meanwhile.
- **M8 (minor).** The watchdog can restart forever: 54 starts in 10 minutes without `gaveUp`, because each cycle takes over 10 s (`SidecarSupervisor.ts:459`, uncancelled timer at `:385`). Count watchdog kills separately and give up after three without 60 s of stable running; clear the timer on exit.
- **M9 (minor, older).** A damaged `config.json` leaves an invisible app: no window, no menu bar icon (`electron/store/SettingsStore.ts:300`). Catch it, rename the file aside, start with defaults.
- **M10 (major, from the end-to-end test).** Studio blocks are cut off after 120 s and their audio is thrown away: `DEFAULT_TTS_TIMEOUT_MS = 120_000` (`electron/sidecar/SidecarClient.ts:8`) applies to `TTS_GENERATE` (`electron/ipc/handlers.ts:135`). A 7,900-character block at 0.6× beside a book conversion failed at 120.2 s; normal use on this fast Mac reached 105 s. A fixed total deadline is wrong for work whose length depends on the text and on what else runs. Replace it for this call with something that cannot fail honest work (no total deadline while the server is alive and the request can be cancelled, or a deadline scaled generously from the text length); keep the short deadline for voice previews.
- **M11 (major, from the end-to-end test).** One server crash ends an audiobook conversion for good, although the server is back in about a second. A conversion that loses its server should wait for the supervisor to bring it back and carry on with the chapter it was on, a bounded number of times, and stop with a clear state when the supervisor gives up. Stop from the user still stops.
- **M12 (minor).** A chapter over 30,000 characters becomes "Huge" and "Huge (2)" without explanation (`electron/import/chapters.ts`): name the parts "Huge, part 1" and "Huge, part 2".
- **M13.** Pass `missingSections` from `extract` through `electron/import/importDocument.ts` to the renderer (additive field; see S9).
- **Nits.** A folder named like a chapter file leaves a hidden `.uuid.tmp` listed in the manifest (`audiobook.ts:259`); received chunks are never compared with `totalChunks` in `receiveSpeech` and the audiobook reader, so a stream that ends early but cleanly counts as finished; `trackWork('studio')` ends before `saveSpeech` (`handlers.ts:169`); the panel title "Choose output folder" (`handlers.ts:535`) should be "Choose Folder".

### FIX-R

- **R1 (critical).** "Remove Failed" in Audiobook empties the whole list without a question when every chapter failed, and the book's title, author, cover and voice go too (`src/views/AudiobookView.tsx:551`). Ask through `confirmDialog` with the number of chapters; never call `startOver()` from here; keep the book details when the list becomes empty.
- **R2 (major).** ⌫ on a chapter row removes it without a question, and removing the last row also clears the book's title (`AudiobookView.tsx:428`, `:442`). Give the Audiobook list one step of Undo like Studio's (button and ⌘Z) for Remove, ⌫ and Remove Failed, and drop `startOver()` from `remove`. With Undo in place a question on a single removal is not needed; Remove Failed still asks (R1).
- **R3 (major).** Each new recording rebuilds today's rows in History (the day group is keyed by its first item's id, `src/views/HistoryView.tsx:227`): focus is lost with every finished Studio block and a running export's strip and Cancel vanish. `key={day}`.
- **R4 (minor).** File > Save Audio… is enabled but does nothing once a finished clip's bar is hidden; Export Script… is enabled with unfinished blocks (`src/hooks/useAppMenu.ts:79`). Use the bar's `shown` condition, and "everything is ready" for Studio.
- **R5 (minor).** ⌘. does not pause playback when nothing is generating (second half of A-13, `src/hooks/useRunKeys.ts:33`).
- **R6 (minor).** Stopping the server during a Studio run leaves a false "isn't responding" on the block, and it stays after the server runs again (`src/store/useStudioStore.ts:268`): end the run for every `isServerError(code)`, without a block error.
- **R7 (minor).** Two or three "Saved …" strips at once, and one follows the user into every view; "Saved script.flac" stays through New Script and the next run (`src/components/ShellNotices.tsx:60`, `HistoryView.tsx:181`, Studio). One `savedPath` in `useAppStore`, shown only by the shell, cleared when a new job starts or a new script is made.
- **R8 (minor).** The voice picker tells the user to start a server that is already starting, and says "No voices loaded" on first launch (`src/components/VoicePicker.tsx:339`, `src/store/usePreviewStore.ts:78`): use `serverHint(status, 'preview voices')` and "Loading voices…" while the server starts.
- **R9 (minor, read).** Generate Again on a missing Studio clip does nothing during a Studio run (`src/components/PlayerBar.tsx:154`): disable it then.
- **R10 (minor, read).** A dropped file's text can be typed into the wrong field if the user leaves the view while it is read (`src/lib/textFile.ts:55`): if `document.activeElement !== editor`, use the `setRangeText` fallback.
- **R11 (minor).** Studio's Stop still has the plain label; the vocabulary says "Stop After This Block" (`src/views/StudioView.tsx:509`).
- **R12 (major, from the end-to-end test).** After a server crash a Studio run stops and its explanation disappears about a second later, when the server is back (`src/App.tsx:58` clears `runError`). Like the audiobook (M11), a Studio run that loses its server should carry on by itself when the server is back; if it cannot, the message stays until the user acts.
- **R13 (major, with M10).** A failed long block shows its error below the text, off screen, and the header shows no status. Show the failure in the block's header, and scroll to the first failed block when a run ends with failures.
- **R14 (minor).** At 760 px the bar cuts off the total: "Generating… part 2 of …". The bar says "Stopped · partial audio" while that clip is playing: say "Partial recording". Generate keeps "The speech server isn't responding. Try again." while the sidebar shows Running: clear it when the server runs again.
- **R15 (minor).** Studio shows no progress inside a long block (an empty bar for two minutes): show activity for the block being generated. Ages in History freeze while the view is open: refresh them on a timer while the view is active.
- **R16.** Show `missingSections` after an import: "1 section is missing from this file and was skipped." (see S9, M13). Audiobook's message "Start the job again to resume" must name the button, Convert.
- **Nits.** A hidden History view announces "N recordings found" when a matching recording arrives; a change of chapter order alone does not count as an edit, so Clear List does not ask; character counts use the system's number format in Audiobook and English in Studio; the comment for `formatDuration` sits above `formatDay` (`src/lib/format.ts:41`).
- **Strings to reword** (paths under `freekoko-app/src/`; left is now, right is wanted):
  - `lib/errors.ts:22` "…Emotion or Strength…" → "…Emotion or Emotion strength…"
  - `lib/errors.ts:68` "The output folder can't be used." → "This folder can't be used."
  - `lib/errors.ts:174` "The speech server was stopped." → "The speech server was stopped. Start it to generate the rest."
  - `lib/errors.ts:40` "The speech server isn't responding. Try again." → "…Try again, or restart it in Settings > Advanced."
  - `views/AudiobookView.tsx:467` "Couldn't open the output folder." → "Couldn't open this folder. It may have been moved. Choose another."
  - `views/AudiobookView.tsx:589`, `:954` "Choose an output folder to continue." → "Choose a folder for the audio to continue."
  - `views/AudiobookView.tsx:806` "Output: /path" / "No output folder" → "Save audio in: <folder name>" (path as tooltip) / "No folder chosen"
  - `views/AudiobookView.tsx:508`, `:588`: add the missing full stops
  - `views/AudiobookView.tsx:699` list named "Files" → "Chapters"; `lib/audiobook.ts:157` "8 files converted" → "8 chapters converted"
  - `views/AudiobookView.tsx:407` "Only text files and books can be added." → "Some files were not added. Use EPUB, PDF, Word, RTF, OpenDocument, HTML, .txt or .md."
  - `views/AudiobookView.tsx:889` "…choose One audiobook." → "…choose “One audiobook (M4B)”."
  - `lib/audiobook.ts:55` "The file couldn't be read." → "The text file couldn't be read. It may have been moved or deleted."
  - `lib/audiobook.ts:56` "The audio file couldn't be saved." → "…Check the folder and the free disk space."
  - `views/HistoryView.tsx:104` "The audio files are removed from your history folder." → "The recordings are deleted from freekoko. Audio files you saved elsewhere stay."
  - `views/HistoryView.tsx:221`, `components/HistoryItem.tsx:143`: add "Try again."
  - `components/AudioPlayer.tsx:581` "Couldn’t save the audio." → "Couldn’t save the recording. Check the folder and the free disk space."
  - `components/AudioPlayer.tsx:239` "Failed to load audio" or a raw message → "The recording couldn’t be loaded. Try again."; `:489` raw event message → `friendlyError(evt.code)`
  - `views/StudioView.tsx:479` "Recordings live in History, which keeps the latest 500." → "History keeps the newest 500 recordings."
  - `store/usePreviewStore.ts:79` "Preview is unavailable while generating" → "Previews are available when generating or converting has finished."
  - `views/settings/CopyButton.tsx:27` "Failed" → "Couldn’t Copy"
  - `lib/voiceCatalog.ts:165` language filter "Deutsch" → "German"

### Not in this round

Field borders at 1.7:1 without Increase Contrast; whole-window zoom; the audio file of a chapter removed from the list; "$3.50" read without "dollars" and "99.9%" without "percent"; an emoji disabling phoneme links; the Swift compatibility library that newer Xcode may link strongly (check the packaged binary with `otool -L` before the next release).
