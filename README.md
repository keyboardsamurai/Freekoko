<img src="./screens/icon.png" width="96" alt="">

# freekoko

**Open-source TTS desktop app for macOS, with Kokoro and a German voice model.** Zero setup, zero telemetry, zero license gating.

A local HTTP API at `localhost:5002` + a menubar GUI, wrapped around the [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) neural TTS model running natively on Apple Silicon via MLX. German speech comes from [Kartoffel-TinyVoca-Nano](https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano), running on the CPU via ONNX Runtime.

freekoko is MIT-licensed: no trial gate, no paid tier, no license server. It builds on [keyboardsamurai/kokoro-voice](https://github.com/keyboardsamurai/kokoro-voice) (the Swift/MLX inference core) and adds an HTTP sidecar + Electron UI on top.

![freekoko Generate view — Moby Dick opening queued for speech](./screens/generate.png)

---

## Requirements

- **macOS 15.0 Sequoia or later** (MLX Swift requirement)
- **Apple Silicon** (M1 / M2 / M3 / M4) — Intel Macs are not supported
- **Node.js 20+** (for building the Electron app)
- **Xcode** (for the Swift sidecar; the Command Line Tools alone lack `xcodebuild`, which `scripts/fetch-onnxruntime.sh` needs)

## Releases

End-user install? See **[INSTALL.md](./INSTALL.md)** for the one-click flow.

Short version:

1. Download `freekoko-<version>-arm64.dmg` from the [Releases page](https://github.com/keyboardsamurai/freekoko/releases).
2. Drag **freekoko.app** into `/Applications`.
3. Clear the quarantine bit once (freekoko is **intentionally unsigned** — see [Why unsigned?](#why-unsigned)):

   ```bash
   xattr -cr /Applications/freekoko.app
   ```
4. Launch from Spotlight. Menu bar icon appears — open the app, generate speech.

Each release ships with a SHA-256 checksum file next to the DMG so you can verify your download before opening:

```bash
shasum -a 256 -c freekoko-1.0.0-arm64.dmg.sha256
```

## Build from source

```bash
git clone https://github.com/keyboardsamurai/freekoko.git
cd freekoko

make check-deps        # verify Swift + Node.js + macOS + arm64
make download-models   # fetch both models (~390 MB, first time)
make dev               # run sidecar + Electron in dev mode
make dmg               # produce distributable .dmg in freekoko-app/dist/
```

`make sidecar`, `make dev` and `make test` first run `scripts/fetch-onnxruntime.sh`,
which downloads the pinned static ONNX Runtime once. Run it yourself before
calling `swift build` or `swift test` directly on a fresh clone.

Build targets:

| Target              | What it does                                                                  |
| ------------------- | ----------------------------------------------------------------------------- |
| `make sidecar`      | Swift release build (arm64). Output: `freekoko-sidecar/.build/arm64-apple-macosx/release/freekoko-sidecar` |
| `make app`          | `npm ci && electron-vite build`                                                |
| `make dmg`          | Full DMG build via electron-builder. Fails fast if model weights are missing. |
| `make dmg-dir`      | Unpacked `.app` only (smoke test; skips DMG staging)                          |
| `make test`         | Swift `swift test` + Electron `npm test`                                      |
| `make check-deps`   | Verify host toolchain                                                          |
| `make download-models` | Wraps `scripts/download-models.sh` (checksum-verified)                      |
| `make clean`        | Remove build artifacts (not models)                                            |

## Building a release

Releases are fully automated. Push a git tag matching `v*` and the
[Release workflow](.github/workflows/release.yml) runs on an
Apple-Silicon GitHub-hosted runner:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow:

1. Caches the model weights by the hash of `scripts/model-checksums*.txt`.
2. Runs `make download-models` if cache missed.
3. Runs `make sidecar` (Swift release build).
4. Runs `npm run package:mac` (electron-builder → DMG + afterPack hook).
5. Uploads the `.dmg` and `.dmg.sha256` as a GitHub Release artifact.

**No secrets are required.** freekoko ships unsigned and is not
notarized, so there is no `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD`
/ signing certificate flow. The default `GITHUB_TOKEN` is enough.

A manual dry run locally:

```bash
make download-models   # once
make dmg               # full end-to-end build, ~3-5 min
open freekoko-app/dist/*.dmg
```

## Why unsigned?

MLX compiles GPU kernels at runtime. The macOS hardened runtime (a
prerequisite for notarization) blocks JIT in third-party unsigned
binaries. The only way to ship MLX-powered code *and* comply with
hardened runtime is to join Apple's Developer Program and pay for a
notarization service — which defeats the "MIT, no strings attached"
positioning. So freekoko ships with the minimum entitlements MLX needs
and accepts the Gatekeeper-bypass friction. See
[`.planning/ARCHITECTURE.md`](./.planning/ARCHITECTURE.md) §7 R2 for the
full trade-off.

The `xattr -cr` command is the documented, supported way to accept an
unsigned app. It removes the `com.apple.quarantine` extended attribute
Gatekeeper placed on the DMG-extracted bundle. It does not disable
Gatekeeper system-wide.

## Usage

### Menubar GUI

Click the freekoko icon in the menu bar → **Open freekoko** → type, pick
a voice, click Generate.

- **Read along.** While audio plays, the current sentence is marked. Click a
  sentence to jump to it; this works once the audio is fully generated. The marks
  are estimated within longer passages.
- **Pauses.** Write `[pause 0.8s]` or `[pause 500ms]` in the text (0.1 to 10 s).
- **Pronunciation.** Settings → Pronunciation holds your respellings, such as
  `nginx` → `engine x`. They apply to everything the app speaks, not to the CLI
  or the HTTP API.
- **Voice blends.** **New Blend…** in the voice picker mixes 2 to 4 Kokoro voices.
- **Save As…** in History writes WAV, M4A, FLAC, or SRT/VTT subtitles. Recordings
  made with older versions have no subtitles.

### Speak from anywhere

| Action | Default shortcut |
| ------ | ---------------- |
| Speak the clipboard | ⌃⌥S |
| Pause or resume | ⌃⌥P |
| Stop | ⌃⌥. |
| Speak the selected text | none |

Change them in Settings → Shortcuts. The first three are also in the menu bar
menu. The window stays closed, and the server starts if it has to.

Speaking the selection needs the macOS Accessibility permission. freekoko copies
the selection and then restores the text or image that was on your clipboard; extra
data that some apps store beside it is lost. If a file is on the clipboard, it does
nothing and says so.

### Links

```bash
open 'freekoko://speak?text=Hello%20world'
open 'freekoko://speak?text=Hello&voice=af_heart*0.6%2Bam_adam*0.4&speed=1.2'
open 'freekoko://toggle'
open 'freekoko://stop'
```

Text and voice must be percent-encoded; write the `+` of a blend as `%2B`. A link
can carry 8000 characters. For a German voice, write `voice=kartoffel-nano:m10`.

### Command line

Install the `freekoko` command in Settings → Integrations. If it lands in
`~/.local/bin`, add that directory to your `PATH`.

```bash
freekoko say "Hello from the terminal."
freekoko say -v af_heart -s 1.2 -o hello.wav "Hello."
echo "Guten Tag." | freekoko say -v kartoffel-nano:m10
freekoko voices        # also: models, status
```

The server must be running. One call takes up to 8000 characters.

### Studio

Studio turns a script into speech with several voices. Paste lines such as
`Anna: Hello.`, then give each speaker a voice. **Generate All** makes only the
blocks that changed; **Play All** plays the script; **Export…** writes one WAV, M4A
or FLAC file. The blocks are also recordings in History, which keeps the newest 500.

### Audiobooks

In Audiobook, add text files or use **Import Book…** for EPUB, PDF, DOCX, DOC, RTF,
ODT, HTML, Markdown and text. Rename or remove chapters, then choose separate WAV
files or **One M4B** with chapters, title, author and cover. If a job stops, start it
again with the same folder: finished chapters are kept.

Not supported: scanned PDFs (there is no OCR) and EPUBs with DRM.

### Local HTTP API

Once the server is running (started automatically or via the tray menu):

```bash
curl -X POST http://localhost:5002/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from freekoko.","voice":"af_heart","speed":1.0}' \
  --output hello.wav
```

Voice blends, pauses and respellings work here too:

```bash
curl -X POST http://localhost:5002/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"The nginx server is up. [pause 0.8s] Bye.",
       "voice":"af_heart*0.6+am_adam*0.4",
       "pronunciations":[{"from":"nginx","to":"engine x"}]}' \
  --output blend.wav
```

Endpoints:

| Method | Path       | Description                                                  |
| ------ | ---------- | ------------------------------------------------------------ |
| `POST` | `/tts`     | Generate WAV audio from text (up to 8000 characters)         |
| `POST` | `/tts/stream` | Raw audio chunk by chunk, for long text                   |
| `POST` | `/tts/plan` | The chunks a text is split into, with their positions       |
| `POST` | `/v1/audio/speech` | OpenAI-compatible speech                             |
| `GET`  | `/v1/models` | OpenAI-compatible model list                               |
| `GET`  | `/models`  | List models with their parameters and load state             |
| `GET`  | `/voices`  | List available voices (id, name, language, gender, quality)  |
| `GET`  | `/health`  | Server readiness + uptime                                    |

No authentication. Local-only binding (`127.0.0.1`). Port is configurable in Settings.

#### OpenAI-compatible clients

Set the client's base URL to `http://127.0.0.1:5002/v1`. If it insists on an API
key, enter anything.

```bash
curl http://127.0.0.1:5002/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"tts-1","voice":"nova","input":"Hello.","response_format":"flac"}' \
  --output hello.flac
```

`response_format` can be `wav`, `flac`, `aac` or `pcm`. macOS has no MP3 encoder, so
`mp3`, which is also OpenAI's default, returns **WAV** with the header
`x-freekoko-format-fallback: mp3`. `opus` is an error. `model` can be `tts-1`,
`kokoro` or `kartoffel-nano`; `voice` can be an OpenAI name or any freekoko voice.

## Voices

Kokoro: 36 voices across 5 languages (American/British English, Spanish,
Italian, Brazilian Portuguese). See
`upstream-kokoro/Shared/Constants.swift` for the full catalog.

Kartoffel-TinyVoca-Nano: 74 German voices.

## Architecture

```
┌─────────────────────────────────────┐
│  Electron main process (TypeScript) │
│  tray • IPC • supervisor • history  │
│  shortcuts • links • import/export  │
├─────────────────────────────────────┤
│  Renderer: React + Vite + Zustand  │
│  Generate · Studio · Audiobook ·    │
│  History · Logs · Settings          │
└───────────────┬─────────────────────┘
                │ HTTP localhost:5002
┌───────────────▼─────────────────────┐
│  Swift sidecar (Hummingbird 2)      │
│  /tts · /v1 · /voices · /health     │
├─────────────────────────────────────┤
│  KokoroEngine (actor) → KokoroSwift │
│  → MLX Swift → Apple Silicon GPU    │
│  KartoffelEngine (actor) → Dizione  │
│  → ONNX Runtime → CPU               │
└─────────────────────────────────────┘
```

Full design: [`.planning/ARCHITECTURE.md`](./.planning/ARCHITECTURE.md)

## Privacy

- Fully offline. No telemetry. No network calls after install.
- Model weights and voice embeddings live on-disk only.
- No license server, no trial timer, no watermark.

## Contributing

### Code layout

```
freekoko/
├── freekoko-sidecar/     # Swift HTTP server (Hummingbird 2)
├── freekoko-app/         # Electron + React app
│   ├── electron/         # main process + preload
│   ├── src/              # renderer (React 19)
│   ├── build/            # electron-builder resources (icon, entitlements, afterPack)
│   └── resources/        # tray icons, freekoko CLI
├── upstream-kokoro/      # vendored KokoroSwift inference library
├── models/               # Kartoffel model files (git-ignored, downloaded)
├── scripts/              # download-models.sh, fetch-onnxruntime.sh, model-checksums*.txt
├── .github/workflows/    # ci.yml + release.yml
└── Makefile              # orchestration
```

### Running tests

```bash
make test                          # both projects
cd freekoko-sidecar && swift test  # Swift unit tests only (needs fetch-onnxruntime.sh once)
cd freekoko-app && npm test        # TypeScript/React tests only

# The Swift packages have their own tests, which make test does not run
cd freekoko-sidecar/Packages/AudioExport && swift test   # also DocExtract, Dizione
```

### Adding a voice

Kokoro voices come from
[keyboardsamurai/kokoro-voice](https://github.com/keyboardsamurai/kokoro-voice)'s
`Shared/Constants.swift`. To add one:

1. Extend `Constants.availableVoices` upstream with the voice's id,
   language prefix, gender, and quality.
2. Add the `.safetensors` embedding to
   `upstream-kokoro/Resources/voices/<id>.safetensors`.
3. Re-run `make download-models` on freekoko's side, which re-verifies
   the checksum manifest.
4. Rebuild (`make dmg`). The GET `/voices` endpoint picks up the new
   voice at sidecar startup automatically.

### Pull request checklist

- [ ] `make test` passes
- [ ] `cd freekoko-app && npm run typecheck` clean
- [ ] No new outbound network calls (freekoko is local-only)
- [ ] No new dependencies that require a signing certificate

## Troubleshooting

### "freekoko is damaged and can't be opened."

Run the Gatekeeper bypass:

```bash
xattr -cr /Applications/freekoko.app
```

Alternatively, right-click the app in Applications → **Open** → **Open
Anyway**.

### Sidecar won't start / port 5002 already in use

```bash
lsof -i :5002
```

Change the port in the app's Settings tab and restart the server (tray
menu → Restart Server).

### Logs

- In-app: **Logs** tab (last 1000 lines, live)
- On disk: `~/Library/Logs/freekoko/sidecar-YYYY-MM-DD.log`

### Clean reinstall

```bash
rm -rf ~/Library/Application\ Support/freekoko
rm -rf ~/Library/Logs/freekoko
```

Full uninstall instructions are in [`INSTALL.md`](./INSTALL.md).

## Credits

- **Kokoro TTS** by [hexgrad](https://huggingface.co/hexgrad) — Apache 2.0
- **KokoroSwift** (MLX port) + voice catalog by the upstream [keyboardsamurai/kokoro-voice](https://github.com/keyboardsamurai/kokoro-voice) project
- **MLX Swift** by Apple
- **Kartoffel-TinyVoca-Nano** (German TTS model) by [Sebastian Bodza](https://huggingface.co/SebastianBodza) — CC BY 4.0
- **dizione** and **tiny-voca** by [n4ze3m](https://github.com/n4ze3m) — Apache 2.0
- **ONNX Runtime** by Microsoft — MIT

## License

MIT — see [LICENSE](./LICENSE). Third-party component notices live in [NOTICE.md](./NOTICE.md).
