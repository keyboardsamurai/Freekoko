import Foundation
import Testing

@testable import Dizione

private func repeated(_ text: String, _ count: Int) -> String { String(repeating: text, count: count) }

private let hostileTexts: KeyValuePairs = [
    "combining marks": "a" + repeated("\u{301}\u{327}", 100_000),
    "digits": repeated("1", 20_000),
    "digits below the limit": repeated(repeated("7", 999) + " ", 30),
    "thousands": "1" + repeated(".000", 5000),
    "thousands below the limit": repeated("1" + repeated(".000", 300) + " ", 100),
    "spaces": "a" + repeated(" ", 50_000) + "a",
    "tabs": "a" + repeated("\t", 50_000) + "a",
    "tags": "a" + repeated("<a>", 30_000) + "a",
    "hyphens": repeated("a-", 20_000),
    "symbols": repeated("&", 500_000),
]

/// The old code took more than 20 seconds for each of these, even in a release build.
@Test(.enabled(if: Assets.directory != nil), arguments: hostileTexts.map(\.key))
func hostileTextIsFast(name: String) throws {
    let text = try #require(hostileTexts.first { $0.key == name }).value
    let normalizer = try Phonemizer(directory: #require(Assets.directory)).normalizer
    let duration = try ContinuousClock().measure { _ = try normalizer.clauses(text) }
    print("hostile \(name): \(duration)")
    #expect(duration < .seconds(20))
}

/// The time bound is loose; that long words are cut at all is checked in `limitsChangeOnlyWhatIsBeyondThem`.
@Test(.enabled(if: Assets.directory != nil)) func longWordIsFast() throws {
    let dizione = try Dizione(assetsURL: #require(Assets.directory))
    let duration = try ContinuousClock().measure { _ = try dizione.phonemize(repeated("a", 5000)) }
    print("hostile long word: \(duration)")
    #expect(duration < .seconds(30))
}

@Test(.enabled(if: Assets.directory != nil)) func limitsChangeOnlyWhatIsBeyondThem() throws {
    let normalizer = try Phonemizer(directory: #require(Assets.directory)).normalizer
    func words(_ text: String) throws -> [String] {
        try normalizer.clauses(text).flatMap { clause in
            if case .tokens(let tokens) = clause { tokens.map(\.text) } else { [String]() }
        }
    }

    // The leading zeros show whether it was read as one number.
    #expect(try normalizer.normalize(repeated("0", 999) + "5 €") == "fünf Euro")
    #expect(try normalizer.normalize(repeated("0", 1000) + "5 €") == repeated("null ", 1000) + "fünf Euro")
    #expect(try normalizer.normalize("x 1" + repeated(".000", 334) + ".") == "x eins" + repeated(" null", 1002) + " .")

    #expect(try words(repeated("a", 250)) == [repeated("a", 250)])
    #expect(try words(repeated("a", 600)) == [repeated("a", 250), repeated("a", 250), repeated("a", 100)])
    #expect(try words(repeated("haus-", 200) + "haus") == [String](repeating: "haus", count: 201))

    // 29 marks that do not compose, then a diaeresis that does.
    let marks = repeated("\u{323}", 29)
    #expect(try normalizer.normalize("a" + marks + "\u{308}").unicodeScalars.count == 30)
    #expect(try normalizer.normalize("a" + marks + "\u{323}\u{308}").unicodeScalars.count == 30)
}

@Test(
    .enabled(if: Assets.directory != nil),
    arguments: [
        ("\"letters\": \"", "\"letters\": \"a"), ("\"convs\": 2", "\"convs\": -1"),
        ("\"width\": 64", "\"width\": 4611686018427387904"), ("\"hidden\": 140", "\"hidden\": 0"),
        ("\"kernel\": 3", "\"kernel\": 0"), ("\"slots\": 2", "\"slots\": -2"), ("\"layers\": 2", "\"layers\": 0"),
    ])
func malformedModelSettingsThrow(setting: String, replacement: String) throws {
    let built = try #require(Assets.directory).appending(path: "built")
    let directory = FileManager.default.temporaryDirectory.appending(path: "dizione-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let settings = try String(contentsOf: built.appending(path: "g2p.json"), encoding: .utf8)
    try #require(settings.contains(setting))
    try settings.replacing(setting, with: replacement)
        .write(to: directory.appending(path: "g2p.json"), atomically: true, encoding: .utf8)
    try FileManager.default.createSymbolicLink(
        at: directory.appending(path: "g2p.npz"), withDestinationURL: built.appending(path: "g2p.npz"))
    #expect(throws: DataError.self) { try NeuralG2P(directory: directory) }
}
