import Foundation

/// Builds clean text: whitespace runs collapse, breaks never pile up, nothing
/// leads or trails, and characters a speech engine should not see are dropped.
struct TextBuffer {
    private(set) var text = ""
    private(set) var pendingSpace = false
    /// 0, 1 (line) or 2 (paragraph).
    private var pendingBreak = 0

    mutating func add(_ string: String) {
        for scalar in string.unicodeScalars {
            switch scalar.value {
            case 0xAD, 0x200B, 0x2060, 0xFEFF, 0xFFFC, 0xFFFD:
                continue
            // Controls and private-use glyphs (icon-font bullets) separate words.
            case 0..<0x20, 0x7F..<0xA0, 0xE000...0xF8FF:
                pendingSpace = true
                continue
            default:
                break
            }
            if scalar.properties.isWhitespace {
                pendingSpace = true
                continue
            }
            if !text.isEmpty {
                if pendingBreak > 0 {
                    text += pendingBreak == 1 ? "\n" : "\n\n"
                } else if pendingSpace {
                    text += " "
                }
            }
            pendingBreak = 0
            pendingSpace = false
            if (0xFB00...0xFB06).contains(scalar.value) {  // ﬁ, ﬂ and friends
                text += String(scalar).precomposedStringWithCompatibilityMapping
            } else {
                text.unicodeScalars.append(scalar)
            }
        }
    }

    mutating func space() { pendingSpace = true }
    mutating func lineBreak() { pendingBreak = min(2, pendingBreak + 1) }
    mutating func paragraphBreak() { pendingBreak = 2 }

    /// Whether the next character would touch the previous one.
    var isGlued: Bool { !text.isEmpty && !pendingSpace && pendingBreak == 0 }

    var result: String { text.precomposedStringWithCanonicalMapping }
}

extension String {
    func replacing(regex: String, with template: String) -> String {
        replacingOccurrences(of: regex, with: template, options: .regularExpression)
    }

    func matches(regex: String) -> Bool {
        range(of: regex, options: .regularExpression) != nil
    }

    /// One clean line, for titles and metadata; nil when nothing is left.
    var singleLine: String? {
        var buffer = TextBuffer()
        buffer.add(self)
        // The second limit is for characters with thousands of combining marks.
        return buffer.text.isEmpty ? nil : String(buffer.result.prefix(300).unicodeScalars.prefix(5000))
    }
}

/// "word¹²" → "word", but "m²" and "x³" stay.
func dropSuperscriptMarkers(_ text: String) -> String {
    text.replacing(regex: #"(?<=\p{L}{4}|[.,;:!?"”“»’])[¹²³⁰⁴-⁹]+"#, with: "")
}
