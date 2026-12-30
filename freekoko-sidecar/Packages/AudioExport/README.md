# AudioExport

Joins WAV files into one M4B, M4A, FLAC or WAV file, and encodes PCM for the HTTP API. It uses AVFoundation, AudioToolbox and ImageIO and has no dependencies.

```bash
swift build && swift test
```

## Public API

```swift
import AudioExport

let code = AudioExport.runEncodeCommand()   // `freekoko-sidecar encode`: stdin → stdout, returns the exit code
let data = try AudioExport.encode(samples: pcm, sampleRate: 24000, format: .flac)   // or .aacADTS
```

Both calls block their thread. `encode` goes through a temporary file in a directory only the owner can open, and deletes both.

## `freekoko-sidecar encode`

The manifest is one JSON object on stdin:

```json
{ "output": "/abs/book.m4b", "format": "m4b", "bitrate": 64000, "gapMs": 0,
  "title": "…", "author": "…", "cover": "/abs/cover.jpg", "language": "en",
  "inputs": [ { "path": "/abs/1.wav", "title": "Chapter 1" } ] }
```

- Only `output`, `format` (`m4b`, `m4a`, `flac`, `wav`) and `inputs` are required.
- `gapMs`: silence between inputs, 0 to 5000.
- In an M4B, every input with a `title` starts a chapter. If the first has none, a chapter named after the book starts at 0.
- `title`, `author` and `cover` reach only M4A and M4B. A cover that is neither JPEG nor PNG is converted to JPEG.
- `language` (BCP 47) tags the audio and chapter tracks. Default for chapters: the first preferred system language.

stdout has one JSON object per line: progress, counted in finished inputs, then the result.

```json
{"event":"progress","done":3,"total":12}
{"ok":true,"output":"/abs/book.m4b","durationMs":61500,"bytes":512000,"chapters":[{"title":"Chapter 1","startMs":0}]}
```

A failure is one line `{"error","message"}`. Exit codes: 0 success, 1 failure, 2 invalid manifest.

| `error` | When |
|---|---|
| `invalid_manifest` | Bad JSON or value, a path with a NUL character, or `output` is one of the inputs |
| `input_not_found`, `input_unreadable` | Missing; or empty, not mono, not audio, or a sample rate outside 1 Hz to 1 MHz |
| `cover_unreadable` | Missing, not an image, or over 500 million pixels in a format that must be converted |
| `mixed_sample_rates` | The inputs differ in sample rate |
| `encode_failed` | Anything else, cancellation included |

## Guarantees and limits

- The file is written as `.<uuid>.partial` beside `output`, read back, then renamed. An existing `output` is replaced only by a complete file.
- SIGTERM, SIGINT and SIGHUP remove the partial file; so does a parent that goes away. SIGKILL leaves it.
- Input: mono WAV, 16-bit or float. FLAC and WAV output is 16-bit.
- AAC at 24 kHz mono goes up to 64 kbps (the default); `bitrate` snaps to the nearest rate the encoder has.
- No MP3 (macOS has no encoder) and no Opus.
- Chapters are read back through AVFoundation in the tests. Apple Books has not been checked.
