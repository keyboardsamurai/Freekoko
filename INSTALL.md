# Installing freekoko

freekoko makes your Mac read text aloud. You install it by dragging it to
Applications and then telling macOS, once, that you trust it.

> [!NOTE]
> This page describes the current state of the project. The newest
> download, version 0.1.0, is older: it has English voices only, and its
> window doesn't open by itself. Click the freekoko icon in the menu bar
> and choose **Open freekoko**.

## System requirements

| Requirement    | Value                                      |
| -------------- | ------------------------------------------ |
| Operating sys. | **macOS 15 Sequoia** or later              |
| Architecture   | **Apple Silicon** (M1, M2, M3, M4)         |
| Disk space     | ~750 MB (app bundle + model weights)       |
| Memory         | 4 GB free at inference time                |
| Internet       | Only for the initial download (~480 MB)    |

Intel Macs are not supported. The Kokoro TTS engine uses MLX, which is
Apple-Silicon-only. The app will show a clear error dialog and quit on
unsupported hardware.

## Install

1. Download `freekoko-<version>-arm64.dmg` from the
   [Releases page](https://github.com/keyboardsamurai/freekoko/releases).
2. Open the DMG. A Finder window appears showing the app and a shortcut
   to your Applications folder.
3. Drag **freekoko** onto **Applications**.
4. Eject the DMG (right-click the mounted volume > Eject, or drag it to
   the Bin).

If you open freekoko now, macOS says that *"freekoko is damaged and
can't be opened"*. Nothing is broken; step 5 fixes it.

### 5. Tell macOS that you trust the app

You do this once for each version you install.

1. Open **Terminal**, an app that comes with every Mac: press ⌘ Space,
   type `Terminal` and press Return.
2. Paste this line and press Return. If it works, it prints nothing.

   ```bash
   xattr -cr /Applications/freekoko.app
   ```

Then open freekoko from the Applications folder. Its window opens, and
its icon appears in the menu bar.

**Why is this needed?** Apple checks apps whose makers have registered
with it, and freekoko is not one of them. macOS marks every download and
refuses to open a marked app that Apple hasn't checked. The line above
removes the mark from freekoko only; the protection stays on for
everything else. The technical reason: the software that runs the English
voices (MLX) creates program code while it runs, which Apple's check does
not allow.

## First run

- The menu bar icon is faint for a few seconds while the server starts.
- It turns solid once the 18 English voices have loaded. **Speech server**
  at the bottom left of the window then says **Running**. The German model
  loads in the background right after that.
- Closing the window leaves freekoko running in the menu bar. To open the
  window again, click the menu bar icon > **Open freekoko**.
- In **Generate**, type text, pick a voice and click **Generate**. The
  audio plays in the window.

You now have a local HTTP API on `localhost:5002` too:

```bash
curl -X POST http://localhost:5002/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from freekoko.","voice":"af_heart","speed":1.0}' \
  --output hello.wav
open hello.wav
```

### Optional extras

- **Shortcuts.** ⌃⇧⌘S speaks the clipboard in a new installation; an update keeps
  the shortcuts you had. Change them in Settings → Shortcuts.
- **Speak Selection** has no shortcut until you set one. It needs a permission:
  System Settings → Privacy & Security → **Accessibility** → turn on freekoko.
  freekoko asks for it the first time you use the feature.
- **`freekoko` command.** Settings → Advanced → **Install**. Move the app to
  Applications first; the command is a link into the app.
- **`freekoko://` links** work once the installed app has been opened. They are
  not registered when you run from source.

None of these needs a further download.

## Troubleshooting

### "freekoko is damaged and can't be opened."

You skipped step 5. Run:

```bash
xattr -cr /Applications/freekoko.app
```

If that fails with "Operation not permitted", you're on a corporate-
managed Mac with Gatekeeper locked down. Your admin will need to grant
an exception, or run freekoko from source (`git clone`, `make dev`).

### Menu bar icon is crossed out: the server is not running

The window says what is wrong. The **Logs** view has the details. Common
causes:

| Entry in Logs          | Fix                                                              |
| ---------------------- | ---------------------------------------------------------------- |
| `port_in_use`          | Another app has the port. Click **Use Another Port**.            |
| `binary_not_found`     | Part of the app is missing. Install the DMG again.               |
| `model_load_failed`    | The voice model is missing or damaged. Install the DMG again.    |
| `health_probe_timeout` | The server wasn't ready within 30 seconds. Click **Try Again**.  |
| `server_gave_up`       | The server kept quitting. Click **Restart Server**; the entries above this one say more. |

To see who's on port 5002:

```bash
lsof -i :5002
```

### Audio generation fails

The **Logs** view shows only the most recent lines. The file
`~/Library/Logs/freekoko/freekoko-sidecar.log` goes back further;
**Show in Finder** in Logs leads to it.

### Checking the sidecar directly

The sidecar binary lives inside the .app:

```bash
/Applications/freekoko.app/Contents/Resources/sidecar/freekoko-sidecar --help
```

### Completely reset the app

This deletes your settings, your Studio script and all recordings in History.
Audio you saved in `~/Music/freekoko` stays. If you once saved files into
`~/Library/Application Support/freekoko` yourself, move them out first.

```bash
# 1. Quit freekoko (tray menu > Quit).
# 2. Remove the app.
rm -rf /Applications/freekoko.app

# 3. Remove app data (settings, history, logs).
rm -rf ~/Library/Application\ Support/freekoko
rm -rf ~/Library/Logs/freekoko
rm -rf ~/Library/Preferences/app.freekoko.plist
```

## Uninstall

Drag `freekoko.app` from `/Applications` to the Bin. Optionally also
delete:

```bash
rm -rf ~/Library/Application\ Support/freekoko
rm -rf ~/Library/Logs/freekoko
rm -f  ~/Library/Preferences/app.freekoko.plist
```

If you installed the `freekoko` command, delete its link too: `which freekoko`
shows where it is.

## Updating

freekoko does not auto-update. When a new version is announced on the
[Releases page](https://github.com/keyboardsamurai/freekoko/releases),
download the new DMG and drag over the existing app. Your history and
settings are preserved.

## Privacy posture

- **No telemetry.** The app makes no outbound network requests after
  install. Verify with Little Snitch / Lulu if you're curious.
- **Local only.** The HTTP API binds to `127.0.0.1`, so other computers
  can't reach it. It refuses requests from websites open in your browser.
- **No license server.** freekoko is MIT-licensed. No kill switch, no
  expiry, no "call home" check.
- **Model weights are on disk.** They don't leave your machine.
