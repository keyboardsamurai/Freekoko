import Foundation
import Testing

@testable import Dizione

private func scalars(_ text: String) -> [UInt32] { text.unicodeScalars.map(\.value) }

@Test func symbolsMatchReference() throws {
    let url = Fixtures.directory.appending(path: "symbols.json")
    let reference = try JSONDecoder().decode([String].self, from: Data(contentsOf: url))
    #expect(Symbols.all.map(scalars) == reference.map(scalars))
    #expect(Symbols.all.count == 73)
    #expect(Symbols.id(of: "<bos>") == Symbols.bos && Symbols.id(of: "<eos>") == Symbols.eos)
    #expect(Symbols.id(of: "<sp>") == Symbols.space && Symbols.id(of: "<unk>") == Symbols.unknown)
    #expect(Symbols.all[Symbols.phoneIDs.lowerBound] == "p" && Symbols.all[Symbols.vowelIDs.lowerBound] == "a")
    #expect(Array(Symbols.all[Symbols.punctuationIDs]) == Symbols.punctuation)
    #expect(Symbols.id(of: "g") == nil)
}

@Test func fixturesLoad() throws {
    let normalize = try Fixtures.load("normalize.jsonl", as: NormalizeRow.self)
    #expect(normalize.count > 4000)
    #expect(normalize.allSatisfy { ($0.normalized != nil && $0.clauses != nil) != ($0.error != nil) })

    let full = try Fixtures.load("full.jsonl", as: FullRow.self)
    #expect(full.map { scalars($0.text) } == normalize.map { scalars($0.text) })
    for row in full where row.error == nil {
        let ids = try #require(row.ids), stress = try #require(row.stress)
        #expect(ids.count == stress.count && ids.first == Symbols.bos && ids.last == Symbols.eos)
        #expect(ids.allSatisfy(Symbols.all.indices.contains))
        #expect(zip(ids, stress).allSatisfy { $1 == 0 || Symbols.vowelIDs.contains($0) })
    }

    let words = try Fixtures.load("words.jsonl", as: WordRow.self)
    let neural = try Fixtures.load("neural.jsonl", as: NeuralRow.self)
    #expect(neural.count >= 10_000)
    for phones in words.flatMap({ [$0.phones, $0.initial, $0.final].compactMap { $0 } }) + neural.map(\.phones) {
        for unit in phones.split(separator: " ") {
            let stressed = unit.unicodeScalars.first == "ˈ" || unit.unicodeScalars.first == "ˌ"
            #expect(Symbols.id(of: String(unit.unicodeScalars.dropFirst(stressed ? 1 : 0))) != nil)
        }
    }
}

@Test(.enabled(if: Assets.directory != nil)) func assetsResolve() throws {
    let built = try #require(Assets.directory).appending(path: "built")
    for name in ["lexicon.tsv", "case_lexicon.tsv", "g2p.json", "g2p.npz"] {
        #expect(FileManager.default.fileExists(atPath: built.appending(path: name).path))
    }
}
