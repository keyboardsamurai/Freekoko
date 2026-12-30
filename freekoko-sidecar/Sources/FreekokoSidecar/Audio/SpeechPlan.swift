// Audio/SpeechPlan.swift
//
// What a text becomes: speech chunks and pauses, in order. Every endpoint that
// speaks builds its chunks here, so they all agree on count and offsets.

import Foundation

struct SpeechPlan: Sendable {

    enum Content: Equatable, Sendable {
        case speech(String)
        case pause(milliseconds: Int)
    }

    struct Chunk: Equatable, Sendable {
        let content: Content
        /// UTF-16 offsets into the text the plan was built from.
        let range: Range<Int>

        var isSpeech: Bool {
            if case .speech = content { true } else { false }
        }
    }

    let chunks: [Chunk]
    let speechCount: Int
    let totalPauseMilliseconds: Int

    /// `text` as the client sent it, untrimmed: ranges refer to it.
    init(text: String, maxChunkChars: Int) {
        var chunks: [Chunk] = []
        var cursor = text.startIndex
        var offset = 0

        func addSpeech(upTo end: String.Index) {
            chunks += TextChunker.rangedChunks(String(text[cursor..<end]), maxChars: maxChunkChars).map {
                Chunk(
                    content: .speech($0.text),
                    range: ($0.range.lowerBound + offset)..<($0.range.upperBound + offset)
                )
            }
        }

        let whole = NSRange(location: 0, length: text.utf16.count)
        Self.pauseMarkup.enumerateMatches(in: text, range: whole) { match, _, _ in
            guard let match,
                  let amount = Range(match.range(at: 1), in: text).flatMap({ Double(text[$0]) })
            else { return }
            let markup = match.range
            let start = text.utf16.index(cursor, offsetBy: markup.location - offset)
            addSpeech(upTo: start)

            let isMilliseconds = match.range(at: 2).length == 2
            let milliseconds = min(max(isMilliseconds ? amount : amount * 1000, 100), 10_000)
            offset = markup.location + markup.length
            chunks.append(Chunk(
                content: .pause(milliseconds: Int(milliseconds.rounded())),
                range: markup.location..<offset
            ))
            cursor = text.utf16.index(start, offsetBy: markup.length)
        }
        addSpeech(upTo: text.endIndex)

        self.chunks = chunks
        speechCount = chunks.count(where: \.isSpeech)
        totalPauseMilliseconds = chunks.reduce(0) {
            if case .pause(let milliseconds) = $1.content { $0 + milliseconds } else { $0 }
        }
    }

    /// A number without a unit means seconds.
    /// Possessive and bounded throughout: junk after "[pause" costs one pass at
    /// most, and none can exhaust ICU's stack, which would end the whole search.
    private static let pauseMarkup = try! NSRegularExpression(
        pattern: #"\[pause\s{1,20}+([0-9]{1,20}+(?:\.[0-9]{1,20}+)?+)(?:\s{0,20}+(ms|s))?+\]"#,
        options: .caseInsensitive
    )

    /// Whether any engine might say something: false for white space and
    /// punctuation, except the signs that are read out.
    static func hasSomethingToSay(_ text: String) -> Bool {
        text.unicodeScalars.contains { scalar in
            switch scalar.properties.generalCategory {
            case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
                 .initialPunctuation, .finalPunctuation, .otherPunctuation:
                "%\u{2030}&@#\u{A7}*/\\".unicodeScalars.contains(scalar)
            case .spaceSeparator, .lineSeparator, .paragraphSeparator, .control, .format,
                 .nonspacingMark, .spacingMark, .enclosingMark:
                false
            default:
                true
            }
        }
    }

    /// The gaps on both sides of the pause's own frame already last 0.30 s.
    static func pauseSamples(milliseconds: Int, sampleRate: Int) -> Int {
        (max(milliseconds - 300, 50) * sampleRate + 500) / 1000
    }
}
