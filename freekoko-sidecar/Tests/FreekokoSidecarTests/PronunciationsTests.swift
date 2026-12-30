// Tests/FreekokoSidecarTests/PronunciationsTests.swift
//
// Dictionary replacements, alone and through the endpoints, without a model.

import Foundation
import XCTest

@testable import FreekokoSidecar

final class PronunciationsTests: XCTestCase {

    private func apply(_ entries: [(String, String, Bool)], _ text: String) throws -> String {
        try XCTUnwrap(Pronunciations(entries.map {
            Pronunciation(from: $0.0, to: $0.1, ignoreCase: $0.2)
        })).apply(to: text)
    }

    func testWholeWordsOnly() throws {
        let entries = [("SQL", "sequel", false), ("C++", "see plus plus", false), ("Dr.", "Doktor", false)]
        XCTAssertEqual(
            try apply(entries, "SQL, MySQL SQLite SQL_1 (SQL) sql 😀SQL"),
            "sequel, MySQL SQLite SQL_1 (sequel) sql 😀sequel"
        )
        XCTAssertEqual(try apply(entries, "C++, C++. C++17 OC++ C"), "see plus plus, see plus plus. C++17 OC++ C")
        XCTAssertEqual(try apply(entries, "Dr. Ötker, Dr.Ötker, ÖDr. Dr"), "Doktor Ötker, Dr.Ötker, ÖDr. Dr")
    }

    func testIgnoreCaseIsPerEntryAndExactEntriesWin() throws {
        let entries = [("sql", "any", true), ("SQL", "exact", false), ("Nato", "N", false), ("straße", "way", true)]
        XCTAssertEqual(try apply(entries, "SQL Sql sql NATO Nato"), "exact any any NATO N")
        XCTAssertEqual(try apply(entries, "STRASSE Straße STRAẞE"), "way way way")
    }

    func testLongestWinsAndReplacementsAreNotRescanned() throws {
        XCTAssertEqual(
            try apply([("New", "old", false), ("New York", "NYC", false), ("NYC", "x", false)], "New York New NYC"),
            "NYC old x"
        )
        XCTAssertEqual(try apply([("a", "b", false), ("b", "a", false)], "a b a"), "b a b")
        XCTAssertEqual(try apply([("a", "first", false), ("a", "second", false)], "a"), "first")
        XCTAssertEqual(try apply([("a", #"$1 \0 $"#, false)], "a"), #"$1 \0 $"#)
    }

    // MARK: - HTTP

    private func post(
        _ path: String, _ text: String, model: String, _ pronunciations: Any
    ) async throws -> Reply {
        let body = try JSONSerialization.data(withJSONObject: [
            "model": model, "text": text, "pronunciations": pronunciations,
        ])
        return try await send(path, String(decoding: body, as: UTF8.self))
    }

    func testLimits() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-dict"))
        let entry = { (from: String, to: String) in ["from": from, "to": to] }
        let long = String(repeating: "x", count: 100)
        let accepted: [Any] = [
            [Any](), NSNull(), [entry(long, long + long)], [entry("a", "")],
            (0..<1000).map { entry("w\($0)", "x") },
        ]
        let refused: [Any] = [
            [entry("", "x")], [entry(" \n", "x")], [entry(long + "x", "x")], [entry("a", long + long + "x")],
            (0..<1001).map { entry("w\($0)", "x") },
            "x", 1, ["a": "b"], [["from": "a"]], [["from": 1, "to": "b"]], [NSNull()],
        ]
        for path in ["/tts", "/tts/stream", "/tts/plan"] {
            for (i, value) in accepted.enumerated() {
                let reply = try await post(path, "Hi", model: "stub-dict", value)
                XCTAssertEqual(reply.status, 200, "\(path) \(i)")
            }
            for (i, value) in refused.enumerated() {
                let reply = try await post(path, "Hi", model: "stub-dict", value)
                XCTAssertEqual(reply.status, 400, "\(path) \(i)")
                XCTAssertEqual(reply.errorCode, "invalid_param", "\(path) \(i)")
                XCTAssertEqual(reply.details, ["param": "pronunciations"], "\(path) \(i)")
            }
        }
    }

    func testReplacementsReachTheEngineButNotTheOffsets() async throws {
        let stub = StubEngine(id: "stub-dict-text")
        await EngineWrapper.shared.register(stub)
        let entries = [["from": "sql", "to": "sequel", "ignoreCase": true] as [String: Any]]
        _ = try await post("/tts", "Use SQL. [pause 1s] sql", model: "stub-dict-text", entries)
        let texts = await stub.receivedTexts
        XCTAssertEqual(texts, ["Use sequel.", "sequel"])
        let plan = try await post("/tts/plan", "Use SQL. [pause 1s] sql", model: "stub-dict-text", entries)
        let ends = (plan.object["chunks"] as? [[String: Int]])?.map { $0["end"] }
        XCTAssertEqual(ends, [8, 19, 23])
    }

    func testChunkThatOutgrowsTheLimitStaysOneFrame() async throws {
        let stub = StubEngine(id: "stub-dict-long", maxChunkChars: 20)
        await EngineWrapper.shared.register(stub)
        let entries = [["from": "ABC", "to": "alpha beta gamma delta"]]
        let reply = try await post("/tts/stream", "ABC", model: "stub-dict-long", entries)
        let pieces = TextChunker.chunk("alpha beta gamma delta", maxChars: 20)
        XCTAssertGreaterThan(pieces.count, 1)
        let texts = await stub.receivedTexts
        XCTAssertEqual(texts, pieces)
        let samples = pieces.map { StubEngine.pcm($0).count }.reduce(0, +) + (pieces.count - 1) * 3600
        XCTAssertEqual(reply.headers["x-freekoko-total-chunks"], "1")
        XCTAssertEqual(reply.data.count, 16 + 8 + samples * 4)
    }

    func testReplacingAllTextIsUnpronounceableOnlyWhenNothingElseIsSaid() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-dict-blank"))
        let entries = [["from": "um", "to": " "]]
        for path in ["/tts", "/tts/stream"] {
            let alone = try await post(path, "um", model: "stub-dict-blank", entries)
            XCTAssertEqual(alone.errorCode, "text_unpronounceable", path)
        }
        let reply = try await post("/tts/stream", "um [pause 1s] Hi", model: "stub-dict-blank", entries)
        XCTAssertEqual(reply.status, 200)
        let sampleCounts = [2400, 16_800, 20]
        XCTAssertEqual(reply.data.count, 16 + sampleCounts.reduce(0) { $0 + 8 + $1 * 4 })
    }

    // MARK: - Hostile dictionaries

    private func assertTooLong(_ reply: Reply, _ path: String, line: UInt = #line) {
        XCTAssertEqual(reply.status, 400, path, line: line)
        XCTAssertEqual(reply.errorCode, "invalid_param", path, line: line)
        XCTAssertEqual(reply.details, ["param": "pronunciations"], path, line: line)
    }

    func testReplacementsMayNotOutgrowTheChunkLimit() async throws {
        let stub = StubEngine(id: "stub-dict-grow")
        await EngineWrapper.shared.register(stub)
        let entries = [["from": "-", "to": String(repeating: "x", count: 200)]]
        for path in ["/tts", "/tts/stream", "/tts/plan"] {
            // 8 × 200 = 1600 = 4 × 400.
            let fits = try await post(path, String(repeating: "-", count: 8), model: "stub-dict-grow", entries)
            XCTAssertEqual(fits.status, 200, path)
            let before = await stub.receivedTexts.count
            let over = try await post(path, String(repeating: "-", count: 9), model: "stub-dict-grow", entries)
            assertTooLong(over, path)
            let after = await stub.receivedTexts.count
            XCTAssertEqual(after, before, "refused before synthesis")
        }
    }

    func testReplacementsMayNotOutgrowTheTextLimitOfTTS() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-dict-total"))
        let entries = [["from": "-", "to": String(repeating: "x", count: 200)]]
        // Eight per chunk: only the total can be too long.
        func text(_ chunks: Int) -> String {
            [String](repeating: "--------", count: chunks).joined(separator: "[pause 0.1s]")
        }
        for (path, chunks, status) in [
            ("/tts", 5, 200), ("/tts", 6, 400), ("/tts/stream", 6, 200), ("/tts/plan", 6, 200),
        ] {
            let reply = try await post(path, text(chunks), model: "stub-dict-total", entries)
            if status == 400 { assertTooLong(reply, path) } else { XCTAssertEqual(reply.status, status, path) }
        }
        // Over 8000 units without the dictionary's doing.
        let emoji = try await post("/tts", String(repeating: "😀", count: 5000), model: "stub-dict-total", entries)
        XCTAssertEqual(emoji.status, 200)
    }

    /// One chunk took 1.5 s when this was a regular expression.
    func testEntriesWithALongCommonPrefixAreFast() throws {
        let marks = { String(repeating: "\u{301}", count: $0) }
        let pronunciations = try XCTUnwrap(Pronunciations((0..<1000).map {
            Pronunciation(
                from: marks(98) + String(UnicodeScalar(0x4E00 + $0)!), to: "x", ignoreCase: $0 % 2 == 0
            )
        }))
        let text = "a" + marks(1599)
        let started = Date()
        XCTAssertEqual(pronunciations.apply(to: text), text)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.5)
    }

    // MARK: - An engine with its own limit

    func testPieceTheEngineFindsTooLongIsHalved() async throws {
        let stub = StubEngine(id: "stub-budget", budget: 100)
        await EngineWrapper.shared.register(stub)
        let entries = [["from": "foo", "to": String(repeating: "777777 ", count: 28)]]
        let reply = try await post("/tts/stream", "Hello foo. [pause 1s] foo", model: "stub-budget", entries)
        XCTAssertEqual(reply.status, 200)
        let texts = await stub.receivedTexts
        XCTAssertTrue(texts.allSatisfy { $0.count <= 100 })
        XCTAssertEqual(
            texts.joined(separator: " "),
            "Hello " + [String](repeating: "777777", count: 28).joined(separator: " ") + " . "
                + [String](repeating: "777777", count: 28).joined(separator: " ")
        )
        // Three frames: every piece, 0.15 s between those of a chunk, and the pause.
        let samples = texts.map { StubEngine.pcm($0).count }.reduce(0, +) + (texts.count - 2) * 3600 + 16_800
        XCTAssertEqual(reply.data.count, 16 + 3 * 8 + samples * 4)
    }

    /// Nothing before the header may turn into a torn stream.
    func testEngineThatRefusesAPieceFailsWithAStatus() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-refuse", budget: 100, halves: false))
        let entries = [["from": "foo", "to": String(repeating: "777777 ", count: 28)]]
        for path in ["/tts", "/tts/stream"] {
            let reply = try await post(path, "foo", model: "stub-refuse", entries)
            XCTAssertEqual(reply.status, 500, path)
            XCTAssertEqual(reply.errorCode, "synthesis_failed", path)
        }
    }

    func testHalvingWordsAndGivingUp() async throws {
        func render(_ text: String, depth: Int = 8, limit: Int) async throws -> ([String], [Float]) {
            var pieces: [String] = []
            let samples = try await renderInHalves(text, sampleRate: 1000, depth: depth) {
                if $0.count > limit { throw TextTooLongError() }
                pieces.append($0)
                return [1]
            }
            return (pieces, samples)
        }
        let word = try await render("abcdefgh", limit: 4)
        XCTAssertEqual(word.0, ["abcd", "efgh"])
        XCTAssertEqual(word.1, [1, 1], "no gap inside a word")
        let words = try await render("abc defgh", limit: 5)
        XCTAssertEqual(words.0, ["abc", "defgh"])
        XCTAssertEqual(words.1, [1] + [Float](repeating: 0, count: 150) + [1])
        let hopeless = try await render("abcd", depth: 1, limit: 0)
        XCTAssertEqual(hopeless.1, [Float](repeating: 0, count: 200))
    }
}
