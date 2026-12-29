// Audio/TextChunker.swift
//
// Splits long text into chunks that fit under an engine's `maxChunkChars`.
// Sentences accumulate up to a soft target of 95% of that ceiling (380 of
// Kokoro's 400, see ARCHITECTURE.md §2.5).

import Foundation
import NaturalLanguage

enum TextChunker {

    /// Floor for the inner fallback splitter (punctuation / whitespace search).
    private static let minFallbackSearchWindow = 50

    /// Chunk the given text into pieces of at most `maxChars` characters.
    /// Returns `[]` if the input is empty or whitespace-only.
    static func chunk(_ text: String, maxChars: Int) -> [String] {
        let targetChars = maxChars * 95 / 100
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }

        // Fast path: input already fits in a single chunk.
        if trimmed.count <= maxChars {
            return [trimmed]
        }

        // Tokenize into sentences using NaturalLanguage.
        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = trimmed
        var sentences: [String] = []
        tokenizer.enumerateTokens(in: trimmed.startIndex..<trimmed.endIndex) { range, _ in
            let sentence = String(trimmed[range])
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !sentence.isEmpty {
                sentences.append(sentence)
            }
            return true
        }

        // Degenerate: no sentence boundaries detected — treat the whole string
        // as one sentence and fall through to the oversize splitter below.
        if sentences.isEmpty {
            sentences = [trimmed]
        }

        var chunks: [String] = []
        var current = ""

        func flush() {
            let pending = current.trimmingCharacters(in: .whitespacesAndNewlines)
            if !pending.isEmpty {
                chunks.append(pending)
            }
            current = ""
        }

        for sentence in sentences {
            if sentence.count > maxChars {
                // Sentence itself is too long — flush whatever is accumulated,
                // then split the sentence with the fallback splitter.
                flush()
                for piece in splitOversize(sentence, maxChars: maxChars) {
                    chunks.append(piece)
                }
                continue
            }

            let candidateLength = current.isEmpty
                ? sentence.count
                : current.count + 1 + sentence.count  // +1 for joining space

            if candidateLength > targetChars, !current.isEmpty {
                flush()
                current = sentence
            } else if current.isEmpty {
                current = sentence
            } else {
                current += " " + sentence
            }
        }

        flush()
        return chunks
    }

    // MARK: - Oversize sentence fallback

    /// Split a single sentence that exceeds `maxChars` characters.
    /// Looks for `,` or `;` near the ceiling first, then falls back to
    /// whitespace, then finally a hard cut at `maxChars`.
    private static func splitOversize(_ sentence: String, maxChars: Int) -> [String] {
        // A `Substring`, and never counted as a whole, to stay linear in its length.
        var remaining = Substring(sentence)
        var out: [String] = []

        while let ceiling = remaining.index(
            remaining.startIndex, offsetBy: maxChars, limitedBy: remaining.endIndex
        ), ceiling < remaining.endIndex {
            let cutIndex = findCutIndex(in: remaining, ceiling: ceiling, maxChars: maxChars)
            let head = remaining[..<cutIndex]
                .trimmingCharacters(in: .whitespacesAndNewlines)
            // Only the start needs trimming: `sentence` arrives trimmed.
            remaining = Substring(remaining[cutIndex...].unicodeScalars
                .drop(while: CharacterSet.whitespacesAndNewlines.contains))
            // Safety: if we made no progress, break to avoid infinite loop.
            if head.isEmpty {
                break
            }
            out.append(head)
        }

        if !remaining.isEmpty {
            out.append(String(remaining))
        }
        return out
    }

    /// Locate the best place to cut a too-long chunk. Priority:
    ///   1. Last `,` or `;` within [minFallbackSearchWindow, maxChars]
    ///   2. Last whitespace within that window
    ///   3. Hard cut at maxChars
    private static func findCutIndex(
        in text: Substring, ceiling: String.Index, maxChars: Int
    ) -> String.Index {
        let floor = text.index(text.startIndex, offsetBy: min(minFallbackSearchWindow, maxChars / 2))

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
