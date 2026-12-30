import Foundation

/// A pattern in Python `re` syntax, with Python's meaning of `\w`, `\b`, `\s`, `$` and IGNORECASE.
///
/// Supports what the normaliser uses, not all of `re`. Groups are numbered. A character class may not contain
/// `\w`, `\s` or `$`, and ignoring case affects only the classes that contain `a-z`.
struct PythonRegex: Sendable {
    struct Match {
        fileprivate let text: NSString
        fileprivate let result: NSTextCheckingResult

        /// Nil if the group did not take part in the match.
        subscript(group: Int) -> String? {
            let range = result.range(at: group)
            return range.location == NSNotFound ? nil : text.substring(with: range)
        }
    }

    private let regex: NSRegularExpression

    init(_ pattern: String, ignoreCase: Bool = false) {
        // Every pattern is fixed or built from the bundled tables, so a failure is a programming error.
        regex = try! NSRegularExpression(pattern: Self.translate(pattern, ignoreCase: ignoreCase))
    }

    /// `re.sub`; a nil replacement leaves the match as it is.
    func replace(in text: inout NSString, with replacement: (Match) throws -> String?) rethrows {
        let matches = regex.matches(in: text as String, range: NSRange(location: 0, length: text.length))
        if matches.isEmpty { return }
        let result = NSMutableString()
        var end = 0
        for match in matches {
            guard let new = try replacement(Match(text: text, result: match)) else { continue }
            result.append(text.substring(with: NSRange(location: end, length: match.range.location - end)))
            result.append(new)
            end = NSMaxRange(match.range)
        }
        result.append(text.substring(from: end))
        text = result.copy() as! NSString
    }

    private static let word = #"[\p{L}\p{N}_]"#
    private static let escapes: [Character: String] = [
        "b": "(?:(?<=\(word))(?!\(word))|(?<!\(word))(?=\(word)))",
        "s": #"[\t-\r\x1C-\x20\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]"#,
        "w": word,
    ]

    /// Spells out case variants instead of using `.caseInsensitive`, which folds differently from Python:
    /// it misses U+0130 and U+0131 for "i", and lets the ligature U+FB06 match "st".
    private static func translate(_ pattern: String, ignoreCase: Bool) -> String {
        var output = ""
        var set: String?
        var escaped = false
        for character in pattern {
            if escaped {
                escaped = false
                let text = escapes[character] ?? "\\\(character)"
                if set == nil { output += text } else { set! += text }
            } else if character == "\\" {
                escaped = true
            } else if set != nil {
                if character == "]" {
                    output += "[" + (ignoreCase && set!.contains("a-z") ? "İıſẞ" : "") + set! + "]"
                    set = nil
                } else {
                    set!.append(character)
                }
            } else if character == "[" {
                set = ""
            } else if character == "$" {
                output += #"(?=\n?\z)"#
            } else if ignoreCase, character.isLetter {
                let extra = ["i": "İı", "s": "ſ"][character.lowercased()] ?? ""
                output += "[\(character.lowercased())\(character.uppercased())\(extra)]"
            } else {
                output.append(character)
            }
        }
        return output
    }
}
