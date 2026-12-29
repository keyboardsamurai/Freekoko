import Foundation

/// `built/lexicon.tsv`, memory-mapped: `word<TAB>phones` lines sorted by the UTF-8 bytes of the word.
struct Lexicon: Sendable {
    private let data: Data

    init(contentsOf url: URL) throws {
        data = try Data(contentsOf: url, options: .alwaysMapped)
    }

    /// The word must already be lower case.
    func contains(_ word: String) -> Bool { value(of: word) != nil }

    /// Phones as stored, before `settlingStress`. The word must already be lower case.
    func phones(for word: String) -> [Phone]? {
        // A damaged entry counts as missing, so the word falls through to the next rule.
        value(of: word).flatMap { try? Phone.parse($0) }
    }

    private func value(of word: String) -> String? {
        let key = Array(word.utf8)
        return data.withUnsafeBytes { bytes in
            // C functions, because a closure per byte makes debug builds very slow.
            func position(of character: Unicode.Scalar, from start: Int, limit: Int) -> Int {
                memchr(bytes.baseAddress! + start, Int32(character.value), limit - start)
                    .map { UnsafeRawPointer($0) - bytes.baseAddress! } ?? limit
            }
            var low = 0
            var high = bytes.count  // both always at the start of a line, or at the end of the file
            while low < high {
                var start = low + (high - low) / 2
                while start > low, bytes[start - 1] != UInt8(ascii: "\n") { start -= 1 }
                let lineEnd = position(of: "\n", from: start, limit: high)
                let count = position(of: "\t", from: start, limit: lineEnd) - start
                let common = memcmp(bytes.baseAddress! + start, key, min(count, key.count))
                let order = common == 0 ? count - key.count : Int(common)
                if order == 0 {
                    return String(decoding: bytes[min(start + count + 1, lineEnd)..<lineEnd], as: UTF8.self)
                }
                if order < 0 {
                    low = min(lineEnd + 1, high)
                } else {
                    high = start
                }
            }
            return nil
        }
    }
}
