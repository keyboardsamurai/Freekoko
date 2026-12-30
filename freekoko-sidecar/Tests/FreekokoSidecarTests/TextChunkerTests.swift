// Tests/FreekokoSidecarTests/TextChunkerTests.swift
//
// Boundary cases for the text chunker.

import XCTest
@testable import FreekokoSidecar

final class TextChunkerTests: XCTestCase {

    private let kokoroMax = KokoroTTSEngine().maxChunkChars

    func testEmptyStringReturnsNoChunks() {
        XCTAssertTrue(TextChunker.chunk("", maxChars: kokoroMax).isEmpty)
        XCTAssertTrue(TextChunker.chunk("   \n\t ", maxChars: kokoroMax).isEmpty)
    }

    func testShortSentenceReturnsSingleChunk() {
        let text = "Hello, world."
        let chunks = TextChunker.chunk(text, maxChars: kokoroMax)
        XCTAssertEqual(chunks, [text])
    }

    func testMediumParagraphUnderCeilingReturnsSingleChunk() {
        // 300 chars, one sentence.
        let text = String(repeating: "a ", count: 150).trimmingCharacters(in: .whitespaces) + "."
        XCTAssertLessThanOrEqual(text.count, kokoroMax)
        let chunks = TextChunker.chunk(text, maxChars: kokoroMax)
        XCTAssertEqual(chunks.count, 1)
    }

    func testLongInputProducesMultipleChunksAllUnderCeiling() {
        // Build a long paragraph of normal sentences, total ~8000 chars.
        let sentence = "The quick brown fox jumps over the lazy dog near the old oak tree. "
        var text = ""
        while text.count < 8000 {
            text += sentence
        }
        text = String(text.prefix(8000))

        let chunks = TextChunker.chunk(text, maxChars: kokoroMax)
        XCTAssertGreaterThan(chunks.count, 1)
        for (i, chunk) in chunks.enumerated() {
            XCTAssertLessThanOrEqual(
                chunk.count,
                kokoroMax,
                "Chunk \(i) exceeds max size: \(chunk.count)"
            )
            XCTAssertFalse(chunk.isEmpty, "Chunk \(i) is empty")
        }
    }

    func testSingleOversizeSentenceSplitsOnPunctuation() {
        // 600-char sentence with commas — should split on commas.
        let parts = Array(repeating: "alpha beta gamma delta epsilon zeta", count: 15)
        let text = parts.joined(separator: ", ") + "."
        XCTAssertGreaterThan(text.count, kokoroMax)

        let chunks = TextChunker.chunk(text, maxChars: kokoroMax)
        XCTAssertGreaterThan(chunks.count, 1)
        for chunk in chunks {
            XCTAssertLessThanOrEqual(chunk.count, kokoroMax)
        }
    }

    func testUrlHeavyTextStaysWithinChunks() {
        // URLs shouldn't be broken mid-URL when they fit within one chunk.
        let text = """
        Check out https://example.com/very/long/path/to/resource for details. \
        Also see https://another.example.org/documentation/page?query=value for more info. \
        Finally, review https://third.site.com/guide for the complete picture.
        """
        let chunks = TextChunker.chunk(text, maxChars: kokoroMax)
        XCTAssertFalse(chunks.isEmpty)
        // Each URL should appear intact in at least one chunk.
        let urls = [
            "https://example.com/very/long/path/to/resource",
            "https://another.example.org/documentation/page?query=value",
            "https://third.site.com/guide",
        ]
        for url in urls {
            let found = chunks.contains { $0.contains(url) }
            XCTAssertTrue(found, "URL \(url) was split across chunks")
        }
    }

    func testEightThousandCharInputReturnsNonEmptyChunks() {
        let text = String(repeating: "This is a sample sentence. ", count: 350)
            .prefix(8000)
        let chunks = TextChunker.chunk(String(text), maxChars: kokoroMax)
        XCTAssertGreaterThan(chunks.count, 1)
        for chunk in chunks {
            XCTAssertFalse(chunk.isEmpty)
            XCTAssertLessThanOrEqual(chunk.count, kokoroMax)
        }
    }

    func testKokoroLimitKeepsItsTargetAndCap() {
        XCTAssertEqual(kokoroMax, 400)
        // 189 + 1 + 190 = 380 joins; one character more does not.
        let first = String(repeating: "a", count: 188) + "."
        let fits = "B" + String(repeating: "b", count: 188) + "."
        let over = "B" + String(repeating: "b", count: 189) + "."
        let tail = "C" + String(repeating: "c", count: 98) + "."
        XCTAssertEqual(
            TextChunker.chunk([first, fits, tail].joined(separator: " "), maxChars: kokoroMax).map(\.count),
            [380, 100]
        )
        XCTAssertEqual(
            TextChunker.chunk([first, over, tail].joined(separator: " "), maxChars: kokoroMax).map(\.count),
            [189, 292]
        )
    }

    func testLimitIsRespectedAndKeepsGermanTextComplete() {
        let text = String(repeating: """
            Größere Übungen für Jörg kosteten am 3. Mai ca. 20 Euro, weil die Straße \
            gesperrt war; trotzdem fuhr er weiter. Schön, dass du da bist! 
            """, count: 5).trimmingCharacters(in: .whitespacesAndNewlines)
        let words = text.split(whereSeparator: \.isWhitespace)
        // 40 is below the oversize splitter's usual 50-character search floor.
        for limit in [40, 120, 250] {
            let chunks = TextChunker.chunk(text, maxChars: limit)
            XCTAssertLessThanOrEqual(chunks.map(\.count).max() ?? 0, limit)
            XCTAssertEqual(chunks.flatMap { $0.split(whereSeparator: \.isWhitespace) }, words)
        }
    }

    func testHugeInputWithoutSentenceBoundariesIsLinear() {
        for (unit, count) in [("x", 4_000_000), ("donau ", 660_000)] {
            let text = String(repeating: unit, count: count)
            let started = Date()
            let chunks = TextChunker.chunk(text, maxChars: 200)
            XCTAssertLessThan(Date().timeIntervalSince(started), 30, unit)
            XCTAssertTrue(chunks.allSatisfy { $0.count <= 200 }, unit)
            XCTAssertEqual(
                chunks.joined().filter { $0 != " " }.count,
                text.filter { $0 != " " }.count, unit)
        }
    }

    func testOneCharacterWithManyMarksIsCutByUTF16Length() {
        let marks = String(repeating: "\u{301}", count: 1_000_000)
        let text = " x a" + marks + " 😀"
        let started = Date()
        let chunks = TextChunker.rangedChunks(text, maxChars: 400)
        XCTAssertLessThan(Date().timeIntervalSince(started), 10)
        XCTAssertGreaterThan(chunks.count, 600)
        for chunk in chunks {
            XCTAssertLessThanOrEqual(chunk.text.utf16.count, 1600)
            XCTAssertEqual((text as NSString).substring(with: NSRange(chunk.range)), chunk.text)
        }
        XCTAssertEqual(chunks.map(\.range.count).reduce(0, +), text.utf16.count - 2)
    }

    /// A cut by UTF-16 length keeps whole characters, emoji above all, together.
    func testUTF16CutFallsBetweenCharacters() {
        let family = "👩‍👩‍👧‍👦"
        let chunks = TextChunker.chunk(String(repeating: family, count: 500), maxChars: 400)
        XCTAssertGreaterThan(chunks.count, 2)
        XCTAssertTrue(chunks.joined().allSatisfy { String($0) == family })
        XCTAssertTrue(chunks.allSatisfy { $0.utf16.count <= 1600 && $0.first == Character(family) })
    }
}
