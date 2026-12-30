"""Generate the golden fixtures of the German G2P port from the Python reference.

    python3 -I gen_fixtures.py REFERENCE_SRC CORPUS_DIR OUT_DIR

Development-time only; see ../README.md for the inputs. Output is deterministic.
"""

import functools
import hashlib
import json
import os
from pathlib import Path
import random
import sys

SHA256 = {
    "lexicon.tsv": "66a6bca927baf11a6e88f973e447406c472e682c4f10c8cc3a76eba644a56fc0",
    "dev.jsonl": "090fa3adf38a8f1bef97a0f51176f80dd1330d0af84aafca29b5b0c60e5746d8",
    "holdout.jsonl": "22cdbdbd6e6b97f7846202c72cd28555123ea29c2423bc173ecb168135966c11",
}
BLOCKED = ("subprocess.", "os.system", "os.exec", "os.posix_spawn", "os.fork", "socket.")

# Texts that cannot live in a line-based file or need their code points spelled out.
DEGENERATE = [
    "", " ", "\n", "\t \r\n", "\x1c", "\u00a0", "\u2003\u3000", "\u200b", "\u00ad", "\ufeff",
    ".", "...", "?!", "\"\"", "'", "—", "()", "😀", "👨‍👩‍👧 🇩🇪", "日本語", "Привет", "مرحبا", "\u0301", "²", "½", "①",
    "Hallo 😀 Welt", "Hallo, 日本, Welt", "Hallo\nWelt", "Hallo\r\n\r\nWelt.", "Hal\u00adlo", "Zero\u200bWidth",
    # decomposed input; the soft hyphen is removed after NFC, so the second one stays decomposed
    "A\u0308pfel und a\u0308hnlich", "a\u00ad\u0308",
    # Unicode decimal digits are \d, superscripts and fractions are \w but not \d
    "Es sind \u0663 \u00c4pfel und 1\u0663 Birnen", "\uff11\uff12 Uhr", "10\u2076 und x\u00b3", "\u00bd Liter",
    "10\u202f000 \u20ac", "5\u00a0kg", "12\u200930 Uhr", "\u22125 Grad",
    # "$" also matches before one final "\n" but before no other line break
    "Rund 5 Mio.\n", "Rund 5 Mio.\n\n", "Rund 5 Mio.\r", "Rund 5 Mio.\u2028", "Rund 5 Mio. ",
    # IGNORECASE matches U+017F, U+0130, U+0131; the month lookup then raises KeyError
    "Am 3. \u017fep war es", "Am 3. Jun\u0131 war es", "Am 3. JUN\u0130 war es", "5 m\u017f", "\u0130stanbul", "Der 3. \u0131gel",
    "\u00e9's", "caf\u00e9's", "1.\u00a0Mai", "<\n>Hallo", "<" + "a" * 40 + ">", "<" + "a" * 41 + ">",
    "5²m", "a_1", "1_000", "x1y2", "ab" * 100, "Haus " * 200,
]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_texts(corpus):
    texts = []
    for name in ("dev.jsonl", "holdout.jsonl"):
        if digest(corpus / name) != SHA256[name]:
            raise SystemExit(f"unexpected {name}")
        with open(corpus / name, encoding="utf-8", newline="\n") as lines:
            texts += [json.loads(line)["text"] for line in lines]
    with open(Path(__file__).parent / "sentences.txt", encoding="utf-8", newline="\n") as lines:
        texts += [line.rstrip("\n") for line in lines if not line.startswith("#")]
    return list(dict.fromkeys(texts + DEGENERATE))


class Clause:
    """Stands in for the normalizer: feeds fixed (kind, token) pairs to Phonemizer.pieces."""

    def __init__(self, *tokens):
        self.tokens = list(tokens)

    def clauses(self, _):
        yield False, self.tokens


def main(src, corpus, out):
    if digest(src / "dizione/built/lexicon.tsv") != SHA256["lexicon.tsv"]:
        raise SystemExit("unexpected lexicon.tsv: not the pinned reference")
    texts = load_texts(corpus)

    # The reference is third-party code: no processes, network or file writes while it runs.
    running = True

    def guard(event, args):
        writes = event == "open" and isinstance(args[1], str) and set(args[1]) & set("wax+")
        if running and (event.startswith(BLOCKED) or writes):
            raise RuntimeError(f"blocked: {event} {args}")

    sys.addaudithook(guard)
    sys.dont_write_bytecode = True
    for name in ("DIZIONE_DATA", "DIZIONE_OVERRIDES", "TINY_VOCA_FRONTEND"):
        os.environ.pop(name, None)
    # one BLAS thread: far faster on these tiny matrices, and independent of the core count
    os.environ.update(OPENBLAS_NUM_THREADS="1", VECLIB_MAXIMUM_THREADS="1", OMP_NUM_THREADS="1")
    sys.path.insert(0, str(src))
    import numpy as np
    import dizione
    from dizione import morphology
    from dizione.convert import to_text
    from tiny_voca import text as tiny_voca_text

    engine = dizione.default()
    normalizer = engine.normalizer
    files = {}

    margins = {}
    log_probabilities = engine.model.log_probabilities

    def measured(word):
        result = log_probabilities(word)
        top = np.sort(result, axis=1)
        margins[word] = float((top[:, -1] - top[:, -2]).min())
        return result

    engine.model.log_probabilities = measured
    engine.model.predict = functools.cache(engine.model.predict)

    # normalize.jsonl and full.jsonl
    normalize, full, tokens = [], [], set()
    for text in texts:
        try:
            clauses = []
            for punctuation, value in normalizer.clauses(text):
                if punctuation:
                    clauses.append(value)
                else:
                    tokens.update(token for kind, token in value if kind == "word")
                    clauses.append(["*" + token if kind == "spell" else token for kind, token in value])
            normalize.append({"text": text, "normalized": normalizer.normalize(text), "clauses": clauses})
        except Exception as error:
            normalize.append({"text": text, "error": type(error).__name__})
        try:
            result = tiny_voca_text.phonemize(text)
            assert not result.unknown
            full.append({"text": text, "ids": result.ids, "stress": result.stress})
        except Exception as error:
            full.append({"text": text, "error": type(error).__name__})
    files["normalize.jsonl"], files["full.jsonl"] = normalize, full

    # words.jsonl
    def path_of(token):
        """The branch of Phonemizer.pieces/word that answers for a non-initial word token."""
        w = token.lower()
        if token in engine.case_lexicon:
            return "case"
        if w in engine.exceptions:
            return "exception"
        if w in engine.functions:
            return "function"
        if w in engine.lexicon:
            return "lexicon"
        part = engine._compound_part
        for stem, name in ((w, ""), (w[:-2], "contraction")):
            if name and not (w.endswith("'s") and len(w) > 2):
                break
            if name and engine.known(stem) is not None:
                return name
            if morphology.derive(stem, engine.known, part) is not None:
                if name:
                    return name
                if len(stem) >= 7 and morphology._split_compound(stem, part) is not None:
                    return "compound"
                return "suffix" if morphology.derive(stem, engine.known) is not None else "compound"
        return "neural" if engine.model.predict(w) else "letters"

    def spoken(*clause, index):
        engine.normalizer = Clause(*clause)
        pieces = engine.pieces("")
        # "ja" always yields phones, so a missing word means the token was dropped
        words = pieces[0][1] if pieces else []
        return to_text(words[index]) if len(words) == len(clause) else ""

    def word_row(token, kind="word"):
        ja = ("word", "ja")
        item = (kind, token)
        path = "spell" if kind == "spell" and token not in engine.exceptions else path_of(token)
        row = {"word": token, "kind": kind, "path": path, "phones": spoken(ja, item, ja, index=1)}
        for key, phones in (("initial", spoken(item, ja, index=0)), ("final", spoken(ja, item, index=1))):
            if phones != row["phones"]:
                row[key] = phones
        return row

    rng = random.Random(20261229)
    keys = sorted(engine.lexicon)
    unknown = sorted({t.lower() for t in tokens} - engine.lexicon.keys() - engine.exceptions.keys() - engine.functions.keys())
    cased = sorted(engine.case_lexicon)
    # random two-part joins reach every linking element and many two-way splits
    parts = [k for k in keys if 3 <= len(k) <= 8]
    joined = {rng.choice(parts) + rng.choice(("", "s", "es", "n", "en", "er", "e")) + rng.choice(parts) for _ in range(1500)}
    suffixed = {rng.choice(parts) + rng.choice(morphology._SUFFIXES)[0] for _ in range(1500)}
    words = set(cased) | {w.lower() for w in cased} | {w.upper() for w in cased}
    words |= engine.exceptions.keys() | engine.functions.keys() | {w.capitalize() for w in engine.functions}
    words |= set(rng.sample(keys, 2000)) | {k for k in keys if "'" in k} | joined | suffixed | set(unknown)
    words |= {w + "'s" for w in rng.sample(keys, 100)}
    initialisms = {token[1:] for row in normalize for value in row.get("clauses", ()) if isinstance(value, list)
                   for token in value if token.startswith("*")}
    files["words.jsonl"] = [word_row(w) for w in sorted(words)]
    files["words.jsonl"] += [word_row(w, "spell") for w in sorted(initialisms | engine.letters.keys())]
    engine.normalizer = normalizer

    # neural.jsonl
    sample = sorted(set(rng.sample(keys, 9000)) | set(unknown) | joined)
    rows = [{"word": w, "phones": to_text(engine.model.predict(w))} for w in sample]
    # a near tie would test the summation order of the matrix library, not the port
    ties = {w: margins[w] for w in sample if margins[w] < 1e-4}
    files["neural.jsonl"] = [row for row in rows if row["word"] not in ties]

    symbols = list(tiny_voca_text.SYMBOLS)
    assert symbols == list(dizione.symbols.SYMBOLS)
    running = False
    out.mkdir(parents=True, exist_ok=True)
    (out / "symbols.json").write_text(json.dumps(symbols, ensure_ascii=False) + "\n", encoding="utf-8")
    for name, rows in files.items():
        # ensure_ascii escapes keep control characters, U+2028 and combining marks intact in editors and diffs
        body = "".join(json.dumps(row, ensure_ascii=name in ("normalize.jsonl", "full.jsonl") and not row["text"].isprintable(),
                                  separators=(",", ":")) + "\n" for row in rows)
        (out / name).write_text(body, encoding="utf-8", newline="\n")

    def tally(rows, key):
        counts = {}
        for row in rows:
            counts[row.get(key, "ok")] = counts.get(row.get(key, "ok"), 0) + 1
        return dict(sorted(counts.items()))

    for name, rows in files.items():
        print(name, len(rows), (out / name).stat().st_size, tally(rows, "path" if name == "words.jsonl" else "error"))
    print("out-of-lexicon corpus words", len(unknown))
    print("near ties left out of neural.jsonl", ties)
    print("near ties behind words.jsonl", [r["word"] for r in files["words.jsonl"] if r["path"] == "neural" and margins[r["word"].lower()] < 1e-3])


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*(Path(argument).resolve() for argument in sys.argv[1:]))
