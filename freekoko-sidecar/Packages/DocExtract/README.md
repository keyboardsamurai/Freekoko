# DocExtract

Reads an EPUB or PDF and returns its text as chapters. It uses PDFKit, `XMLDocument` and ZIPFoundation, the only dependency (0.9.20, the version the sidecar already resolves).

```bash
swift build && swift test   # the tests build their own EPUBs and PDFs
```

## Public API

```swift
import DocExtract

let code = DocExtract.runExtractCommand(arguments: ["/abs/book.epub"])   // prints JSON, returns the exit code
```

It is made for a process that exits afterwards: when a limit is hit, the working thread is abandoned, not stopped.

## `freekoko-sidecar extract <file.pdf|file.epub>`

stdout has one JSON object. `title`, `author` and `language` may be `null`; paragraphs are separated by a blank line.

```json
{ "format": "epub", "title": "…", "author": "…", "language": "en",
  "chapters": [ { "title": "Chapter 1", "text": "First paragraph.\n\nSecond." } ] }
```

`missingSections` is there only when a section of an EPUB's reading order is not in the file: `["OEBPS/ch3.xhtml"]`, paths from the archive's root, or the `idref` when the manifest has no such entry. Those sections are skipped. A missing cover or contents page is not listed.

A failure is `{"error","message"}`. Exit codes: 0 success, 1 failure, 2 wrong usage (`usage`).

| `error` | When |
|---|---|
| `unsupported_format` | Neither PDF nor EPUB |
| `file_not_found` | No such file |
| `encrypted` | Password or DRM |
| `no_text` | No text, such as a scanned PDF |
| `parse_failed` | Damaged file (a wrong checksum included), no readable section left, or markup nested too deeply |
| `too_large` | A limit below was exceeded, time and memory included |

## How chapters are found

- **EPUB**: spine order, titles from the EPUB 3 navigation or the NCX. A section without an entry joins the chapter before it. Without a table of contents, headings start chapters. Footnotes are dropped, as are `linear="no"` sections that the table of contents does not list.
- **PDF**: top-level outline entries, else headings on the first line of a page, else one chapter. Hyphenated words are joined; page numbers and repeated headers and footers are removed. PDFKit gives no paragraph marks, so a page usually becomes one long paragraph; a line further down that reads like a heading keeps a paragraph of its own but starts no chapter. Multi-column pages have not been checked.

## Limits

Files are untrusted. Exceeding a limit fails with `too_large`; the text is never cut short. The values are in `Limits` (`DocExtract.swift`).

| | Limit |
|---|---|
| PDF pages, EPUB sections | 10,000 each |
| ZIP entries | 50,000 |
| Unpacked size | 10 MB per entry, 200 MB in total |
| ZIP names and extra fields | 200 MB in total |
| Text | 5 million UTF-16 units |
| Time | 30 s (the app kills the process after 60 s) |
| Memory | 3 GB, compressed and swapped memory included |

- ZIP entries are read into memory; nothing is written to disk. XML never loads external entities.
- `SafeXML` is a small Objective-C target around `NSXMLDocument`, which can return an error object that is already freed and crash Swift.
