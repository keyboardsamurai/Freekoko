import Foundation

struct NormalizeRow: Decodable {
    var text: String
    var normalized: String?
    var clauses: [Clause]?
    var error: String?

    enum Clause: Decodable {
        case punctuation(String)
        /// Tokens as the reference classified them; a leading "*" marks a token to spell.
        case tokens([String])

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let mark = try? container.decode(String.self) {
                self = .punctuation(mark)
            } else {
                self = .tokens(try container.decode([String].self))
            }
        }
    }
}

struct WordRow: Decodable {
    var word: String
    var kind: String
    var path: String
    var phones: String
    var initial: String?
    var final: String?
}

struct NeuralRow: Decodable {
    var word: String
    var phones: String
}

struct FullRow: Decodable {
    var text: String
    var ids: [Int]?
    var stress: [Int]?
    var error: String?
}

enum Fixtures {
    static let directory = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures")

    static func load<Row: Decodable>(_ name: String, as type: Row.Type = Row.self) throws -> [Row] {
        let decoder = JSONDecoder()
        // Split on the newline byte: Character-based splitting would also see "\r\n" and U+2028.
        return try Data(contentsOf: directory.appending(path: name))
            .split(separator: UInt8(ascii: "\n"))
            .map { try decoder.decode(type, from: $0) }
    }
}

enum Assets {
    /// `$DIZIONE_ASSETS_DIR`, or the git-ignored copy in the repository; nil when neither exists.
    /// Gate asset tests with `@Test(.enabled(if: Assets.directory != nil))`.
    static let directory: URL? = {
        var url: URL
        if let path = ProcessInfo.processInfo.environment["DIZIONE_ASSETS_DIR"] {
            url = URL(filePath: path)
        } else {
            url = URL(filePath: #filePath)
            // <repo>/freekoko-sidecar/Packages/Dizione/Tests/DizioneTests/Fixtures.swift
            for _ in 0..<6 { url.deleteLastPathComponent() }
            url.append(path: "models/kartoffel-nano/dizione")
        }
        return FileManager.default.fileExists(atPath: url.appending(path: "built/lexicon.tsv").path) ? url : nil
    }()
}
