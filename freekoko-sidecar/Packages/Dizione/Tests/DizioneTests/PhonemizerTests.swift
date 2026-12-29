import Foundation
import Testing

@testable import Dizione

private func report(_ name: String, _ differences: [String], of count: Int) {
    print("\(name): \(differences.count) of \(count) rows differ")
    for difference in differences.prefix(8) { print(difference) }
    #expect(differences.isEmpty)
}

// The shards run in parallel: a debug build is slow.
private let shards = 0..<8

private func shard<Row>(_ rows: [Row], _ index: Int) -> [Row] {
    stride(from: index, to: rows.count, by: shards.count).map { rows[$0] }
}

@Test(.enabled(if: Assets.directory != nil), arguments: shards) func wordsMatchReference(index: Int) throws {
    let phonemizer = try Phonemizer(directory: #require(Assets.directory))
    let rows = shard(try Fixtures.load("words.jsonl", as: WordRow.self), index)
    let ja = Normalizer.Token(text: "ja")
    var differences: [String] = []
    for row in rows {
        let token = Normalizer.Token(text: row.word, isSpelled: row.kind == "spell")
        func spoken(_ clause: [Normalizer.Token], at index: Int) -> [Phone] {
            let words = phonemizer.words(clause)
            return words.count == clause.count ? words[index] : []
        }
        let path = phonemizer.lookup(token, isFirst: false).path.rawValue
        if path != row.path { differences.append("\(row.word): path is \(path), should be \(row.path)") }
        for (position, phones, expected) in [
            ("middle", spoken([ja, token, ja], at: 1), row.phones),
            ("initial", spoken([token, ja], at: 0), row.initial ?? row.phones),
            ("final", spoken([ja, token], at: 1), row.final ?? row.phones),
        ] where try phones != Phone.parse(expected) {
            let actual = phones.map { ["", "ˈ", "ˌ"][$0.stress] + Symbols.all[$0.id] }.joined(separator: " ")
            differences.append("\(row.word) (\(row.path), \(position))\n  is     \(actual)\n  should \(expected)")
        }
    }
    report("words", differences, of: rows.count)
}

@Test(.enabled(if: Assets.directory != nil), arguments: shards) func phonemizeMatchesReference(index: Int) throws {
    let dizione = try Dizione(assetsURL: #require(Assets.directory))
    let rows = shard(try Fixtures.load("full.jsonl", as: FullRow.self), index)
    var differences: [String] = []
    for row in rows {
        var actual: (ids: [Int64], stress: [Int64])?
        var failure: String?
        do throws(Dizione.PhonemizeError) {
            actual = try dizione.phonemize(row.text)
        } catch {
            failure = switch error {
            case .emptyText: "ValueError"
            case .nothingToPronounce: "NothingToPronounce"
            case .unknownMonth: "KeyError"
            }
        }
        if failure != row.error || actual?.ids.map(Int.init) != row.ids || actual?.stress.map(Int.init) != row.stress {
            func text(_ ids: [Int]?) -> String { ids.map { $0.map { Symbols.all[$0] }.joined(separator: " ") } ?? "" }
            differences.append(
                "\(row.text.debugDescription)\n  is     \(failure ?? text(actual?.ids.map(Int.init)))\n  should \(row.error ?? text(row.ids))")
        }
    }
    report("phonemize", differences, of: rows.count)
}
