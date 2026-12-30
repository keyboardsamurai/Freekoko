// Audio/TextChunker.swift
//
// Splits long text into chunks that fit under an engine's `maxChunkChars`.
// Sentences accumulate up to a soft target of 95% of that ceiling (380 of
// Kokoro's 400, see ARCHITECTURE.md §2.5).

import Foundation
import NaturalLanguage

/// A chunk and where it came from: UTF-16 offsets into the text given to the
/// chunker. `text` is that slice with whitespace between sentences collapsed.
struct TextChunk: Equatable, Sendable {
    let text: String
    let range: Range<Int>
}

enum TextChunker {

    /// Floor for the inner fallback splitter (punctuation / whitespace search).
    private static let minFallbackSearchWindow = 50

    /// A second ceiling, in UTF-16 units: a single character can carry any
    /// number of combining marks. Ordinary text stays far below it.
    static func maxUTF16Length(maxChars: Int) -> Int { 4 * maxChars }

    /// Chunk the given text into pieces of at most `maxChars` characters and
    /// `maxUTF16Length` UTF-16 units.
    /// Returns `[]` if the input is empty or whitespace-only.
    static func chunk(_ text: String, maxChars: Int) -> [String] {
        rangedChunks(text, maxChars: maxChars).map(\.text)
    }

    /// `chunk`, with the source range of every piece.
    static func rangedChunks(_ text: String, maxChars: Int) -> [TextChunk] {
        let targetChars = maxChars * 95 / 100
        let maxUnits = maxUTF16Length(maxChars: maxChars)
        let bounds = trimmedBounds(of: text[...])
        let trimmed = String(text[bounds])
        guard !trimmed.isEmpty else { return [] }

        // Walks forward with the sentences, so no stretch is measured twice.
        var cursor = trimmed.startIndex
        var cursorOffset = text.utf16.distance(from: text.startIndex, to: bounds.lowerBound)
        func offset(of index: String.Index) -> Int {
            cursorOffset += trimmed.utf16.distance(from: cursor, to: index)
            cursor = index
            return cursorOffset
        }

        // Fast path: input already fits in a single chunk.
        if trimmed.utf16.count <= maxUnits, trimmed.count <= maxChars {
            return [TextChunk(text: trimmed, range: cursorOffset..<offset(of: trimmed.endIndex))]
        }

        // Tokenize into sentences using NaturalLanguage.
        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = trimmed
        var sentences: [TextChunk] = []
        tokenizer.enumerateTokens(in: trimmed.startIndex..<trimmed.endIndex) { range, _ in
            let sentence = trimmedBounds(of: trimmed[range])
            if !sentence.isEmpty {
                let start = offset(of: sentence.lowerBound)
                let end = offset(of: sentence.upperBound)
                sentences.append(TextChunk(text: String(trimmed[sentence]), range: start..<end))
            }
            return true
        }

        // Degenerate: no sentence boundaries detected — treat the whole string
        // as one sentence and fall through to the oversize splitter below.
        if sentences.isEmpty {
            sentences = [TextChunk(text: trimmed, range: cursorOffset..<offset(of: trimmed.endIndex))]
        }

        var chunks: [TextChunk] = []
        var current = ""
        // Kept along the way: counting `current` for every sentence takes long.
        var currentLength = 0
        var currentRange = 0..<0

        func flush() {
            if !current.isEmpty {
                chunks.append(TextChunk(text: current, range: currentRange))
            }
            current = ""
        }

        for sentence in sentences {
            let length = sentence.text.count
            if length > maxChars || sentence.range.count > maxUnits {
                // Sentence itself is too long — flush whatever is accumulated,
                // then split the sentence with the fallback splitter.
                flush()
                chunks += splitOversize(sentence, maxChars: maxChars)
                continue
            }

            // +1 for the joining space
            if !current.isEmpty, currentLength + 1 + length > targetChars
                || current.utf16.count + 1 + sentence.range.count > maxUnits {
                flush()
            }
            if current.isEmpty {
                current = sentence.text
                currentLength = length
                currentRange = sentence.range
            } else {
                current += " " + sentence.text
                currentLength += 1 + length
                currentRange = currentRange.lowerBound..<sentence.range.upperBound
            }
        }

        flush()
        return chunks
    }

    /// Bounds of `text` without surrounding whitespace, cut at Unicode scalars
    /// exactly like `trimmingCharacters(in:)`.
    private static func trimmedBounds(of text: Substring) -> Range<String.Index> {
        let isSpace = CharacterSet.whitespacesAndNewlines.contains
        let scalars = text.unicodeScalars
        guard let first = scalars.firstIndex(where: { !isSpace($0) }),
              let last = scalars.lastIndex(where: { !isSpace($0) })
        else { return text.startIndex..<text.startIndex }
        return first..<scalars.index(after: last)
    }

    // MARK: - Oversize sentence fallback

    /// The longest piece allowed at the start of `text`; nil if all of it fits.
    /// Ends inside a character only when that character alone is beyond the limit.
    private static func longestPiece(of text: Substring, maxChars: Int) -> Substring? {
        var end = text.utf16.index(
            text.startIndex, offsetBy: maxUTF16Length(maxChars: maxChars), limitedBy: text.endIndex
        ) ?? text.endIndex
        if end < text.endIndex, UTF16.isTrailSurrogate(text.utf16[end]) {
            end = text.utf16.index(before: end)
        }
        // A copy: in a `Substring`, stepping by characters looks at the text
        // around it, which takes long inside a character of a million marks.
        let window = Substring(String(text[..<end]))
        if let ceiling = window.index(
            window.startIndex, offsetBy: maxChars, limitedBy: window.endIndex
        ), ceiling < window.endIndex {
            return window[..<ceiling]
        }
        if end == text.endIndex { return nil }
        // The window may have cut its last character short.
        let last = window.index(before: window.endIndex)
        return last > window.startIndex ? window[..<last] : window
    }

    /// Split a single sentence that exceeds a limit.
    /// Looks for `,` or `;` near the ceiling first, then falls back to
    /// whitespace, then finally a hard cut at `maxChars`.
    private static func splitOversize(_ sentence: TextChunk, maxChars: Int) -> [TextChunk] {
        // A `Substring`, and never counted as a whole, to stay linear in its length.
        var remaining = Substring(sentence.text)
        var start = sentence.range.lowerBound
        var out: [TextChunk] = []

        while let piece = longestPiece(of: remaining, maxChars: maxChars) {
            let cut = findCutIndex(in: piece, maxChars: maxChars)
            let cutIndex = remaining.utf16.index(
                remaining.startIndex, offsetBy: piece.utf16.distance(from: piece.startIndex, to: cut)
            )
            let head = remaining[..<cutIndex]
                .trimmingCharacters(in: .whitespacesAndNewlines)
            // Only the start needs trimming: `sentence` arrives trimmed.
            let rest = Substring(remaining[cutIndex...].unicodeScalars
                .drop(while: CharacterSet.whitespacesAndNewlines.contains))
            let headStart = start
            start += remaining.utf16.distance(from: remaining.startIndex, to: rest.startIndex)
            remaining = rest
            // Safety: if we made no progress, break to avoid infinite loop.
            if head.isEmpty {
                break
            }
            out.append(TextChunk(text: head, range: headStart..<(headStart + head.utf16.count)))
        }

        if !remaining.isEmpty {
            out.append(TextChunk(text: String(remaining), range: start..<sentence.range.upperBound))
        }
        return out
    }

    /// Locate the best place to cut `text`, the longest piece allowed. Priority:
    ///   1. Last `,` or `;` within [minFallbackSearchWindow, maxChars]
    ///   2. Last whitespace within that window
    ///   3. Hard cut at the end
    private static func findCutIndex(in text: Substring, maxChars: Int) -> String.Index {
        let ceiling = text.endIndex
        let floor = text.index(
            text.startIndex, offsetBy: min(minFallbackSearchWindow, maxChars / 2), limitedBy: ceiling
        ) ?? ceiling

        // Search backwards from ceiling for comma or semicolon.
        if let puncIdx = text[floor..<ceiling]
            .lastIndex(where: { $0 == "," || $0 == ";" })
        {
            // Cut just after the punctuation char so it stays with the head.
            return text.index(after: puncIdx)
        }

        // Fallback: last whitespace in the window.
        if let wsIdx = text[floor..<ceiling]
            .lastIndex(where: { $0.isWhitespace })
        {
            return wsIdx
        }

        // Hard cut.
        return ceiling
    }
}
