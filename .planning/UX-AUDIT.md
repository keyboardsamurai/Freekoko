# UX audit of the freekoko app

2026-12-30, branch `redesign-multimodel` at `4ee0d9d`. **Proposals only; nothing here is implemented.**

Five auditors each drove their own copy of the app: shell (A), listening (B), Studio and Audiobook (C), Settings, Logs and messages (D), accessibility and Mac conventions (E). A sixth reader, who had no part in those reports, then checked their claims against the code. What users saw comes from the auditors' runs; the checker read the code and some of the screenshots, and did not run the app.

- **IDs** such as `A-01` point to the lane reports: `/tmp/fk-ux-audit/A-shell.md`, `B-listen.md`, `C-make.md`, `D-settings.md`, `E-a11y.md`, with screenshots in the folders beside them. `/tmp` is temporary: copy that folder if you want to keep the evidence.
- **Paths** are relative to `freekoko-app/` unless they start with another top-level folder.
- **Severity:** *blocker* destroys something the user typed or audio already made, without saying so; *major* misleads or stops most users who meet it; *minor* is friction; *polish* is detail.
- **Effort:** S under an hour, M a few hours, L a day or more. These are the auditors' estimates for a developer, adjusted where the check changed the fix.
- **Check:** ✔ confirmed in the code, ✎ confirmed with a correction (section 6), – not re-checked, auditor's severity kept.

## 1. Summary

130 findings became **101** after merging duplicates: **7 blockers, 37 major, 47 minor, 10 polish**. Of the 130, 100 were confirmed, 27 corrected and 3 not re-checked. None was rejected outright; some of the proposed fixes were.

What matters most:

1. **Stopping the server throws away the audio being made.** Its button is labelled just "Stop" and sits next to the player's Pause. A crash does the same. (L1)
2. **"Re-use Text" replaces what you were writing, and ⌘Z does not bring it back.** (L2)
3. **The Audiobook view can overwrite a finished book, drop an unfinished list, and forget everything on quit.** (L3, L4, L5)
4. **History silently deletes the oldest recording from the 501st on, and Studio's lines count towards the 500.** (L6)
5. **The bottom bar belongs to the window but looks like part of the open view.** The same mix-up appears in eleven other places. (Section 2)

### Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | A shortcut or link speaks while a long text is being generated. Interrupt, or refuse? (A-03) | Interrupt as today, but say so and offer **Generate Again**. The auditor preferred to refuse; that would make the shortcut fail when it is pressed. |
| 2 | Should Audiobook keep its own voice and speed? This reverses decision D8 in `PRD-redesign-multimodel.md`. (A-08, C-19) | Yes. Today a change in Generate can make a half-converted book start over. |
| 3 | Show a Dock icon while the window is open? This softens "tray-only, no Dock icon". (E-06) | Yes, after a trial for focus problems. `LSUIElement` stays. |
| 4 | Should History keep Studio's recordings out of the 500 limit? (L6) | Warn first; exempt them later if people still lose audio. |

## 2. The bottom bar

### What happens

Two strips can sit at the bottom of the window, and they look alike.

- The **composer** (Voice, Speed, Generate or Convert) belongs to the open view. Only Generate and Audiobook have one.
- The **player bar** (Pause, time, text, Save Audio…, ✕) belongs to the window. It appears with the first clip and stays in all six views until ✕ is pressed, even long after the sound has ended. This is the bar the owner noticed.

The player is mounted once, below all views (`src/App.tsx:122`), so that sound survives a change of view. That part is right.

### Why it confuses

- **Position.** It sits inside the content area, directly under the view's own controls, with the same background and width. In Audiobook, Convert and the player read as one panel (`A-shell/shots/04-bar-Audiobook.png`).
- **No origin.** It never says whether the clip came from Generate, Studio, History or another app, and offers no way back there.
- **It stays too long.** A finished clip still takes up space in Settings and Logs.
- **It is only half a status bar.** It shows a generation, but nothing about a Studio run or an audiobook, the two longest jobs.

### Options

| Option | For | Against |
| --- | --- | --- |
| **1. One global bar that looks global** | Sound can always be controlled; fixes the cause | Takes 56 px of sidebar height while visible; the player store needs an `origin` field |
| 2. Hide it in Settings, Logs and Audiobook | Smallest change | Sound with no visible control; a running generation disappears from view |
| 3. One player per view | Scope is never in doubt | Leaving a view stops the sound or needs a second player; endangers the single-player rule; L |

### Recommendation: option 1 (M)

1. Give the bar its own row across the whole window, under the sidebar too. This also separates it from the server's Stop button.
2. Start it with a source that is also a button: "Generate", "Studio · block 2 of 4", "History", "From another app". It opens that view.
3. When a clip has **ended**, hide the bar in views other than its source. While it plays, is paused midway or is being generated, always show it.

Three details the lane report did not cover:

- Logs and Settings are pinned to the bottom of the sidebar (`src/styles/shell.css:59`), so they would jump by 56 px under the pointer whenever the bar appears or hides. Group them directly below History, with a gap; then only the server block moves.
- Do not reserve the whole row in Generate, as A-19 proposes, or the sidebar would shift on every change of view. Reserve blank space inside the Generate view only while no player is shown.
- Show Text opens Generate whatever the source. While Generate shows a clip's text, the bar must stay visible there.

**Invariant:** "One player, mounted in the shell" holds. `PlayerBar` stays a single permanent child of the shell and only its position in the grid changes. Hide it with `hidden`, never by unmounting it, and switch off its keys while hidden.

### Other places where position says one thing and behaviour another

| IDs | It looks like | It does | Handled in |
| --- | --- | --- | --- |
| A-02, B-02, D-01 | The sidebar's "Stop" stops the sound | Stops the server and discards the audio | L1, P1 |
| A-04, B-03 | Generate speaks the text on screen | Speaks the hidden draft | P2 |
| A-08, C-19 | Voice and Speed belong to the open view | They change the whole app, except in Studio | P5 |
| B-18 | Speed changes what is playing | Applies only to the next generation | P2 |
| B-05 | Stop silences the voice | Ends the generation; the voice talks on | P2 |
| A-14, E-11 | ⌘S saves what is open | Saves the player's clip, even behind an open sheet | P3 |
| A-05, C-10 | Other views look idle | A Studio run or a book is in progress | P3 |
| B-20, E-14 | The row's Play controls the playing recording | Starts it over | P4 |
| C-04 | Clear All tidies History | Also removes Studio's audio | L6, P4 |
| C-07 | Renaming a chapter renames its file | Changes only the M4B chapter title | P5 |
| D-13 | "Default voice" is a fixed default | Changes with every use | P9 |

## 3. Findings that lose the user's work

Each fix is built in the package named in brackets.

### L1. Stopping the server, or a crash, discards the audio already made (A-02, B-02, D-01) [P1] · M
**What happens:** While a text is being generated, the sidebar's Stop ends the server at once. The player disappears and nothing is saved, not even the part being listened to. Generate's own Stop, pressed at the same moment, keeps that part. A crash takes the same path. No question is asked.
**Where:** `src/components/ServerBlock.tsx:36`; `electron/ipc/handlers.ts:189-201` (failures are never saved, on purpose); `:647` (audio received so far is dropped); `src/store/usePlayerStore.ts:139`.
**The check added:** "Stop Server" and "Restart Server" in the menu bar menu (`electron/main.ts:412-413`) and "Restart Server Now" in Settings do the same, so a guard in the sidebar alone is not enough. Quitting mid-generation loses the part too.
**Fix:**
1. In the main process, save whatever has arrived as a partial recording, whatever ended the stream. The error is still shown and logged, so crashes stay visible.
2. Report the failure in the same event as the saved recording (one additive field). A separate error event would make the player unload the clip that was just saved.
3. Label the button "Stop Server".
4. Before stopping or restarting, ask only if an audiobook, Studio run or export is running: "The chapter being converted will have to start again." One function should serve the sidebar, Settings and the menu bar.

The lanes differed: confirm (A), save partials always (B), abort before stopping (D). Saving always is best, because only it covers a crash.

### L2. Re-use Text overwrites the draft for good (B-01, E-01) [P2] · S
**What happens:** Clicking Re-use Text in History replaces the text in Generate without a question. ⌘Z has no effect, and the saved draft is overwritten too.
**Where:** `src/components/HistoryItem.tsx:176`; `src/views/GenerateView.tsx:149-156`.
**Fix:** Insert the text as an edit that ⌘Z can undo, the way Insert Pause already does (`GenerateView.tsx:255-264`), after the editor is visible and focused. This beats a "draft was replaced" strip because it repairs the reflex people already have. The editor is read-only during a generation, so the insert would fail then: disable Re-use Text until it ends. ⌘Z brings back the text, not the previous voice.

### L3. A second book overwrites the first one's audio (C-01) [P5] · M
**What happens:** Convert one book as separate files, import another, press Convert. The output folder is kept, so files with the same number and name, such as `002_Chapter-1.wav`, are replaced. The app reports success.
**Where:** `electron/ipc/audiobook.ts:293-321`; `src/views/AudiobookView.tsx:186` (the folder stays).
**Fix:** Before starting, list the output files that exist and do not match the manifest. If there are any, ask: "Replace 2 files in 'shared'?" with Choose Another Folder, Replace, Cancel. **Invariant:** the manifest remains the only judge of whether audio is the same.

### L4. Importing a book discards an unfinished list, or merges two books (C-02, C-08) [P5] · S
**What happens:** After a stopped conversion, or one with failed chapters, Import Book… replaces the whole list without asking. In other states the same button appends, so two books end up under one title.
**Where:** `src/views/AudiobookView.tsx:139-142`, `:241-251`; `src/lib/audiobook.ts:111-135`.
**The check added:** Titles the user typed are lost only after a job that ran through but had failures; after a plain stop, edited lists are appended to instead. Audio files are never deleted here.
**Fix:** Treat a list as finished only when everything was converted. If an unfinished list is not empty, ask: "Add to This List", "Start a New Book", Cancel.

### L5. Quitting forgets the audiobook and does not ask (C-03, A-07) [P5, question in P1] · M
**What happens:** ⌘Q during a conversion closes the app at once. After relaunch the list, order, titles, author, cover and folder are gone. Finished chapters are still on disk, but nothing says that importing the same book into the same folder resumes it.
**Where:** `electron/main.ts:514-530`; `src/views/AudiobookView.tsx:102-106`. `NOTES.md` records the draft as local state; for a book that takes hours, that is too little.
**Fix:**
1. If a book, Studio run, export or generation is running, ask before quitting: "Finished chapters are kept." Skip the question when the app is ended by a signal, and check that logging out is not held up.
2. Keep the list, details and folder in a saved store, as Studio does.

**Watch out:** `before-quit` sets `isQuitting` first; if the user cancels, it must be reset, or the next window close destroys the window. **Invariants:** the store must validate in `merge`; the 7-day clean-up of imports (`electron/import/staging.ts:46`) must spare a saved list.

### L6. History deletes audio people think is kept (B-10, C-04) [P4] · M
**What happens:** The 501st recording deletes the oldest one and its file without a word. Every Studio block counts, so one long script can push out hundreds of recordings. Separately, Clear All… does ask, but does not say that it also removes the audio of the current Studio script.
**Where:** `electron/history/HistoryStore.ts:12`, `:124-133`; `src/views/HistoryView.tsx:36-47`.
**The check added:** Studio's text and voices survive Clear All, so that audio can be made again. The silent deletion is the serious half: text and audio are both gone. `NOTES.md` accepts the shared limit; only the README mentions it beforehand.
**Fix:** From 450 recordings on, show in History: "History keeps the newest 500 recordings. Save the ones you want to keep." Show the same line in Studio before a run that would push recordings out. Add "This includes the audio of your Studio script (6 blocks)" to the question for Clear All, and similar wording for deleting one such recording.

### L7. "Start with an Empty Block" throws away a pasted script (C-15) [P6] · S
**What happens:** With text in Studio's paste box, this button opens an empty block and the pasted text is gone, with no question and no undo.
**Where:** `src/views/StudioView.tsx:389-395`, `:453`.
**Fix:** Hide the button while the box contains text. Raised from major: it loses typed text exactly as L2 does.

## 4. Work packages

In order of value for effort. Each has one main set of files; where two packages touch the same file, it is noted.

### P1. Server stop, crash and quit
**Goal:** No press of Stop, crash or quit costs work, and the app says plainly what the server is doing.
**Files:** `electron/ipc/handlers.ts` (stream part), `electron/main.ts` (quit, login item), `electron/sidecar/*`, `electron/tray/TrayMenu.ts`, `src/components/ServerBlock.tsx`, `ServerNotice.tsx`, `src/lib/serverStatus.ts`.
**Respect:** `shared/types.ts` changes are additive; never log or quote text from `freekoko://` links.
**Also includes** the quit question from L5 (S).

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| A-02, B-02, D-01 | blocker | ✎ | L1: server stop or crash discards audio | Section 3 | M |
| D-02, A-15 | major | ✔ | "Change Port…" opens the top of Settings; the port is about 950 px further down | `setTab('settings', 'server')` in both places, then focus the field | S |
| D-03 | major | ✔ | "Port in use" makes the user invent a number, save it and restart | Main button "Use Another Port": find a free one, save, start. Only on a click, since scripts may use the old port. Update the README step | M |
| D-04 | major | ✔ | "See Logs" leads to a log without the reason: an unexpected exit and main-process errors never get there | Add an `append` to `LogCapture`; use it for exits and for export, import and history errors | M |
| A-12, E-22 | minor | ✔ | "Stop" means four things; the menu bar has "Stop" and "Stop Server" | "Stop Server", "Stop Speaking", "Stop After This Block"; plain "Stop" only for the view's own work | S |
| D-11, B-25 | minor | ✔ | A crash shows two errors, one with a dead button, and hides the automatic restart | One strip: "The speech server quit. Restarting it…"; when it gives up, "keeps quitting". Add `gaveUp` to `ServerStatus` | M |
| D-06 | minor | ✎ | "Couldn't start" shows developer text, cut at 40 characters | "Part of freekoko is missing. Install freekoko again."; raw text only in Logs | S |
| D-16 | minor | ✎ | The app overrides Login Items in System Settings at every start and after every settings change | Read the macOS value for the checkbox; write only on a click | S |
| A-22 | polish | ✔ | The block says "Running :5002" but not what is running | "Speech server" on the first line, state on the second; drop the port | S |

### P2. Generate and reading along
**Goal:** The main button always acts on the text on screen, and Stop and Space do what people expect.
**Files:** `src/views/GenerateView.tsx`, `.css`, `src/components/Reader.tsx`, `.css`, `src/lib/format.ts`; for two rows also `freekoko-sidecar/`.
**Respect:** The current sentence stays a DOM attribute (`data-active`); no seeking before `tts:done`; one speech plan for every endpoint.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| B-01, E-01 | blocker | ✎ | L2: Re-use Text overwrites the draft | Section 3 | S |
| A-04, B-03 | major | ✔ | A clip's text is shown, but Generate speaks the hidden draft and the estimate is the draft's | If the texts differ: strip "Reading a clip. Your draft is unchanged." with **Back to Draft** and **Use This Text**; disable Generate with that reason, hide the estimate. Reset `reader` when a clip starts from elsewhere | M |
| B-04 | major | ✔ | After a mouse click on Generate, Space starts over instead of pausing | After a pointer click, move focus to the reader; keyboard users keep it on the button | S |
| B-05 | major | ✔ | Stop ends the generation, but the voice talks on, for over a minute in the test | Also pause playback; Play continues | S |
| B-15 | minor | ✔ | `[pause 5]` is spoken as text; `[pause 3000s]` is cut to 10 s without a word | Read a missing unit as seconds in `SpeechPlan`; note under the editor: "Pauses can last 0.1 to 10 seconds." | S |
| B-16 | minor | ✔ | "About 121 min" reads as waiting time and ignores pauses | "About 2 h of audio", count pauses, hide while generating | S |
| B-17 | minor | ✔ | During generation, sentences do not react and Edit Text opens a locked editor | Disable Edit Text with a reason; note "You can jump to a sentence when all audio is ready." | S |
| B-18 | minor | ✔ | Speed looks like a playback control but affects only the next generation | Label the button "Generate Again" when settings differ from the clip. Playback speed is a later option (M) | S |
| B-19 | minor | ✎ | "... ?!" makes a 0:00 recording; a pause alone says "Text is empty" | In the sidecar, treat text without letters, digits or symbols as `text_unpronounceable` (`KokoroTTSEngine.swift:92`, `TTSHandler.swift:571`); in longer texts it stays 0.1 s of silence | S |
| B-22 | minor | ✔ | The text scrolls back 5 s after the user scrolled away | Stop following until "Back to Current Sentence" is pressed | S |
| E-17 | minor | ✔ | Generate and Create Script are grey with no reason | Short text beside the button, as Audiobook does; also for Generate All in Studio | S |
| E-20 | minor | ✔ | Dropping a text file on Generate or Studio does nothing | Insert the file's text as an undoable edit; keep the import limits | M |
| E-21 | minor | ✔ | In a wide window a line holds about 300 characters | Centre a column of about 720 px in editor and reader | S |
| E-27 | polish | ✔ | ↑ and ↓ jump by sentence, but nothing says so | `aria-keyshortcuts`, a tooltip and `aria-current`; do not announce sentences | S |

### P3. The shell and the bottom bar
**Goal:** The player reads as belonging to the window, and long jobs are visible from everywhere.
**Files:** `src/App.tsx`, `src/styles/shell.css`, `src/components/PlayerBar.tsx`, `AudioPlayer.tsx`, `.css`, `src/store/usePlayerStore.ts`, `src/lib/speak.ts`, `src/hooks/useSpeakRequests.ts`.
**Respect:** One player, never remounted mid-stream; pause through `AudioContext.suspend()`; the `onTtsDone` subscription stays in `App.tsx`.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| A-01 | major | ✎ | The bottom bar looks like part of every view | Section 2, option 1 | M |
| A-06 | major | ✔ | A generation can be stopped only from Generate; elsewhere ✕ is grey | While generating, turn ✕ into "Stop", with the same action as Generate's Stop | S |
| B-06 | major | ✔ | The progress bar refuses until the first playback ends, though clicking a sentence already jumps | Once the recording is saved, let the bar use the same `seek()`; for a drag, seek on release | S |
| B-07, A-18, E-24 | major | ✎ | The progress bar is 80 px wide for long texts at any window size; for short ones the speed is cut off | Text and label on two lines, a fixed share for both, the rest for the progress bar; show the target time while dragging | S |
| A-05, C-10 | major | ✔ | A Studio run or a book is invisible from other views, and so is its end | Progress mark on the sidebar item, then a dot until visited; a line in the menu bar menu. macOS notifications later, after testing them unsigned | M |
| A-03 | major | ✎ | Speech from outside ends a long generation; the only trace is a "Partial" in History | Notice: "Stopped generating your text to speak something else. The finished part is in History." with **Generate Again** | S |
| A-09, E-18 | major | ✔ | After a view shortcut, focus stays on the wrong sidebar item; at launch the editor has no focus | Remember and restore focus per view; on first launch focus the text | S |
| C-11, A-10 | major | ✔ | Play All does not scroll to the spoken block; the bar shows one clip without "3 of 50" | Scroll to the block unless the user is typing; "Block 3 of 50" as source, previous and next buttons | M |
| A-11, C-23 | minor | ✔ | "Couldn't speak the text" and "Generation stopped" stay after the server is back | Clear them when the server runs or new speech starts; show the notice at the top | S |
| A-14, E-11 | minor | ✔ | ⌘S saves the player's clip from any view, even behind a sheet | Ignore ⌘S and Space while a sheet is open; in Studio ⌘S opens Export… | S |
| A-19 | minor | ✎ | Generate jumps up 56 px when pressed, and the player lands under the pointer | Reserve the space inside the Generate view (section 2). Needed before A-06, or a double click could hit Stop | S |
| A-21 | minor | – | At the smallest size, stacked strips leave little room for text | Merge notices (D-11, A-11), drop the estimate first; raise the minimum height only if needed | S |
| B-24 | minor | ✔ | A missing audio file still offers Save Audio… and no next step | Hide Save; offer "Generate Again" | S |
| A-24 | polish | ✔ | A failure elsewhere shows only as a small red dot | Keep the bar: "Couldn't generate audio" with **Show**; use the warning icon | S |
| B-27 | polish | ✔ | Two hours show as "121:07" | Add hours from 60 minutes on, in both formatters | S |

### P4. History and saving files
**Goal:** Recordings can be found again, are not lost silently, and saved files land where people look.
**Files:** `src/views/HistoryView.tsx`, `.css`, `src/components/HistoryItem.tsx`, `electron/history/HistoryStore.ts`, `electron/ipc/exportHandlers.ts`, the save part of `electron/ipc/handlers.ts` (shared with P1), `outputDir` in `electron/store/SettingsStore.ts`.
**Respect:** Play goes through the shell's one player; no HTTP endpoint gets a file path.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| B-10, C-04 | blocker | ✎ | L6: silent deletion, and Clear All takes Studio's audio | Section 3 | M |
| B-08, C-06, D-08 | major | ✎ | Save opens in the app's hidden folder, which the README's "Starting over" deletes; WAVs get a coded name | Default to `~/Music/freekoko`, created on first use; move only users still on the old default; name WAVs after their text | S |
| C-05, E-16 | major | ✔ | Studio and History exports and book imports finish without a word | Keep the strip: "Saved Hello.m4a" with Show in Finder; announce it. Also in `StudioView.tsx` and `AudiobookView.tsx` | M |
| B-09 | major | ✔ | 500 recordings with no search, dates or origin | Search field and date headings first; an optional `source` field later (M) | S |
| B-20, E-14 | minor | ✔ | The playing row still shows Play and starts over; "playing" is only a faint tint | Pause/Play through `controls.toggle()`; stronger mark for the sentence and for Show Text | S |
| B-21, E-15, E-19, C-26 | minor | ✔ | Row buttons are invisible until hover, and all sound alike to VoiceOver | Show them faintly at rest, in Audiobook too; add the first words to their names. Dragging chapters comes later | S |
| B-23 | minor | ✔ | Re-use Text restores the voice, not speed or emotion | Pass them on; show the emotion in the row unless Neutral | S |

### P5. Audiobook
**Goal:** A book can be stopped, quit, resumed and followed by another one without surprises.
**Files:** `src/views/AudiobookView.tsx`, `.css`, `src/lib/audiobook.ts`, `electron/ipc/audiobook.ts`, `electron/import/*`, a new saved store.
**Respect:** Resume trusts only the hash in `.freekoko-audiobook.json`, never a file name; one encode at a time; import limits stay; stores validate in `merge`.
**Order inside:** L3, C-07 and C-09 change the same file-name logic; design them together.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| C-01 | blocker | ✔ | L3: a second book overwrites the first | Section 3 | M |
| C-02, C-08 | blocker | ✎ | L4: import discards or merges a list | Section 3 | S |
| C-03, A-07 | blocker | ✎ | L5: quitting forgets the book and does not ask | Section 3; the question itself is in P1 | M |
| A-08, C-19 | major | ✎ | Voice and Speed here change the whole app; a change in Generate can make finished chapters convert again | Give the audiobook its own voice and speed, copied from the defaults when a list starts (owner decision 2) | M |
| C-07 | major | ✔ | Renaming a chapter does not rename its file | Build the name from the title; find finished audio by hash and rename it | M |
| C-09 | major | ✔ | Reordering leaves duplicate books and orphan WAVs, and speaks unchanged chapters again | Match by hash, not position; for M4B keep chapter files in a "<title> chapters" folder and say why | M |
| C-17 | major | ✔ | One failed chapter prevents the M4B, and the app does not say so | "The M4B was not created because 1 chapter failed." with Remove Failed beside Retry | S |
| C-18 | major | ✔ | No time estimate; the bar counts a title page like a long chapter | Weight by characters; "about 25 min left" after a few parts | M |
| A-13 | minor | ✔ | One Esc ends a conversion, while nothing on the keyboard silences Play All | In Audiobook only ⌘. and the button stop; elsewhere ⌘. pauses playback when nothing is generating | S |
| C-16 | minor | ✎ | At the smallest window, titles shrink to "Chap…" | Larger share for the title; hide the character count when narrow | S |
| C-20 | minor | ✔ | "One M4B" is not explained | "One audiobook (M4B)", "Separate files (WAV)" and one line about Apple Books | S |
| C-21 | minor | ✔ | The empty view offers text files, not Import Book… | Import Book… as main button, formats listed | S |
| C-22 | minor | ✔ | Import errors hide the known reason (password, size limit) | Separate codes for protected and damaged; state the limit and the file name | S |
| C-27 | minor | – | An EPUB's title page becomes a one-second chapter | Mark very short first sections; test with real EPUBs first | M |

### P6. Studio
**Goal:** Editing a script never changes or drops content by accident.
**Files:** `src/views/StudioView.tsx`, `src/lib/studio.ts`, `src/store/useStudioStore.ts`.
**Respect:** A script owns its speed and default voice; blocks are ordinary History items.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| C-15 | blocker | ✎ | L7: "Start with an Empty Block" discards the pasted script | Section 3 | S |
| E-02 | major | ✔ | ⌥↑ and ⌥↓ reorder blocks while typing; chapter titles in Audiobook too | Ignore them in text fields; use ⌃⌘↑ and ⌃⌘↓ there | S |
| C-14 | major | ✔ | Text over 8,000 characters pasted into a block is cut | Handle the paste itself (the field's limit cuts before the app sees it) and split with `splitLong` | S |
| C-13 | major | ✔ | Renaming a speaker loses the voice, one block at a time | Editable name in the cast panel that changes all of the speaker's blocks | M |
| C-12 | major | ✔ | "ANNA", "He said" and "Note" become speakers, and are hard to undo | Ignore case; "Merge into…" in the cast panel; untick phrases that occur once | M |
| A-20 | minor | ✔ | Generate All is top right; the other two views have it bottom right | Same composer as the others: Speed, Default Voice, Generate All | M |
| C-24 | minor | ✔ | "Not generated yet" also means "changed"; the reason is only in a tooltip | Visible text: "1 block changed. Generate to export." | S |
| C-25 | minor | ✔ | Removing a block or script cannot be undone | Keep the previous blocks for one Undo; until then say the text is lost in the New Script question | M |
| C-28 | polish | ✔ | "Pause between blocks (ms)", which Play All does not use | Seconds, with "Not heard in Play All" | S |

### P7. Voices and blends
**Goal:** Picking a voice never surprises, and no blend is lost.
**Files:** `src/components/VoicePicker.tsx`, `BlendDialog.tsx`, `src/lib/voiceCatalog.ts`, `src/store/usePreviewStore.ts`.
**Respect:** `/health` stays Kokoro's alone; `/voices` without `?model=` is unchanged.
**Small addition:** voice previews are blocked during a generation or a book but not during a Studio run (`usePreviewStore.ts:73`); include it.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| B-11, E-10 | major | ✔ | A blend is deleted without a question; a half-made one is dropped on Esc or a view change | Confirm Delete; for unsaved changes copy the behaviour of the pronunciation sheet | M |
| B-12 | major | – | Most of the 74 German voices are only "Female 02", "Male 03" | Show existing descriptions everywhere; Recommended first, the rest behind "Show all"; write descriptions later | S |
| B-13 | minor | ✔ | A remembered filter hides the current voice, and Return then switches voices | Open with "All" if the filter hides the current voice | S |
| B-14 | minor | ✔ | Searching "male" also finds every "female" | Match from the start of a word; keep the gender filter active | S |
| D-07 | minor | ✎ | If the German voices fail to load, nothing says so until Generate fails | In the picker: "Loading German voices…", then after the existing 30 s limit "couldn't be loaded. Restart the server, or install freekoko again." | S |
| E-28 | minor | ✔ | The picker stays open when Tab leaves it | Close it when focus leaves; `aria-haspopup="dialog"` | S |
| B-26 | polish | ✔ | Ids, grades and model names in the rows | "American" or "British", "English voices", "Emotion strength"; ids stay searchable | S |

### P8. Mac menus, Dock and right-click
**Goal:** The basics Mac users rely on work.
**Files:** `electron/main.ts` (window and menus; shared with P1), `shared/types.ts`, `electron/preload.ts`, `src/lib/ipc.ts`.
**Respect:** `LSUIElement: true` stays; new channels go into all three IPC files.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| E-05 | major | ✔ | Right-click does nothing, not even Paste or spelling suggestions | One `context-menu` handler in main; row menus later (M) | S |
| E-06 | major | ✔ | A covered window cannot be reached with ⌘Tab or the Dock | Show the Dock icon while the window is visible (owner decision 3) | M |
| A-16 | minor | ✔ | Nothing says that closing the window leaves freekoko running | One short message on the first close | S |
| A-17, E-08 | minor | ✔ | No File, Playback or Help menu; the app's shortcuts are listed nowhere | Add them with the existing commands, plus the standard roles | M |

### P9. Settings, Logs and messages
**Goal:** Everyday settings come first, and every message names a step the user can take.
**Files:** `src/views/SettingsView.tsx`, `src/views/settings/*`, `src/views/LogsView.tsx`, `src/components/About.tsx`, `ShortcutRecorder.tsx`, `src/lib/errors.ts`, `src/lib/accelerator.ts`.
**Respect:** Settings validators mirror the sidecar's rules; every error code has a text in `errors.ts`; stay offline.
**Also use** D's table "Messages worth rewording" (`D-settings.md`) and section 5.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| D-05, A-23 | major | ✔ | Messages point to a Start button in Settings, which does not exist, and to "the tray" | "Click Start Server in the sidebar."; "menu bar icon"; add Restart to the Server settings | S |
| E-03 | major | ✔ | The default shortcuts ⌃⌥S and ⌃⌥P are VoiceOver's "read sentence" and "read paragraph" | New defaults such as ⌃⇧⌘S for new installs; a note in the recorder. Update the README | S |
| D-09 | major | ✔ | One long page puts API and port beside everyday options | Panes with the existing `Segmented`: General, Pronunciation, Shortcuts, Advanced, About | M |
| D-10 | major | ✔ | Logs cannot be handed to anyone | Copy All, Show in Finder, one line of guidance, filter "Warnings and errors" | M |
| D-12, D-20 | minor | ✔ | Speed saves per keystroke, port on leaving the field; invalid values stay; "1,0" against "1.0×" | `SpeedSlider` for speed; port saves on Return and on leaving, and invalid input reverts with a message | S |
| D-13 | minor | ✔ | "Default voice" changes with every use | "Voice" and "Speed", with "Also used by the shortcuts. Changes when you pick another in Generate."; use `VoicePicker`. Depends on owner decision 2 | S |
| D-14 | minor | ✔ | Speak Selection looks disabled; its permission is three rows below | Permission state in the same row; normal text colour | S |
| D-15 | minor | ✔ | Clearing a shortcut is hidden and defaults cannot be restored | A small ✕ and "Restore Defaults" | S |
| D-17 | minor | ✔ | Quitting drops pronunciation edits shown as "Unsaved changes" | Keep the draft in a saved store that validates in `merge` | S |
| D-18 | minor | ✔ | After Clear, Logs says lines appear when the server starts, though it is running | "No new messages. Older ones are in the log file." | S |
| D-19 | polish | ✔ | One log line shows local and UTC time | Local in the detail, UTC in the copied text | S |
| D-21 | polish | ✔ | "Output directory" looks editable and its path is cut at the useful end | "Save audio in", folder name, full path as tooltip, "Show in Finder" | S |
| D-22 | polish | ✔ | About lists components but has no way to report a problem | "Report a Problem" link; clearer names for the two licence links | S |
| E-26 | polish | ✎ | "Load more", "Move up" against "Move Up"; Clear All… against Clear List | Title case for buttons; no ellipsis on Clear All | S |

### P10. Keyboard, focus and contrast
**Goal:** Everything works from the keyboard and meets WCAG AA.
**Files:** `src/styles/tokens.css`, `base.css`, `controls.css`, `electron/appearance.ts`; small edits in most views, so do it last.
**Respect:** CSS is imported only from `src/styles/index.css`; colours only in `tokens.css`.

| IDs | Severity | Check | Problem | Fix | Effort |
| --- | --- | --- | --- | --- | --- |
| E-04 | major | ✔ | Focus is lost after Delete, Clear All, Refresh, Save, Change… and Dismiss | `aria-disabled` for busy buttons; after a removal, focus the neighbour, as Studio does | M |
| E-07 | major | ✔ | Text cannot be made larger | Bigger, Smaller, Actual Size (⌘+, ⌘−, ⌘0) for the reading text first. Full WCAG coverage needs whole-window zoom | M |
| E-09 | major | ✔ | 50 recordings are 200 Tab stops; arrows and Delete do nothing | One Tab stop per list: ↑/↓ between rows, Delete removes with its question. History and Audiobook first | L |
| E-12 | minor | ✎ | The focus ring has about 2:1 contrast; 3:1 is needed | Use `--accent-text`; the plain accent fails with orange, yellow and green | S |
| E-13 | minor | ✎ | Placeholders are at 3.1 to 4.5:1; "Title (required)" is one | `--fg-secondary`, slightly lighter for the dark voice search; visible labels for the book fields | S |
| E-23 | minor | ✔ | Editable fields are grey like disabled ones | `--bg-content` for enabled fields | S |
| E-25 | minor | ✔ | German text is not marked as German, so a screen reader may use English rules | Set `lang` from the voice on editor, reader, Studio and History | S |
| E-29 | minor | ✎ | The main button misses 4.5:1 with orange and green accents; Increase Contrast changes little | Choose pure black or white against the darkened fill; strengthen ring, tints and secondary text under `prefers-contrast` | S |

## 5. Terms

One name for each thing. Lane D's proposal, extended with what the other lanes found.

| Thing | In use today | Use |
| --- | --- | --- |
| Background program | speech server, server, sidecar, HTTP | **speech server**; "server" on buttons |
| Its failure | crashed, quit unexpectedly, stopped responding, keeps crashing | **quit unexpectedly** (gone), **isn't responding** (alive but silent) |
| Icon at the top of the screen | tray, menu bar | **menu bar icon** |
| Making audio | generate, convert, spoken, "converted to text" | **generate** for text and Studio, **convert** for books |
| Ending something | Stop, for four different things | **Stop** for the view's own work, **Stop Server**, **Stop Speaking**, **Stop After This Block** |
| A saved result | recording, audio, item, file | **recording** in the app, **audio file** once saved outside |
| The text being written | text, draft | **draft**, wherever it could be confused with the text of a clip |
| Voice family | model, Kokoro, Kartoffel TinyVoca Nano, kartoffel-nano | **English voices**, **German voices**; model names in About only |
| The German "Studio 04" voices | Studio, the same as the view | Give them another name; "Studio" is the view |
| Part of a text | part, passage, block | **part**; **block** only in Studio; **chapter** only in Audiobook |
| Where files go | output directory, output folder, history folder | **folder** ("Save audio in") |
| Book as one file | One M4B | **One audiobook (M4B)** |
| Pronunciation entry | entry, word, replacement, respelling | **word** and **respelling** |
| Listening to a sample | Preview, Play respelling | **Preview** |
| Strength (German voices) | Strength | **Emotion strength** |
| Log contents | logs, lines, messages | **messages**, in **Logs** |

## 6. Rejected or corrected

No finding was wrong as a whole. These claims or fixes were, and should not come back in their old form.

**Severity changed**

| ID | Change | Reason |
| --- | --- | --- |
| A-03 | blocker → major | The finished part is saved and the draft stays, so only the rest has to be generated again. "A new generation replaces a running one" is a recorded decision (`PRD-voice-layer.md`); the missing message is the fault. |
| B-10 | major → blocker (in L6) | It deletes text and audio without a question. |
| C-15 | major → blocker (L7) | It discards typed text, as L2 does. |
| C-04 | blocker, now the lesser half of L6 | A question is asked, and Studio can make the audio again. |
| C-08 | major → part of L4 | Same button and same question as C-02. |
| C-16 | major → minor | It happens near the smallest window size; titles are readable at the default size. |
| D-06, D-07 | major → minor | Both were provoked by removing files. In an installed app they mean a damaged install. |

**Claim corrected**

| ID | Correction |
| --- | --- |
| A-02 | The menu bar menu and Settings can stop or restart the server too; guarding the sidebar button is not enough. |
| A-08 | The sharing does have a recorded reason: decision D8, so that a picked voice is remembered. The proposal reverses it for Audiobook. |
| A-18, B-07, E-24 | One layout, two effects: with long texts the progress bar gets only its 80 px; with short ones the label shrinks. E-24's reason, that the progress bar takes all the space, is true only for short texts. |
| B-19 | The cause is in the sidecar, not in `errors.ts`. |
| C-02 | Typed titles are lost only after a job with failures, not after a plain stop. |
| D-07 | With a saved voice list, German voices do appear, as "Still loading" and later "Unavailable". The silent case is a first start. |
| D-08 | `ARCHITECTURE.md` no longer names `~/Music`; it now documents the history folder. Only `NOTES.md`, deviation 5, still says so. The harm is real either way. |
| D-16 | The login item is rewritten after every settings change, not only at start. |

**Fix rejected or changed**

| ID | Instead of | Do | Reason |
| --- | --- | --- | --- |
| A-03 | Refuse outside speech during a generation | Interrupt and say so | Otherwise the shortcut fails when it is pressed |
| A-01, A-19 | Reserve the full row in Generate | Reserve space inside the view | The sidebar would jump on every change of view |
| A-07 | Just add a question to `before-quit` | Also reset `isQuitting` on Cancel | Otherwise the next window close destroys the window |
| B-02 | Save the partial, then send the usual error | Send both in one event | The error would unload the saved clip |
| B-01 | A strip with Undo | An undoable edit | ⌘Z then works |
| D-01 | Abort only before a deliberate stop | Save on any failure | A crash would still lose everything |
| D-07 | A new field in `/models` | The existing 30 s limit | No protocol change needed |
| E-01 | An undoable insert at any time | Disable Re-use Text while generating | The editor is read-only then |
| E-12 | The full accent colour | `--accent-text` | Orange measures 2.57, green 2.43, yellow 1.56 |
| E-13 | `--fg-secondary` everywhere | One step lighter in the dark voice search | It would reach about 4.4 there |
| E-29 | The existing dark grey or white | Pure black or white | White gives green only about 4.3 |
| E-26 | An ellipsis on "Licenses" | Leave it | It opens a file and needs no further input |

## 7. Not observed

Nobody saw these; findings about them rest on the code.

- VoiceOver itself. Lane E read the accessibility tree.
- Native panels and questions: open, save, confirm. Stand-ins recorded what the app asked for.
- The menu bar icon, its menu and tooltip; the Dock and ⌘Tab.
- Global shortcuts firing, Speak Selection, the Accessibility prompt, a shortcut refused by macOS, and whether freekoko or VoiceOver wins ⌃⌥S.
- Menu shortcuts ⌘1 to ⌘6 as real key presses; dragging files from Finder.
- System settings for reduced motion, contrast and transparency.
- The packaged app: first launch on a slower Mac, login start, the version in About, installing the command line tool, `freekoko://` links from a browser.
- How audio sounds, including pauses, emotions and an English text with a German voice.
- Quitting through logout or shutdown.
- A full disk, an unwritable folder, cancelling an export or the M4B step, a cover image, protected or scanned PDFs, commercial EPUBs.
- Full screen, and closing a full-screen window.

**Side effects of the audit:** lane C's copy ran on port 5002 for about a minute from 08:47, with the global shortcuts active. The test copies also wrote to `~/Library/Logs/freekoko/`, so that log contains lines that are not the owner's.
