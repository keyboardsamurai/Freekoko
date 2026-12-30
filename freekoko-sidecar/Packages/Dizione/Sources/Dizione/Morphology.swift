/// Derives unknown words from known stems. Port of `morphology.py`.
///
/// Words are lower case and made of precomposed German letters, `'` and `-`, so a `Character` is a code point.
struct Morphology {
    /// Phones of a known word, stress not settled.
    let lookup: (String) -> [Phone]?

    /// Tried in this order, which is not strictly by length.
    private static let suffixes = [
        ("schaften", "ʃ a f t ə n"), ("schaft", "ʃ a f t"), ("keiten", "k aɪ t ə n"), ("heiten", "h aɪ t ə n"),
        ("ungen", "ʊ ŋ ə n"), ("innen", "ɪ n ə n"),
        ("liche", "l ɪ ç ə"), ("lichen", "l ɪ ç ə n"), ("licher", "l ɪ ç ɐ"), ("liches", "l ɪ ç ə s"),
        ("lichem", "l ɪ ç ə m"),
        ("ische", "ɪ ʃ ə"), ("ischen", "ɪ ʃ ə n"), ("ischer", "ɪ ʃ ɐ"), ("isches", "ɪ ʃ ə s"),
        ("keit", "k aɪ t"), ("heit", "h aɪ t"), ("lich", "l ɪ ç"), ("isch", "ɪ ʃ"), ("chen", "ç ə n"),
        ("lein", "l aɪ n"), ("bare", "b aː ʁ ə"), ("baren", "b aː ʁ ə n"), ("bar", "b aː ɐ"), ("ung", "ʊ ŋ"),
        ("ige", "ɪ ɡ ə"), ("igen", "ɪ ɡ ə n"), ("iger", "ɪ ɡ ɐ"), ("iges", "ɪ ɡ ə s"), ("ig", "ɪ ç"),
        ("in", "ɪ n"), ("ern", "ɐ n"), ("en", "ə n"), ("er", "ɐ"), ("es", "ə s"), ("em", "ə m"),
        ("te", "t ə"), ("ten", "t ə n"), ("st", "s t"), ("e", "ə"), ("n", "n"), ("s", "s"), ("t", "t"),
    ].map { (spelling: $0, phones: try! Phone.parse($1)) }

    private static let linkingElements = [
        ("", ""), ("s", "s"), ("es", "ə s"), ("n", "n"), ("en", "ə n"), ("er", "ɐ"), ("e", "ə"),
    ].map { (spelling: $0, phones: try! Phone.parse($1)) }

    private static let schwa = Symbols.id(of: "ə")!
    private static let reducedVowels = [schwa, Symbols.id(of: "ɐ")!]

    /// Final phone, the letter it is written with, and the phone it becomes before a vowel (Tag, Tage).
    private static let voicing = [("p", "b", "b"), ("t", "d", "d"), ("k", "g", "ɡ"), ("s", "s", "z")]
        .map { (final: Symbols.id(of: $0)!, letter: $1, voiced: Symbols.id(of: $2)!) }

    func derive(_ word: String) -> (path: Phonemizer.Path, phones: [Phone])? {
        let count = word.count
        if count >= 7, let phones = compound(word) { return (.compound, phones) }
        if count >= 4, let phones = suffixed(word) { return (.suffix, phones) }
        if count == 6, let phones = compound(word) { return (.compound, phones) }
        return nil
    }

    private func suffixed(_ word: String) -> [Phone]? {
        for (suffix, phones) in Self.suffixes where word.count > suffix.count + 2 && word.hasSuffix(suffix) {
            let stem = String(word.dropLast(suffix.count))
            var known = lookup(stem)
            if known == nil, !["s", "n", "t", "st"].contains(suffix), !stem.hasSuffix("e") {
                known = lookup(stem + "e")
                if known?.last?.id == Self.schwa { known?.removeLast() }
            }
            guard var base = known else { continue }
            if Symbols.vowelIDs.contains(phones[0].id), let last = base.last,
                let rule = Self.voicing.first(where: { $0.final == last.id }),
                stem.hasSuffix(rule.letter), !stem.hasSuffix("ss")
            {
                base[base.count - 1] = Phone(id: rule.voiced)
            }
            return Self.join(base, phones)
        }
        return nil
    }

    /// Two known parts with an optional linking element; the right part may itself be a compound, once.
    private func compound(_ word: String, isNested: Bool = false) -> [Phone]? {
        guard word.count >= 6 else { return nil }
        var best: (score: (Int, Int, Int), phones: [Phone])?
        for cut in 3..<(word.count - 2) {
            guard let left = lookup(String(word.prefix(cut))) else { continue }
            let rest = word.dropFirst(cut)
            for (link, linkPhones) in Self.linkingElements where link.isEmpty || rest.hasPrefix(link) {
                let head = String(rest.dropFirst(link.count))
                guard head.count >= 3 else { continue }
                var known = lookup(head)
                if known == nil, !isNested, head.count >= 7 { known = compound(head, isNested: true) }
                guard let right = known else { continue }
                let score = (link.isEmpty ? 1 : 0, min(cut, head.count), head.count)
                if let best, score <= best.score { continue }  // the first of equal candidates wins
                let demoted = right.map { Phone(id: $0.id, stress: $0.stress == 1 ? 2 : $0.stress) }
                best = (score, Self.join(Self.join(Self.stressed(left), linkPhones), demoted))
            }
        }
        return best?.phones
    }

    /// Stresses the first full vowel of a part that has no primary stress.
    private static func stressed(_ phones: [Phone]) -> [Phone] {
        guard !phones.contains(where: { $0.stress == 1 }),
            let index = phones.firstIndex(where: {
                Symbols.vowelIDs.contains($0.id) && !reducedVowels.contains($0.id)
            })
        else { return phones }
        var phones = phones
        phones[index].stress = 1
        return phones
    }

    /// Two equal consonants at the seam become one.
    private static func join(_ left: [Phone], _ right: [Phone]) -> [Phone] {
        guard let last = left.last, last.id == right.first?.id, !Symbols.vowelIDs.contains(last.id) else {
            return left + right
        }
        return left.dropLast() + right
    }
}
