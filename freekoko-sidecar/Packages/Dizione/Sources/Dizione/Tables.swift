import Foundation

/// One phone of the inventory. `id` indexes `Symbols.all`; `stress` is 0 none, 1 primary, 2 secondary.
struct Phone: Hashable, Sendable {
    var id: Int
    var stress = 0

    /// Parses "ʃ t ʁ ˈaː s ə". Only vowels may carry a stress mark.
    static func parse(_ text: some StringProtocol) throws(DataError) -> [Phone] {
        var phones: [Phone] = []
        for unit in Substring(text).unicodeScalars.split(separator: " ") {
            let stress = unit.first == "ˈ" ? 1 : unit.first == "ˌ" ? 2 : 0
            guard let id = Symbols.id(of: Substring(unit.dropFirst(stress == 0 ? 0 : 1))),
                (stress == 0 ? Symbols.phoneIDs : Symbols.vowelIDs).contains(id)
            else { throw DataError("not a phone: \(Substring(unit))") }
            phones.append(Phone(id: id, stress: stress))
        }
        return phones
    }
}

extension [Phone] {
    /// Clears stress on consonants and turns every primary stress after the first into a secondary one.
    func settlingStress() -> [Phone] {
        var primarySeen = false
        return map { phone in
            var phone = phone
            if !Symbols.vowelIDs.contains(phone.id) { phone.stress = 0 }
            if phone.stress == 1 {
                if primarySeen { phone.stress = 2 }
                primarySeen = true
            }
            return phone
        }
    }
}

struct DataError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// The small hand-written tables in `data/` and `built/case_lexicon.tsv`.
///
/// `String` keys compare by canonical equivalence, unlike Python. Look up NFC text only.
struct Tables: Sendable {
    struct FunctionWord: Equatable, Sendable {
        var phones: [Phone]
        /// Replaces `phones` at the end of a clause. Set only for class `uf`, the one class that uses it.
        var finalPhones: [Phone]?
    }

    struct Unit: Equatable, Sendable {
        var singular: String
        var plural: String
    }

    /// Lower-case word to phones.
    let exceptions: [String: [Phone]]
    let functionWords: [String: FunctionWord]
    /// Case-sensitive spelling to phones.
    let caseLexicon: [String: [Phone]]
    /// Lower-case letter to the phones of its name.
    let letters: [Unicode.Scalar: [Phone]]
    /// Lower-case abbreviation without its final period, to expansion.
    let abbreviations: [String: String]
    /// Keyed in lower case and matched ignoring case.
    let units: [String: Unit]
    /// Matched in exactly this case, before `units`.
    let exactUnits: [String: Unit]
    /// Web and file endings, to `letters` or `word`.
    let endings: [String: String]
    /// Lower-case chat abbreviation to replacement; a leading `*` means "spell it".
    let chat: [String: String]

    /// `directory` holds `data/` and `built/`.
    init(directory: URL) throws {
        func rows(_ name: String, columns: ClosedRange<Int>) throws -> [[String]] {
            let text = try String(contentsOf: directory.appending(path: "data/\(name).txt"), encoding: .utf8)
            return try Self.rows(text).map { row in
                guard columns.contains(row.count) else { throw DataError("\(name).txt: bad row \(row)") }
                return row
            }
        }
        // A repeated key keeps its last value, as in a Python dict.
        func table<Key, Value>(_ pairs: [(Key, Value)]) -> [Key: Value] {
            Dictionary(pairs, uniquingKeysWith: { $1 })
        }

        exceptions = table(
            try rows("exceptions", columns: 2...2)
                .filter { !$0[0].contains(" ") }  // names of several words are never looked up
                .map { ($0[0].lowercased(), try Phone.parse($0[1])) })
        functionWords = table(
            try rows("function_words", columns: 3...4).map { row in
                guard ["u", "uf", "ur", "s", "ss", "si", "pf", "p"].contains(row[1]) else {
                    throw DataError("function_words.txt: unknown class in \(row)")
                }
                let final = row.count == 4 ? try Phone.parse(row[3]) : nil
                return (row[0], FunctionWord(phones: try Phone.parse(row[2]), finalPhones: row[1] == "uf" ? final : nil))
            })
        letters = table(
            try rows("letters", columns: 2...2).map { row in
                guard row[0].unicodeScalars.count == 1 else { throw DataError("letters.txt: bad row \(row)") }
                return (row[0].unicodeScalars.first!, try Phone.parse(row[1]))
            })
        abbreviations = table(try rows("abbreviations", columns: 3...3).map { ($0[0].lowercased(), $0[2]) })
        let unitRows = try rows("units", columns: 3...4)
        func units(_ rows: [[String]], key: (String) -> String) -> [String: Unit] {
            table(rows.map { (key($0[0]), Unit(singular: $0[1], plural: $0[2])) })
        }
        exactUnits = units(unitRows.filter { $0.last == "exact" }) { $0 }
        self.units = units(unitRows.filter { $0.last != "exact" }) { $0.lowercased() }
        endings = table(try rows("endings", columns: 2...2).map { ($0[0], $0[1]) })
        chat = table(try rows("chat", columns: 2...2).map { ($0[0], $0[1]) })

        let cases = try String(contentsOf: directory.appending(path: "built/case_lexicon.tsv"), encoding: .utf8)
        caseLexicon = table(
            try cases.split(separator: "\n").map { line in
                let columns = line.split(separator: "\t", maxSplits: 1)
                guard columns.count == 2 else { throw DataError("case_lexicon.tsv: bad row \(line)") }
                return (String(columns[0]), try Phone.parse(columns[1]))
            })
    }

    /// Columns are separated by tabs or by two or more spaces; one space belongs to the value.
    static func rows(_ text: String) -> [[String]] {
        text.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("#") }
            .map { line in
                line.split(separator: /\t+| {2,}/, omittingEmptySubsequences: false)
                    .map { $0.trimmingCharacters(in: .whitespaces) }
            }
    }
}
