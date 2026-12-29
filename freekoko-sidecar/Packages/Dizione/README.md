# Dizione

Swift port of the German text frontend of Kartoffel-TinyVoca-Nano: text in, token ids and a parallel stress array out. The reference is Python (`src/dizione/` and `src/tiny_voca/text.py` in the model repo at commit `fe5ae11e83c24ca3f5fd30f23a6337f861838108`). The port is correct when it has **zero differences** against the golden fixtures.

The port is complete. Status of the gates (2026-12-29), all without tolerance:

| Gate | Compared | Different |
|---|---:|---:|
| `normalize.jsonl` | 4,214 texts | 0 |
| `neural.jsonl` | 13,380 words | 0 |
| `words.jsonl`: phones in first, middle and last position, and the lookup path | 8,399 words | 0 |
| `full.jsonl`: `ids`, `stress` and errors | 4,214 texts | 0 |
| Random texts through the public API: changed and shuffled corpus sentences, generated compounds and suffixed words, normaliser fragments. One-time check, not in the repository. | 30,000 texts | 0 |

```bash
swift build && swift test
DIZIONE_ASSETS_DIR=/path/to/dizione swift test   # default: <repo>/models/kartoffel-nano/dizione
```

The runtime tables (`built/`, `data/`) are git-ignored. Gate each test that needs them with `@Test(.enabled(if: Assets.directory != nil))`.

All `file:line` references below are to the Python at the pinned commit. Paths without a directory are in `src/dizione/`.

## Public API

```swift
import Dizione

let dizione = try Dizione(assetsURL: directory)   // the directory that holds built/ and data/
do {
    let (ids, stress) = try dizione.phonemize("Um 8:05 Uhr geht's los.")   // [Int64], [Int64]
} catch Dizione.PhonemizeError.nothingToPronounce {
    // nothing but punctuation, emoji or foreign script
}
```

- Create one `Dizione` and keep it. It is `Sendable` and immutable, so actors and concurrent tasks can share it.
- `phonemize` throws only `Dizione.PhonemizeError`: `emptyText` (`ValueError` in the reference), `nothingToPronounce` (`NothingToPronounce`), or `unknownMonth` (`KeyError`, a bug of the reference; see "Case-insensitive matching").
- `Symbols` has the inventory (`all`, `id(of:)`) and the ids `pad`, `bos`, `eos`, `space` and `unknown`.
- The length of the result is not limited, but the acoustic model takes at most 512 tokens. To split a longer sequence, cut after an id in `Symbols.punctuationIDs`, or at a `Symbols.space` if there is none, and drop that space. Cut `stress` at the same place. Each part needs its own `bos` and `eos` with stress 0, and at least one id above `punctuationIDs`.

Measured in a release build on the development Mac, with the files already in the disk cache: 20 ms for `init`, 0.35 ms per fixture text, 12 MB resident after `init` (8 MB more than before; the lexicon stays on disk).

## Input limits

`phonemize` takes untrusted text. These limits keep its time linear in the length of the text. They are far above anything in real text, and up to each limit the output is that of the reference. They are constants in `Normalizer.swift`.

| Limit | Beyond it |
|---|---|
| 30 combining marks in a row | The further marks are dropped before NFC. |
| 1,000 digits in one number, not counting single dots between them | The digits are read one by one, leading zeros included. Dots in the number are dropped, and a currency, unit or decimal part after it is read on its own. The reference fails above 4,300 digits. |
| 250 letters in one word, or in one part of a hyphenated word | The word is cut every 250 letters, and each piece is looked up as a word of its own. |

- White space needs no limit: a longer run is reduced to two spaces after the tag pass, which no later pass can tell apart.
- The patterns of `Normalizer` must not start again at every position of a long run. `numberStart` and the second alternative of `domain` are there for that and do not change any match.
- The total length is not limited; the caller has to do that. Most text takes less than 1 second per 100 KB in a release build. The exception is text made of unknown words, because the fallback model costs about 50 µs per letter: 100 KB of them take about 5 seconds.

## Pipeline

`tiny_voca/text.py:232 phonemize(text)` does this:

1. Raise `ValueError` if the text is empty after `strip()` (`tiny_voca/text.py:233`).
2. `engine.py:112 pieces` calls `normalize.py:442 clauses`, which calls `normalize.py:219 normalize`, scans the result into punctuation marks and lists of `(kind, token)`, and classifies each word (`normalize.py:481`).
3. Look up each token (next section).
4. `sentence.py:16 apply` puts the stressed form on a clause-final "uf" function word.
5. `tiny_voca/text.py:204 tokenize` frames the ids with `<bos>` and `<eos>` and raises `NothingToPronounce` when there is no phone.

`tiny_voca/text.py` also contains an espeak frontend, with its own `normalize_text`, `chunks`, `FALLBACK` and `canonical`. The model does not use it. Do not port it. `canonical` never changes a dizione phone, because `convert.py:117` and `g2p.py:103` only let inventory phones through.

## Lookup order for one token

From `engine.py:120-137` and `engine.py:91-110`. User overrides (`engine.py:53-65`) are unused by the app and are left out. `w` is the lower-cased token.

| # | Path in `words.jsonl` | Condition | Result |
|---|---|---|---|
| 1 | `spell` | kind is `spell` and `w` is not in `exceptions.txt` | letter names joined, then `settle_stress` |
| 2 | `case` | token is **not the first of its clause** and its exact spelling is in `case_lexicon.tsv` | that entry; this beats `exceptions.txt` |
| 3 | `exception` | `w` in `exceptions.txt` | that entry |
| 4 | `function` | `w` in `function_words.txt` | weak form, or the final form if it is the last unit of the clause |
| 5 | `lexicon` | `w` in `lexicon.tsv` | that entry |
| 6 | `compound`, `suffix` | `morphology.derive(w)` succeeds | see below |
| 7 | `contraction` | `w` ends in `'s` and the part before it is known or derivable | base plus `s` |
| 8 | `neural` | the model returns at least one phone | model output |
| 9 | (`letters`) | the model returns nothing | letter names |

- Results of steps 5 to 9 go through `settle_stress` (`convert.py:197`): stress on a consonant is cleared, and every primary stress after the first becomes secondary. This is why 44 words have different phones in `neural.jsonl` and `words.jsonl`.
- Step 9 never happened for any word the generator tried. No fixture covers it.
- `derive` (`morphology.py:104`) tries, in order: compound split if the word has 7 or more letters, suffixes in table order, compound split if it has 6 or more letters.
- `derive` looks stems up with `known` (`engine.py:71`): exceptions, then lexicon. It does **not** see function words or case entries. Compound parts also need 3 or more letters (`engine.py:79`).
- `is_word` (`engine.py:67`), which the normaliser uses, **does** include function words.

## Porting map

| Python | Lines | What it does | Swift file |
|---|---:|---|---|
| `symbols.py` | 77 | 73 symbols, `tokenize` | `Symbols.swift`; `tokenize` in `Dizione.swift` |
| `tables.py` | 79 | Parses `data/*.txt` | `Tables.swift` |
| `convert.py` | 204 | Only `from_text` (111) and `settle_stress` (197) run at runtime. `parse_ipa_de` and its tables built the lexicon; skip them. | `Tables.swift` (`Phone.parse`, `settlingStress`) |
| `built/lexicon.tsv` | 699,944 | Word to phones; loaded as a dict at `engine.py:40` | `Lexicon.swift` (memory-mapped, binary search) |
| `g2p.py` | 106 | Fallback model and CTC decode | `NeuralG2P.swift`, `NumpyArchive.swift` |
| `normalize.py` | 507 | Numbers, regex passes, clause scanner, word classifier | `GermanNumbers.swift` (lines 114-195), `Normalizer.swift` (rest), `PythonRegex.swift` (`re` semantics) |
| `morphology.py` | 182 | Suffixes and compound splitting | `Morphology.swift` |
| `sentence.py` | 38 | Clause-final forms. `attach` is never set, so `groups` only drops empty units. | `Phonemizer.swift` |
| `engine.py` | 157 | Lookup order | `Phonemizer.swift` |
| `__init__.py` | 26 | Module-level default instance | none |
| `tiny_voca/text.py` | 244 | Lines 204-240 only | `Dizione.swift` |
| `align.py`, `homographs.py`, `__main__.py` | 395 | Training and leftovers | none |

`tables.phrases`, `tables.names` and the `"raw"` token kind (`normalize.py:448`) are never used at runtime. The `when` column of `abbreviations.txt` has no effect: both branches return the expansion (`normalize.py:423-426`).

## Internal API

Everything here is internal except `Symbols`, `Sendable` and immutable. `directory` is the assets directory that holds `data/` and `built/`; only `NeuralG2P` takes `built/` itself.

```swift
let tables = try Tables(directory: directory)
let lexicon = try Lexicon(contentsOf: directory.appending(path: "built/lexicon.tsv"))
let model = try NeuralG2P(directory: directory.appending(path: "built"))

Phone(id: 17, stress: 0)             // id indexes Symbols.all; stress is 0 none, 1 primary, 2 secondary
try Phone.parse("ʃ t ʁ ˈaː s ə")     // from_text; throws on anything outside the inventory
phones.settlingStress()              // settle_stress

lexicon.contains("straße")           // Bool
lexicon.phones(for: "straße")        // [Phone]?, as stored, before settlingStress
model.predict("blockchainig")        // [Phone], before settlingStress; empty means "spell the word"
```

The normaliser:

```swift
let normalizer = Normalizer(tables: tables) { word in   // engine.py:67 is_word; gets lower case
    tables.exceptions[word] != nil || tables.functionWords[word] != nil || lexicon.contains(word)
}
try normalizer.normalize("Um 8:05 Uhr")   // "Um acht Uhr fünf"
try normalizer.clauses("Die KI-Idee.")    // [.tokens([Die, KI spelled, Idee]), .punctuation(".")]
```

- Create one `Normalizer` and keep it: `init` compiles the domain and unit patterns. The other patterns are static and compiled on first use.
- `Token(text:isSpelled:)`: spelled tokens are lower case. Other tokens keep their case, which the `case` rule needs, so lower-case them for every other lookup.
- `.punctuation` holds one of `Symbols.punctuation`. A `.tokens` run is never empty.
- The only error is `Normalizer.UnknownMonth`, the `KeyError` of the reference. Empty or unpronounceable text gives an empty array or only punctuation, not an error; the `ValueError` and `NothingToPronounce` rows of `full.jsonl` come from `Dizione.phonemize`.
- `PythonRegex` takes patterns in Python syntax and rewrites `\b`, `\w`, `\s`, `$` and case-insensitive letters. Do not use `NSRegularExpression` directly for a ported pattern.

The data layer:

- `tables.exceptions[w]`, `tables.functionWords[w]` and `lexicon` need `w` in lower case; they do not lower-case it. `tables.caseLexicon[token]` takes the original spelling.
- `FunctionWord.finalPhones` is set only for class `uf`, so "use it if the word is last in the clause" is the whole of `sentence.apply`.
- `tables.letters` is keyed by `Unicode.Scalar`.
- `Tables` uses `String` keys, which compare by canonical equivalence. That is safe for tokens, because the word regex only lets precomposed German letters through. `Lexicon` compares bytes.
- `predict` does its own lower-casing and reduction to the alphabet, and costs far more than a lookup. Python caches words (`engine.py:92`); the port does not, because a whole text takes less than a millisecond.

`data/phrases.txt` has no loader: it has no rows, and the reference never reads it. `built/lexicon.json` is build metadata that only the tests read.

Measured in a release build on the development Mac: 0.8 ms per fallback word, 0.19 ms to normalise one fixture text. The normaliser test prints the last figure:

```bash
swift test -c release -Xswiftc -enable-testing --scratch-path /tmp/dizione-release --filter normalizerMatchesReference
```

## Fixtures

In `Tests/DizioneTests/Fixtures/`, UTF-8, one JSON object per line. The row types are in `Tests/DizioneTests/Fixtures.swift`.

| File | Rows | Fields | Python entry point |
|---|---:|---|---|
| `symbols.json` | 73 | array of symbols; index = id | `tiny_voca.text.SYMBOLS`, equal to `dizione.symbols.SYMBOLS` |
| `normalize.jsonl` | 4,214 | `text`, then `normalized` and `clauses`, or `error` | `Normalizer.normalize`, `Normalizer.clauses` |
| `words.jsonl` | 8,399 | `word`, `kind`, `path`, `phones`, optional `initial`, `final` | `Phonemizer.pieces`, with the normaliser replaced by fixed tokens |
| `neural.jsonl` | 13,380 | `word`, `phones` | `Model.predict` |
| `full.jsonl` | 4,214 | `text`, then `ids` and `stress`, or `error` | `tiny_voca.text.phonemize` |

- `clauses`: a string is one punctuation mark; an array is a run of tokens. A leading `*` marks kind `spell`. Other tokens keep the case that the normaliser returned, which step 2 above depends on.
- `phones`: phones separated by spaces, with `ˈ` or `ˌ` directly before a stressed vowel. The lexicon uses the same format.
- `words.jsonl`: `phones` is the word in the middle of the clause "ja WORD ja". `initial` and `final` are the word in first and last position, and are present only when they differ. The Python does not report `path`; the generator derives it by repeating the lookup conditions.
- `error`: the Python exception type. `ValueError` means empty text, `NothingToPronounce` means no phone, `KeyError` is a reference bug (see "Case-insensitive matching").
- `normalize.jsonl` and `full.jsonl` have the same texts in the same order: both kartoffel-wasm corpora (3,942 texts), `Tools/sentences.txt` (351) and `DEGENERATE` in the generator, with duplicates removed.

### Regenerating

You need Python 3 with numpy, the model repo's `src/` at the pinned commit, and the two corpora. The corpora are sentences from public-domain Project Gutenberg books plus generated ones, from <https://github.com/GottZ/kartoffel-wasm>. The generator checks the SHA-256 of the lexicon and of both corpora.

```bash
mkdir -p /tmp/corpus
for f in dev holdout; do
  curl -sSfL -o /tmp/corpus/$f.jsonl \
    https://raw.githubusercontent.com/GottZ/kartoffel-wasm/390d4354d61896c035307972a7199ba019a9facb/test/corpus/$f.jsonl
done
python3 -I Tools/gen_fixtures.py /path/to/model-repo/src /tmp/corpus Tests/DizioneTests/Fixtures
```

This takes about a minute and gives byte-identical files each time. The committed files were made with Python 3.15.2 (Unicode 17.0) and numpy 2.5.4. The reference is third-party code, so the generator blocks subprocesses, network access and file writes while it runs.

## Traps

"Apple" below means `NSRegularExpression`, measured on macOS 27 with small probes. Each trap that affects output has at least one fixture unless noted.

### Strings

- **Work on Unicode scalars.** Python indexes and measures code points. Swift `Character` merges `\r\n` and base plus combining mark. Length limits (`morphology.py:106-162`, `normalize.py:498-505`) count code points.
- **Swift `String` equality and hashing are canonical**: `"a\u{308}" == "ä"` is true. Python compares code points. Use scalar arrays or UTF-8 bytes as keys and in test comparisons.
- **NFC runs once, before the soft hyphen is removed** (`normalize.py:220`). `a`, U+00AD, U+0308 therefore stays decomposed. The clause scanner then reads a plain `a`.
- **The translate table** (`normalize.py:16-21`) maps only U+00A0, U+202F and U+2009 to a space. En dash becomes em dash. U+2212 (minus) is not mapped and is dropped later, so `−5` reads "fünf".
- **Whitespace** in `\s`, `strip()` and `isspace()` is the same 29 code points and includes U+001C to U+001F. Apple `\s` and `Unicode.Scalar.Properties.isWhitespace` leave those four out. U+200B is not whitespace in either.
- **Lower-casing**: `İ` becomes two code points (`i`, U+0307) in both languages.
- **`isalpha`** in the clause scanner (`normalize.py:461`) accepts any Unicode letter, but `_DE_WORD` (`normalize.py:111`) only accepts `A-Za-zÄÖÜäöüß`. Consequences:
  - Other letters are skipped one at a time and split the word: `Café` gives `Caf`, `STRAẞE` gives `STRA` and `E`.
  - In `é's` the apostrophe is dropped without producing a punctuation token.

### Regex classes

- **`\w` and `\b`**: Python `\w` is `isalnum()` or `_`. It includes `²`, `³`, `½`, `⁶` and `①`, and excludes combining marks. Apple `\w` is the opposite in both respects, and also accepts U+200D. The visible effect: Python finds no boundary in `5²`, so the final integer pass (`normalize.py:320`) leaves the digit, and the scanner drops it. Apple `\d+\b` matches there.
- **`\d`** is any Unicode decimal digit in both. Python `int()` accepts them (`1٣` is 13); Swift `Int("٣")` is nil. Convert digit by digit.
- **`$` without MULTILINE** (`normalize.py:286`) matches at the end and before one final `\n`. Apple also matches before a final `\r`, `\r\n`, U+0085 and U+2028. Whitespace is only collapsed at the very end (`normalize.py:330`), so these characters are still there. `Rund 5 Mio.\r` keeps its abbreviation in Python. Use `(?=\n?\z)`.

### Case-insensitive matching

- With `IGNORECASE`, Python's `[A-Za-zÄÖÜäöüß]` also matches U+0130 `İ`, U+0131 `ı`, U+017F `ſ`, U+1E9E `ẞ` and U+212A (which NFC has already turned into `K`). Literal `i` matches `İ` and `ı`; literal `s` matches `ſ`.
- Apple matches `ſ`, `ẞ` and U+212A, but **not `İ` or `ı`**. Add them to the pattern.
- `_replace_named_date` then looks the match up with `.lower()` (`normalize.py:361`), so `3. ſep`, `3. Junı` and `3. JUNİ` raise `KeyError`. The fixtures record it. The port must fail on these texts too (`unknownMonth`). The sidecar's `KartoffelEngine` then retries once with `s`, `i` and `I` in place of the three letters.
- An Apple case-insensitive literal `ß` also matches `ss`. Python's does not. For the same reason `PythonRegex` never uses the flag: full case folding would let the ligature `ﬆ` match `st`.
- Not every pass is case-insensitive. Times (251-252), currency (256-260), percentages (273) and single-word abbreviations (286) have no flag. `Uhr` and `EUR` are exact; `eur` is not a currency.

- ICU can read `[:` as the start of a POSIX class, so the time pattern has `[.:]` where Python has `[:.]`.

### Order and boundaries of the normaliser passes

Keep the passes in source order (`normalize.py:220-330`). Several outputs look wrong but are what the model was trained on:

- **Missing left boundaries.** Numeric dates (241), ordinals (297), currency (256) and percentages (273) can start in the middle of a number.
  - `Im Jahr 1984. Der Rest` becomes `1neunhundertvierundachtzigster`, and the scanner drops the `1`.
  - `12,505 €` becomes `zwölf,fünfhundertfünf Euro`.
- **Amount-before-symbol currency runs first** (256 before 260). `§5 €5` is read as `5 €` followed by `5` and gives `Paragraph fünf Euro5`; the scanner drops the last digit.
- **Ranges and signs**: `2024-05-03` becomes `zweitausendvierundzwanzig bis fünf-drei`. The lookbehind `(?<!\w)` at 320 sees the word that an earlier pass produced, so the `-` is not a minus sign.
- **`(num) - (num)`** first becomes an em dash (225). The range pass (290) accepts that dash.
- **Units** (278-283):
  - Alternatives are sorted by length, longest first. `sorted` runs over a `set`, so the order of equal lengths is random in Python; it does not matter, because no two units are equal ignoring case.
  - Matching ignores case, but the five units marked `exact` need their exact case. `5 M` matches the pattern and is returned unchanged (`normalize.py:402-407`).
  - The lookahead rejects a following letter, digit or `/`, but not `²`.
- **Abbreviations take the final period with them** (286): `Milch usw.` ends without a full stop. `Max.` always becomes `maximal`.
- **Domains** (234): the host is only the label next to the ending. `news.example.de` leaves `news.` in front, and that dot becomes punctuation. Letter endings are upper-cased with spaces (`D E`), so they are spelled; the `3` of `mp3` is then read as a number.
- **Symbols** (326) are plain replacements with a space on both sides, in dict insertion order.
- **Initialisms with digits** (`CO2`, `H2O` in `normalize.py:85`) can never match, because the word regex excludes digits. `CO2` gives a spelled `co` and the digit is dropped.

### Numbers

- Python integers have no size limit. From 10^12 upwards `cardinal` reads the digits one by one (`normalize.py:158`), after `int()` has removed leading zeros. Parse from the digit string; `Int` overflows at 19 digits or more.
- Python raises `ValueError` for more than 4,300 digits in one number. This is an interpreter limit, not part of the frontend, and has no fixture.
- `decimal_words` (`normalize.py:189`) reads one or two decimals as a number (`3,14` is "vierzehn") unless they start with `0`. Otherwise it reads single digits.
- One currency decimal is padded on the right: `3,5 €` is 3 Euro 50 (`normalize.py:387`).
- Year ranges differ on purpose: `year_words` uses the "hundert" form for 1100 to 1999, ranges use it only for 1900 to 2099 (`normalize.py:333`), and standalone integers only for 1900 to 1999 (`normalize.py:338`).
- There is no rounding and no floating point anywhere in the normaliser.

### Tables and lexicon

- `tables.py:9` splits columns on `\t+| {2,}`. One space is part of the value (`Kilometer pro Stunde`). Lines starting with `#` and blank lines are skipped.
- `lexicon.tsv`: every line has exactly one tab, keys are unique, sorted by UTF-8 bytes, lower case, NFC, and made of `a-z ä ö ü ß '` only. No key has a hyphen, so `e-mail` and `e-mails` in `exceptions.txt` are the only hyphenated words that stay whole (`normalize.py:483-491`). Compare bytes; `String` `<` is not byte order. No value is empty or invalid.
- 11,188 entries have no primary stress. `from_text` and `settle_stress` do not add one.

### Morphology

- The suffix table (`morphology.py:14-58`) is not sorted by length. Keep its order; the first match with a known stem wins.
- If the stem is unknown, `stem + "e"` is tried and its final `ə` removed, except for the suffixes `s`, `n`, `t` and `st` (`morphology.py:120-125`).
- The compound score is a tuple `(no linking element, min part length, head length)` compared left to right with **strict** `>` (`morphology.py:173-174`). On a tie the earlier candidate wins. Cuts go up from 3; linking elements go in table order.
- Only the right part is split again, once, and only if it has 7 or more letters (`morphology.py:168`).
- `_join_seam` (`morphology.py:91`) removes one of two equal consonants and keeps the right one. It ignores stress when comparing.

### Clauses and tokens

- Every punctuation mark ends a clause, including quotes, parentheses and a free-standing apostrophe. "First" and "last" in the lookup order refer to these clauses.
- The position used by the `case` rule counts tokens of the clause (`engine.py:120`), but "last" counts units after tokens without phones were dropped (`sentence.py:21`).
- `tokenize` drops a mark that equals the **previous symbol**, so `!!!` gives one and `?!?` gives three. `<sp>` goes only between two words, never next to punctuation (`tiny_voca/text.py:207-215`).

### Model

- Input letters map to `index + 1` in `g2p.json` `letters`. Id 0 is padding. Label 0 is the CTC blank and `symbols[label - 1]` is the phone (`g2p.py:57`, `g2p.py:100`).
- Each letter becomes `slots` = 2 consecutive steps: letter embedding plus slot embedding (`g2p.py:78`).
- The GRU applies the reset gate after the recurrent product, bias included (`g2p.py:45`), as PyTorch does. Gate order in the weights is reset, update, candidate.
- Convolutions are zero-padded, `weight[out, in, k]`, with layer norm before (`epsilon` 1e-5 inside the root) and a residual connection after the ReLU (`g2p.py:79-81`).
- `argmax` takes the first maximum. The log-softmax does not change it, so the port can skip it.
- The accent-stripping branch of `spellable` (`g2p.py:69-72`) cannot be reached from text, because the word regex only lets German letters through. It has no fixture.
- `eintausendvierundsechzig` is left out of `neural.jsonl`: its two best labels differ by 1.3e-5, so the result depends on the summation order of the matrix library. In the full pipeline this word is a compound and never reaches the model. All other margins in the fixture are above 1e-4.
