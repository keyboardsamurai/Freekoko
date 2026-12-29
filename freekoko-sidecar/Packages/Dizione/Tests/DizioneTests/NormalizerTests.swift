import Foundation
import Testing

@testable import Dizione

private func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

private func makeNormalizer(_ directory: URL) throws -> Normalizer {
    let tables = try Tables(directory: directory)
    let lexicon = try Lexicon(contentsOf: directory.appending(path: "built/lexicon.tsv"))
    return Normalizer(tables: tables) {
        tables.exceptions[$0] != nil || tables.functionWords[$0] != nil || lexicon.contains($0)
    }
}

@Test(.enabled(if: Assets.directory != nil)) func normalizerMatchesReference() throws {
    let normalizer = try makeNormalizer(#require(Assets.directory))
    let rows = try Fixtures.load("normalize.jsonl", as: NormalizeRow.self)
    _ = try normalizer.normalize("1")  // compiles the patterns
    let duration = ContinuousClock().measure { for row in rows { _ = try? normalizer.normalize(row.text) } }
    print("normalize: \(duration / rows.count) per text")

    var differences: [String] = []
    for row in rows {
        func differs(_ actual: String, _ expected: String) {
            differences.append("\(row.text.debugDescription)\n  is     \(actual)\n  should \(expected)")
        }
        do {
            let normalized = try normalizer.normalize(row.text)
            let clauses = try normalizer.clauses(row.text).map { clause in
                switch clause {
                case .punctuation(let mark): mark
                case .tokens(let tokens): "[" + tokens.map { ($0.isSpelled ? "*" : "") + $0.text }.joined(separator: "|") + "]"
                }
            }
            guard let expected = row.normalized, let expectedClauses = row.clauses else {
                differs(normalized, "error \(row.error ?? "")")
                continue
            }
            let reference = expectedClauses.map { clause in
                switch clause {
                case .punctuation(let mark): mark
                case .tokens(let tokens): "[" + tokens.joined(separator: "|") + "]"
                }
            }
            if !same(normalized, expected) {
                differs(normalized.debugDescription, expected.debugDescription)
            } else if clauses.count != reference.count || !zip(clauses, reference).allSatisfy(same) {
                differs(clauses.joined(separator: " "), reference.joined(separator: " "))
            }
        } catch {
            // `UnknownMonth` is the only error, and stands for the KeyError of the reference.
            if row.error != "KeyError" { differs("\(error)", row.normalized ?? row.error ?? "") }
        }
    }
    print("normalize: \(differences.count) of \(rows.count) rows differ")
    for difference in differences.prefix(8) { print(difference) }
    #expect(differences.isEmpty)
}
