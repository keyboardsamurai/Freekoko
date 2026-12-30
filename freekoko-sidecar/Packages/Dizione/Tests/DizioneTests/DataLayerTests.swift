import Foundation
import Testing

@testable import Dizione

private let available = Assets.directory != nil

extension [Phone] {
    /// The notation of the fixtures and of `lexicon.tsv`.
    var text: String {
        map { ["", "ˈ", "ˌ"][$0.stress] + Symbols.all[$0.id] }.joined(separator: " ")
    }
}

/// Byte equality; `==` on strings would accept canonically equivalent spellings.
private func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

@Test func phonesParseAndSettle() throws {
    let phones = try Phone.parse("ˈaː t ˈɔ ˌœ\u{303}")
    #expect(phones.map(\.stress) == [1, 0, 1, 2])
    #expect(phones.settlingStress().text == "ˈaː t ˌɔ ˌœ\u{303}")
    #expect([Phone(id: Symbols.phoneIDs.lowerBound, stress: 1)].settlingStress() == [Phone(id: 17)])
    #expect(throws: DataError.self) { try Phone.parse("ˈt") }
    #expect(throws: DataError.self) { try Phone.parse("g") }  // ASCII g is not the phone U+0261
}

@Test func rowsSplitLikeReference() {
    let text = "# comment\n\n  km/h    Kilometer pro Stunde\tx  \r\n  # indented\na\t\tb\t  c\n"
    #expect(Tables.rows(text) == [["km/h", "Kilometer pro Stunde", "x"], ["a", "b", "", "c"]])
}

@Test(.enabled(if: available)) func tablesMatchReference() throws {
    let directory = try #require(Assets.directory)
    let tables = try Tables(directory: directory)
    // Counts and values printed by the Python loaders.
    #expect(tables.exceptions.count == 110)
    #expect(tables.functionWords.count == 79)
    #expect(tables.caseLexicon.count == 12)
    #expect(tables.letters.count == 30)
    #expect(tables.abbreviations.count == 43)
    #expect(tables.units.count == 32)
    #expect(tables.exactUnits.count == 5)
    #expect(tables.endings.count == 25)
    #expect(tables.chat.count == 5)
    #expect(tables.exceptions["e-mail"]?.text == "ˈiː m eː l")
    #expect(tables.functionWords["der"] == .init(phones: try Phone.parse("d eː ɐ")))
    #expect(tables.caseLexicon["Weg"]?.text == "v ˈeː k" && tables.caseLexicon["weg"] == nil)
    #expect(tables.letters["c"]?.text == "ts ˈeː")
    #expect(tables.abbreviations["mär"] == "März")
    #expect(tables.units["km/h"] == .init(singular: "Kilometer pro Stunde", plural: "Kilometer pro Stunde"))
    #expect(tables.exactUnits["h"] == .init(singular: "Stunde", plural: "Stunden") && tables.units["h"] == nil)
    #expect(tables.endings["mp3"] == "letters" && tables.endings["info"] == "word")
    #expect(tables.chat["lol"] == "*LOL")
    // No loader exists for this table because it has no rows and the reference never reads it.
    let phrases = try String(contentsOf: directory.appending(path: "data/phrases.txt"), encoding: .utf8)
    #expect(Tables.rows(phrases).isEmpty)
}

@Test(.enabled(if: available)) func lexiconFileIsSortedAndRoundTrips() throws {
    struct Info: Decodable { var words: Int }
    let built = try #require(Assets.directory).appending(path: "built")
    let info = try JSONDecoder().decode(Info.self, from: Data(contentsOf: built.appending(path: "lexicon.json")))
    let url = built.appending(path: "lexicon.tsv")
    let lexicon = try Lexicon(contentsOf: url)

    var (count, unsorted, sample) = (0, 0, [(key: String, value: String)]())
    try Data(contentsOf: url, options: .alwaysMapped).withUnsafeBytes { bytes in
        var previous = bytes[0..<0]
        var start = 0
        while start < bytes.count {
            let newline = memchr(bytes.baseAddress! + start, 10, bytes.count - start)
            let end = newline.map { bytes.baseAddress!.distance(to: UnsafeRawPointer($0)) } ?? bytes.count
            let tab = try #require(memchr(bytes.baseAddress! + start, 9, end - start))
            let key = bytes[start..<bytes.baseAddress!.distance(to: UnsafeRawPointer(tab))]
            let order = memcmp(
                bytes.baseAddress! + previous.startIndex, bytes.baseAddress! + start, min(previous.count, key.count))
            if order > 0 || (order == 0 && previous.count >= key.count) { unsorted += 1 }
            if count % 100 == 0 || end + 1 >= bytes.count {
                sample.append(
                    (String(decoding: key, as: UTF8.self), String(decoding: bytes[(key.endIndex + 1)..<end], as: UTF8.self)))
            }
            (previous, start, count) = (key, end + 1, count + 1)
        }
    }
    #expect(unsorted == 0)
    #expect(count == info.words)
    #expect(sample.count >= 7000)
    let wrong = sample.filter { !same(lexicon.phones(for: $0.key)?.text ?? "nil", $0.value) }
    #expect(wrong.isEmpty)

    // Before the first key, after the last, inside a key, and bytes that only occur outside keys.
    let last = try #require(sample.last).key
    for word in ["", "\t", "\n", "'", "ÿÿÿ", last + "ß", "haus\t", "haus\th", "Haus", "stra", "u\u{308}ber"] {
        #expect(!lexicon.contains(word), "\(word)")
    }
    #expect(lexicon.phones(for: "straße")?.text == "ʃ t ʁ ˈaː s ə")
}

@Test(.enabled(if: available)) func lexiconMatchesWordFixtures() throws {
    let lexicon = try Lexicon(contentsOf: try #require(Assets.directory).appending(path: "built/lexicon.tsv"))
    let rows = try Fixtures.load("words.jsonl", as: WordRow.self).filter { $0.path == "lexicon" }
    #expect(rows.count == 2096)
    let wrong = rows.filter {
        !same(lexicon.phones(for: $0.word.lowercased())?.settlingStress().text ?? "nil", $0.phones)
    }
    #expect(wrong.isEmpty, "\(wrong.prefix(5))")
}

/// In shards, which run in parallel: a debug build is slow.
@Test(.enabled(if: available), arguments: 0..<8) func neuralModelMatchesFixtures(shard: Int) throws {
    let model = try NeuralG2P(directory: try #require(Assets.directory).appending(path: "built"))
    let rows = try Fixtures.load("neural.jsonl", as: NeuralRow.self)
    #expect(rows.count == 13_380)
    let wrong = stride(from: shard, to: rows.count, by: 8).map { rows[$0] }.filter { !same(model.predict($0.word).text, $0.phones) }
    #expect(wrong.isEmpty, "\(wrong.count) differ: \(wrong.prefix(5))")
}

@Test(.enabled(if: available)) func neuralModelReducesSpelling() throws {
    let model = try NeuralG2P(directory: try #require(Assets.directory).appending(path: "built"))
    #expect(model.predict("Café") == model.predict("cafe") && model.predict("ﬁnale") == model.predict("finale"))
    #expect(model.predict("'zoë'") == model.predict("zoe") && !model.predict("zoe").isEmpty)
    #expect(model.predict("").isEmpty && model.predict("'").isEmpty && model.predict("日本").isEmpty)
}

@Test func brokenArchiveThrows() throws {
    let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).npz")
    defer { try? FileManager.default.removeItem(at: url) }
    for bytes in [Data(), Data(repeating: 0, count: 100), Data([0x50, 0x4b, 5, 6, 0, 0, 0, 0, 1, 0, 1, 0] + [UInt8](repeating: 0xff, count: 10))] {
        try bytes.write(to: url)
        #expect(throws: DataError.self) { try NumpyArchive(contentsOf: url) }
    }
}
