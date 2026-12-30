<img src="./screens/icon.png" width="96" alt="">

# freekoko

**freekoko makes your Mac read text aloud.** Paste an article and listen to it, turn a book into an audiobook, or give each person in a script their own voice.

Everything happens on your Mac. Your text is never sent anywhere, and once installed, freekoko works without an internet connection. It is free and open source, with no account and no paid version.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./screens/generate-dark.png">
  <img src="./screens/generate-light.png" alt="The freekoko window reading the opening of Moby-Dick aloud. The sentence being spoken is highlighted, and the player is at the bottom.">
</picture>

- [What you can do with it](#what-you-can-do-with-it)
- [What you need](#what-you-need)
- [Install](#install)
- [Hear your first sentence](#hear-your-first-sentence)
- [Using freekoko](#using-freekoko)
- [Voices](#voices)
- [Privacy](#privacy)
- [If something goes wrong](#if-something-goes-wrong)
- [Command line, links and API](#command-line-links-and-api)
- [For developers](#for-developers)
- [Credits](#credits) and [license](#license)

## What you can do with it

- **Listen to any text.** The sentence being spoken is highlighted, so you can read along.
- **Hear text from other apps.** Copy it, press a shortcut, and freekoko speaks it without opening its window.
- **Make an audiobook** from an EPUB, a PDF, a Word document or plain text files.
- **Voice a dialogue.** Each speaker in a script gets a voice of their own.
- **Keep the result.** Save it as an audio file, or as subtitles.

freekoko speaks **English** and **German**.

## What you need

- **A Mac with an Apple chip** (M1 or later). Macs with an Intel processor don't work. To check yours, open the Apple menu and choose **About This Mac**: the line **Chip** should say Apple M1 or later.
- **macOS 15 Sequoia or later.**
- **About 750 MB of free disk space.** The download is close to 500 MB, because the voices come with it.

## Install

> [!NOTE]
> This page describes the current state of the project. The newest download, version 0.1.0, is older. It reads English text aloud and turns text files into audio. German, Studio, book import, reading along, pauses, pronunciation fixes, the shortcuts, the `freekoko` command and `freekoko://` links come with the next version, or if you [build the app yourself](#build-from-source). In version 0.1.0 the window also doesn't open by itself: click the freekoko icon in the menu bar and choose **Open freekoko**.

1. Download the file ending in `.dmg` from the [Releases page](https://github.com/keyboardsamurai/freekoko/releases).
2. Open it and drag **freekoko** onto the **Applications** folder.
3. Tell macOS that you trust the app. You do this once for each version you install:
   1. Open **Terminal**, an app that comes with every Mac. Press ⌘ Space, type `Terminal` and press Return.
   2. Paste this line and press Return. If it works, it prints nothing.

      ```bash
      xattr -cr /Applications/freekoko.app
      ```
4. Open **freekoko** from the Applications folder.

**Why step 3?** Apple checks apps whose makers have registered with it, and freekoko is not one of them. macOS marks every download, and it refuses to open a marked app that Apple hasn't checked. It then says that freekoko "is damaged", although nothing is broken. The line above removes the mark from freekoko only; the protection stays on for everything else. The technical reason is under [Why is the app unsigned?](#why-is-the-app-unsigned)

[INSTALL.md](./INSTALL.md) covers updating, uninstalling and more fixes.

## Hear your first sentence

1. Open freekoko. Its window appears, and so does an icon in the menu bar at the top of the screen.
2. Wait until the window says **Running**. freekoko is loading its voices, which can take a few seconds.
3. In **Generate**, type or paste some text.
4. Click **Generate**. freekoko starts to speak.

To try another voice, open the **Voice** menu below the text. You can preview each voice there.

Closing the window doesn't quit freekoko. To get the window back, click the menu bar icon and choose **Open freekoko**. To quit, choose **Quit freekoko** there.

## Using freekoko

### Generate: read a text aloud

- **Jump to a sentence** by clicking it. This works once all the audio has been made. In longer passages the highlight is an estimate and can be slightly off.
- **Add a pause** with **Insert Pause**, or write `[pause 0.8s]` or `[pause 500ms]` in the text. A pause lasts between 0.1 and 10 seconds.
- **Fix a mispronounced word** in Settings → Pronunciation. Write it the way it sounds, for example `nginx` → `engine x`.
- **Mix your own voice** with **New Blend…** in the Voice menu. A blend combines two to four English voices.
- **Set the mood** of a German voice: neutral, angry, happy or sad, and how strongly.

### Studio: a script with several voices

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./screens/studio-dark.png">
  <img src="./screens/studio-light.png" alt="A short script in Studio. The cast list gives Anna the voice Emma and Ben the voice George. Each line of dialogue is a block of its own.">
</picture>

1. Paste a script in which each line starts with a name and a colon, such as `Anna: Did you hear that?`
2. Give each speaker a voice.
3. Click **Generate All**, then **Play All** to listen.
4. Click **Export…** to save the whole script as one WAV, M4A or FLAC file.

When you change a line, **Generate All** remakes only that line. The recordings are kept in History, which holds the newest 500, so export a finished script.

### Audiobook: turn a book into audio

1. Click **Import Book…** and choose an EPUB, PDF, Word (DOCX, DOC), RTF, ODT, HTML, Markdown or text file. You can also add several text files, one per chapter.
2. Rename the chapters, change their order or remove the ones you don't want.
3. Choose a folder and how to save the book:
   - **Separate files** makes one WAV file per chapter.
   - **One M4B** makes a single audiobook file with chapters, title, author and cover. Apple Books can open it.
4. Click **Convert**.

You can stop and carry on later. Start again with the same folder, and finished chapters are kept.

Two kinds of books don't work: scanned PDFs, because freekoko can't read text in pictures, and copy-protected EPUBs (DRM). Very large files are refused: more than 50 MB for EPUB and PDF, 20 MB for the other document types, 5 MB for plain text and Markdown, more than 5 million characters, or more than 2,000 chapters.

### History: find earlier recordings

History keeps your newest 500 recordings. **Save As…** writes a recording as WAV, M4A or FLAC, or as SRT or VTT subtitles. Recordings made with older versions have no subtitles.

### Speak from any app

These shortcuts work everywhere, even with the window closed:

| What it does | Shortcut |
| --- | --- |
| Speak the text you copied last | ⌃⌥S (Control-Option-S) |
| Pause or resume | ⌃⌥P |
| Stop | ⌃⌥. (Control-Option-period) |
| Speak the selected text | none until you set one |

You can change them in Settings → Shortcuts. The first three actions are also in the menu bar menu.

Speaking the selected text needs a permission, because freekoko presses "copy" for you in the other app. macOS asks for it the first time; allow freekoko under System Settings → Privacy & Security → Accessibility. Afterwards freekoko puts back the text or image that was on your clipboard, but extra data that some apps store beside it is lost. If you have copied a file, freekoko leaves it alone and tells you so instead of speaking.

## Voices

| Language | Voices | Voice model |
| --- | --- | --- |
| American English | 14 | Kokoro |
| British English | 4 | Kokoro |
| German | 74 | Kartoffel TinyVoca Nano |

A voice model is the trained software that turns text into speech. Both models come with the app.

Kokoro has voices for more languages. freekoko's code already lists some in Spanish, Italian and Brazilian Portuguese, but they are not part of the app.

## Privacy

- Your text and recordings stay on your Mac.
- freekoko makes no internet connections of its own after you install it. It collects no usage data and doesn't check for updates.
- Other programs on your Mac can ask freekoko to speak, through the [local API](#local-http-api). A web page open in your browser can also send it a request, but it can't read the answer, so it gets neither your text nor your recordings. Other computers can't reach freekoko.

## If something goes wrong

**"freekoko is damaged and can't be opened."** The app is fine. Do [step 3 of the installation](#install), then open it again.

**There is no freekoko window.** It lives in the menu bar at the top of the screen. Click its icon and choose **Open freekoko**.

**It says "Port in use".** Another program is using the connection number (port) that freekoko wants, normally 5002. Click **Change Port…**, enter another number such as 5003, then click **Restart Server Now**. To see which program it is, run `lsof -i :5002` in Terminal.

**Something else.** The **Logs** view shows the most recent messages. Older ones are in `~/Library/Logs/freekoko/`, in the file `freekoko-sidecar.log`.

**Starting over.** Quit freekoko, then run the lines below in Terminal. **They delete your settings and all recordings in History for good.**

```bash
rm -rf ~/Library/Application\ Support/freekoko
rm -rf ~/Library/Logs/freekoko
```

## Command line, links and API

This part is for people who want other programs to use freekoko.

The command line and the API need freekoko's server, a background program that makes the speech. It starts with the app; you can also start it from the menu bar menu.

### Command line

Install the `freekoko` command in Settings → Integrations. If the app shows you a line for your shell profile, add it, or your terminal won't find the command.

```bash
freekoko say "Hello from the terminal."
freekoko say -v af_heart -s 1.2 -o hello.wav "Hello."     # voice, speed, output file
echo "Guten Tag." | freekoko say -v kartoffel-nano:m10    # a German voice
freekoko voices                                           # also: models, status
```

One call takes up to 8000 characters. Speed goes from 0.5 to 2.

### Links

Links let Shortcuts, scripts and other apps start speech. They start the server if they have to.

```bash
open 'freekoko://speak?text=Hello%20world'
open 'freekoko://speak?text=Hello&voice=af_heart*0.6%2Bam_adam*0.4&speed=1.2'
open 'freekoko://toggle'    # pause or resume
open 'freekoko://stop'
```

Text and voice must be percent-encoded, so a space is `%20` and the `+` of a blend is `%2B`. A link can carry 8000 characters. For a German voice, write `voice=kartoffel-nano:m10`.

### Local HTTP API

The server listens on `http://127.0.0.1:5002`. Only programs on this Mac can reach it, and there is no password. That includes web pages open in a browser on this Mac: they can send requests but can't read the replies. You can change the port in Settings → Server.

```bash
curl -X POST http://localhost:5002/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from freekoko.","voice":"af_heart","speed":1.0}' \
  --output hello.wav
```

Voice blends, pauses and respellings work here too. The Pronunciation list in Settings does not apply to the API or the command line, so send your respellings along:

```bash
curl -X POST http://localhost:5002/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"The nginx server is up. [pause 0.8s] Bye.",
       "voice":"af_heart*0.6+am_adam*0.4",
       "pronunciations":[{"from":"nginx","to":"engine x"}]}' \
  --output blend.wav
```

For a German voice, add `"model":"kartoffel-nano"`. Without `model`, you get Kokoro.

| Method | Path | What it does |
| --- | --- | --- |
| `POST` | `/tts` | Returns a WAV file. Up to 8000 characters. |
| `POST` | `/tts/stream` | Sends raw audio piece by piece, for long text. The format is in [ARCHITECTURE.md](./.planning/ARCHITECTURE.md). |
| `POST` | `/tts/plan` | Returns the pieces a text is split into, with their positions. |
| `POST` | `/v1/audio/speech` | OpenAI-compatible speech. Up to 8000 characters. |
| `GET` | `/v1/models` | OpenAI-compatible model list. |
| `GET` | `/models` | Lists the models, their parameters and whether they are loaded. |
| `GET` | `/voices` | Lists Kokoro's voices (id, name, language, gender, quality). Only those with `"available": true` can speak. Add `?model=kokoro` or `?model=kartoffel-nano` for just the usable voices of one model. |
| `GET` | `/health` | Says whether the server is ready and how long it has been running. |

#### OpenAI-compatible clients

Programs made for OpenAI's speech service can use freekoko instead. Set their base URL to `http://127.0.0.1:5002/v1`. If they insist on an API key, enter anything.

```bash
curl http://127.0.0.1:5002/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"tts-1","voice":"nova","input":"Hello.","response_format":"flac"}' \
  --output hello.flac
```

- `model` can be `tts-1`, `kokoro` or `kartoffel-nano`.
- `voice` can be an OpenAI name or any freekoko voice.
- `response_format` can be `wav`, `flac`, `aac` or `pcm`.
- macOS can't write MP3. If you ask for `mp3`, which is also the default, you get **WAV** with the header `x-freekoko-format-fallback: mp3`.
- `opus` is an error.

## For developers

### How it works

freekoko is two programs. The Electron app is the window and the menu bar icon. It starts the *sidecar*, a Swift server that makes the speech, and talks to it over HTTP.

```
┌─────────────────────────────────────┐
│  Electron main process (TypeScript) │
│  tray • IPC • supervisor • history  │
│  shortcuts • links • import/export  │
├─────────────────────────────────────┤
│  Renderer: React + Vite + Zustand   │
│  Generate · Studio · Audiobook ·    │
│  History · Logs · Settings          │
└───────────────┬─────────────────────┘
                │ HTTP localhost:5002
┌───────────────▼─────────────────────┐
│  Swift sidecar (Hummingbird 2)      │
│  /tts · /v1 · /voices · /health     │
├─────────────────────────────────────┤
│  KokoroTTSEngine → KokoroSwift      │
│  → MLX Swift → Apple Silicon GPU    │
│  KartoffelEngine → Dizione          │
│  → ONNX Runtime → CPU               │
└─────────────────────────────────────┘
```

The full design is in [`.planning/ARCHITECTURE.md`](./.planning/ARCHITECTURE.md). Notes on each half are in [`freekoko-sidecar/NOTES.md`](./freekoko-sidecar/NOTES.md) and [`freekoko-app/NOTES.md`](./freekoko-app/NOTES.md).

```
freekoko/
├── freekoko-sidecar/     # Swift HTTP server (Hummingbird 2)
│   └── Packages/         # Dizione (German text), AudioExport, DocExtract
├── freekoko-app/         # Electron + React app
│   ├── electron/         # main process + preload
│   ├── src/              # renderer (React 19)
│   ├── shared/           # types used by both
│   ├── build/            # electron-builder resources (icon, entitlements, afterPack)
│   └── resources/        # tray icons, freekoko CLI
├── upstream-kokoro/      # vendored and patched Kokoro library
├── models/               # German model files (git-ignored, downloaded)
├── scripts/              # downloads and checksum lists
├── .github/workflows/    # ci.yml + release.yml
└── Makefile              # orchestration
```

### Build from source

You need an Apple Silicon Mac with macOS 15 or later, **Node.js 20+**, and **Xcode with Swift 6.2** (Xcode 26) including its Metal Toolchain. The Command Line Tools alone are not enough, because they lack `xcodebuild`.

```bash
git clone https://github.com/keyboardsamurai/freekoko.git
cd freekoko

make check-deps        # check Swift, Node.js, macOS and the chip
make download-models   # fetch both models (~390 MB, first time)
make dmg               # build the installer in freekoko-app/dist/
```

To work on the code, run `npm ci` in `freekoko-app` once, then `make dev`.

| Target | What it does |
| --- | --- |
| `make dev` | Runs the sidecar (debug build) and the Electron app in development mode |
| `make sidecar` | Release build of the sidecar, at `freekoko-sidecar/.build/arm64-apple-macosx/release/freekoko-sidecar` |
| `make app` | `npm ci`, then builds the Electron app |
| `make dmg` | Builds everything and the DMG. Stops early if a model is missing. |
| `make dmg-dir` | Like `dmg`, but only the unpacked `.app`, for a quick check |
| `make test` | Runs all tests |
| `make check-deps` | Checks the tools on your Mac |
| `make download-models` | Downloads both models and verifies their checksums |
| `make clean` | Removes build output, but not the models |

`make sidecar`, `make dev` and `make test` first download a pinned ONNX Runtime if it is missing. On a fresh clone, run `make onnxruntime` before you call `swift build` or `swift test` yourself.

If Xcode's Metal Toolchain is not installed, those three targets and plain `swift build` fail. `swift build --build-system native` and `swift test --build-system native` still work.

### Tests

```bash
make test                          # the sidecar, its three packages and the app
cd freekoko-sidecar && swift test  # sidecar only
cd freekoko-sidecar/Packages/AudioExport && swift test   # one package; also DocExtract, Dizione
cd freekoko-app && npm test        # app only
```

### Adding a Kokoro voice

1. Add the voice's id to the `VOICES` list in `upstream-kokoro/scripts/download-models.sh`.
2. If the voice is not in `Constants.availableVoices` yet, add it there with its id, name, language, gender and quality. The file is `upstream-kokoro/Shared/Constants.swift`.
3. Run `make download-models`. It puts the voice in `upstream-kokoro/Resources/voices/<id>.safetensors`.
4. Add the file's SHA-256 to `scripts/model-checksums.txt`, so that later downloads are verified.
5. Rebuild with `make dmg`. The server finds the voice when it starts.

### Pull request checklist

- [ ] `make test` passes
- [ ] `npm run typecheck` and `npm run lint` in `freekoko-app` are clean
- [ ] No new outbound network calls (freekoko is local-only)
- [ ] No new dependencies that require a signing certificate

### Making a release

Push a tag that starts with `v`. The [Release workflow](.github/workflows/release.yml) does the rest on a GitHub-hosted Apple Silicon runner:

```bash
git tag v1.0.0
git push origin v1.0.0
```

1. It restores the models from a cache, or runs `make download-models`.
2. It builds the sidecar with `make sidecar`.
3. It builds the app and packages the DMG with `npm run package:mac`.
4. It publishes the `.dmg` and a `.dmg.sha256` file as a GitHub Release.

No secrets are needed, because the app is unsigned; the default `GITHUB_TOKEN` is enough. To try the packaging locally, run `make dmg`.

Anyone can check a download against the checksum file. Put both files in the same folder and run:

```bash
shasum -a 256 -c freekoko-<version>-arm64.dmg.sha256
```

### Why is the app unsigned?

Apple only notarizes apps that use its *hardened runtime*, a set of restrictions that blocks code created while a program runs. MLX, the library that runs Kokoro on the graphics chip, creates such code. freekoko therefore turns the hardened runtime off, which rules out notarization. Notarization would also require a paid Apple Developer membership.

The price is the `xattr -cr` step at installation. It removes the `com.apple.quarantine` mark from the app and doesn't turn Gatekeeper off for anything else. Details are in [ARCHITECTURE.md](./.planning/ARCHITECTURE.md), section 7, risk R2.

## Credits

- **[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)**, the English voice model, by hexgrad. Apache 2.0
- **[Kartoffel-TinyVoca-Nano](https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano)**, the German voice model, by Sebastian Bodza. CC BY 4.0
- **[kokoro-voice](https://github.com/keyboardsamurai/kokoro-voice)** by keyboardsamurai: KokoroSwift, the Swift code that runs Kokoro, and the voice list. MIT
- **[MLX Swift](https://github.com/ml-explore/mlx-swift)** by Apple. MIT
- **[dizione](https://github.com/n4ze3m/dizione)** and **[tiny-voca](https://github.com/n4ze3m/tiny-voca)** by n4ze3m, for German pronunciation. Apache 2.0
- **[ONNX Runtime](https://github.com/microsoft/onnxruntime)** by Microsoft. MIT

## License

freekoko is released under the MIT license; see [LICENSE](./LICENSE). The German voice model keeps its own license, CC BY 4.0. All third-party notices are in [NOTICE.md](./NOTICE.md).
