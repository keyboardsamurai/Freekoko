import Foundation

/// Phones for the tokens of one clause. Port of `engine.py` and `sentence.py`, without user overrides.
struct Phonemizer: Sendable {
    /// The rule that answered for a token, named as in `words.jsonl`.
    enum Path: String {
        case spell, `case`, exception, function, lexicon, compound, suffix, contraction, neural, letters
    }

    private let tables: Tables
    private let lexicon: Lexicon
    private let model: NeuralG2P
    let normalizer: Normalizer

    init(directory: URL) throws {
        let tables = try Tables(directory: directory)
        let lexicon = try Lexicon(contentsOf: directory.appending(path: "built/lexicon.tsv"))
        self.tables = tables
        self.lexicon = lexicon
        model = try NeuralG2P(directory: directory.appending(path: "built"))
        normalizer = Normalizer(tables: tables) { word in
            tables.exceptions[word] != nil || tables.functionWords[word] != nil || lexicon.contains(word)
        }
    }

    /// One non-empty phone list per spoken word. Tokens without phones are dropped.
    func words(_ tokens: [Normalizer.Token]) -> [[Phone]] {
        var words: [[Phone]] = []
        var final: [Phone]?
        for (index, token) in tokens.enumerated() {
            let (path, phones) = lookup(token, isFirst: index == 0)
            guard !phones.isEmpty else { continue }
            words.append(phones)
            final = path == .function ? tables.functionWords[token.text.lowercased()]?.finalPhones : nil
        }
        if let final { words[words.count - 1] = final }
        return words
    }

    func lookup(_ token: Normalizer.Token, isFirst: Bool) -> (path: Path, phones: [Phone]) {
        let word = token.text.lowercased()
        let exception = tables.exceptions[word]
        if token.isSpelled, exception == nil { return (.spell, spell(word)) }
        if !isFirst, let phones = tables.caseLexicon[token.text] { return (.case, phones.settlingStress()) }
        if let exception { return (.exception, exception.settlingStress()) }
        if let function = tables.functionWords[word] { return (.function, function.phones) }
        let (path, phones) = pronounce(word)
        return (path, phones.settlingStress())
    }

    private func pronounce(_ word: String) -> (path: Path, phones: [Phone]) {
        if let phones = lexicon.phones(for: word) { return (.lexicon, phones) }
        let morphology = Morphology(lookup: known)
        if let derived = morphology.derive(word) { return derived }
        if word.count > 2, word.hasSuffix("'s") {
            let stem = String(word.dropLast(2))
            if let base = known(stem) ?? morphology.derive(stem)?.phones {
                return (.contraction, base + [Phone(id: Symbols.id(of: "s")!)])
            }
        }
        let predicted = model.predict(word)
        return predicted.isEmpty ? (.letters, spell(word)) : (.neural, predicted)
    }

    /// Stems of derived words. Function words and case entries do not count.
    private func known(_ word: String) -> [Phone]? {
        tables.exceptions[word] ?? lexicon.phones(for: word)
    }

    private func spell(_ word: String) -> [Phone] {
        word.unicodeScalars.flatMap { tables.letters[$0] ?? [] }.settlingStress()
    }
}
