// Audio/Pronunciations.swift
//
// The request's pronunciation dictionary: whole-word replacements applied to a
// chunk just before synthesis.

import Foundation

struct Pronunciation: Decodable, Sendable {
    let from: String
    let to: String
    var ignoreCase: Bool?
}

/// Decodes any JSON value. One of the wrong shape leaves `entries` nil, so the
/// request fails with `invalid_param` rather than `invalid_json`.
struct PronunciationList: Decodable, Sendable {
    let entries: [Pronunciation]?

    init(from decoder: Decoder) throws {
        entries = try? [Pronunciation](from: decoder)
    }
}

/// Matches with tries rather than a regular expression: 1000 alternatives that
/// share a long prefix cost ICU about a millisecond per character of text.
struct Pronunciations: Sendable {

    private struct Trie {
        /// Node and scalar, packed, to the next node. Node 0 is the root.
        private var next: [UInt64: Int] = [:]
        /// The replacement for the word ending at each node.
        private var replacements: [String?] = [nil]

        private static func edge(_ node: Int, _ scalar: Unicode.Scalar) -> UInt64 {
            UInt64(node) << 32 | UInt64(scalar.value)
        }

        /// The first of two entries for the same word wins.
        mutating func insert(_ word: [Unicode.Scalar], _ replacement: String) {
            var node = 0
            for scalar in word {
                let edge = Self.edge(node, scalar)
                if let known = next[edge] {
                    node = known
                } else {
                    node = replacements.count
                    next[edge] = node
                    replacements.append(nil)
                }
            }
            replacements[node] = replacements[node] ?? replacement
        }

        /// The longest word at `start` that ends where `mayEnd`. At most 100
        /// steps, or 300 for a case folding that expands.
        func match(
            _ text: [[Unicode.Scalar]], at start: Int, mayEnd: (Int) -> Bool
        ) -> (end: Int, replacement: String)? {
            var node = 0
            var best: (Int, String)?
            for index in start..<text.count {
                for scalar in text[index] {
                    guard let following = next[Self.edge(node, scalar)] else { return best }
                    node = following
                }
                if let replacement = replacements[node], mayEnd(index + 1) {
                    best = (index + 1, replacement)
                }
            }
            return best
        }
    }

    private var exact = Trie()
    private var folded = Trie()

    /// nil when an entry breaks the limits. Lengths are UTF-16, as in JavaScript.
    init?(_ entries: [Pronunciation]) {
        guard entries.count <= 1000, entries.allSatisfy({
            (1...100).contains($0.from.utf16.count)
                && !$0.from.allSatisfy(\.isWhitespace)
                && $0.to.utf16.count <= 200
        }) else { return nil }

        for entry in entries {
            if entry.ignoreCase == true {
                folded.insert(entry.from.unicodeScalars.flatMap(Self.fold), entry.to)
            } else {
                exact.insert(Array(entry.from.unicodeScalars), entry.to)
            }
        }
    }

    /// Whole words only, the longest first; an exact entry beats `ignoreCase`.
    func apply(to text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        let plain = scalars.map { [$0] }
        let caseless = scalars.map(Self.fold)
        let isWord = scalars.map(Self.isWordCharacter)
        func isBoundary(_ index: Int) -> Bool { index == scalars.count || !isWord[index] }

        var result = String.UnicodeScalarView()
        var index = 0
        while index < scalars.count {
            if index == 0 || !isWord[index - 1] {
                let sensitive = exact.match(plain, at: index, mayEnd: isBoundary)
                let insensitive = folded.match(caseless, at: index, mayEnd: isBoundary)
                let best = (insensitive?.end ?? 0) > (sensitive?.end ?? 0) ? insensitive : sensitive
                if let best {
                    result.append(contentsOf: best.replacement.unicodeScalars)
                    index = best.end
                    continue
                }
            }
            result.append(scalars[index])
            index += 1
        }
        return String(result)
    }

    /// `[\p{L}\p{N}_]`
    private static func isWordCharacter(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
            true
        default:
            scalar == "_"
        }
    }

    /// Lower then upper also unites ß, ẞ and ss.
    private static func fold(_ scalar: Unicode.Scalar) -> [Unicode.Scalar] {
        scalar.properties.lowercaseMapping.unicodeScalars.flatMap {
            Array($0.properties.uppercaseMapping.unicodeScalars)
        }
    }
}
