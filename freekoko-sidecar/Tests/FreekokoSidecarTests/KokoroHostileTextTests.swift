// Tests/FreekokoSidecarTests/KokoroHostileTextTests.swift
//
// Text that Kokoro's frontend or token limit used to choke on. The tests
// that speak need FREEKOKO_TEST_RUN_ENGINE=1.

import Foundation
import XCTest

@testable import FreekokoSidecar

final class KokoroHostileTextTests: XCTestCase {

    func testSpeakableLeavesOrdinaryTextAlone() {
        for text in ["Hello, [Misaki](/misˈɑki/)!", "été, việt, größer 😀 [x] (y)", String(repeating: "a", count: 100)] {
            XCTAssertEqual(KokoroTTSEngine.speakable(text), text)
        }
        let marks = String(repeating: "\u{301}", count: 5000)
        XCTAssertEqual(Array(KokoroTTSEngine.speakable("e" + marks + "x" + marks).unicodeScalars), ["é", "x"])
        XCTAssertEqual(KokoroTTSEngine.speakable(String(repeating: "1a", count: 60)),
                       String(repeating: "1a", count: 50) + " " + String(repeating: "1a", count: 10))
        XCTAssertEqual(KokoroTTSEngine.speakable("😀 [a](b)"), "😀 [a] (b)")
    }

    func testOnlyMarksHaveNothingToPronounce() async throws {
        do {
            _ = try await speak(String(repeating: "\u{301}", count: 10))
            XCTFail("spoken")
        } catch is NothingToPronounceError {}
    }

    private func requireKokoro() async throws {
        let status = await EngineState.shared.ensureLoaded()
        try XCTSkipUnless(status.loaded, "Kokoro engine not loaded; set FREEKOKO_TEST_RUN_ENGINE=1.")
    }

    private func speak(_ text: String) async throws -> [Float] {
        try await KokoroTTSEngine().synthesize(text: text, voice: "af_heart", speed: 1, params: [:])
    }

    func testTextBeyondTheTokenLimitIsSpoken() async throws {
        try await requireKokoro()
        // The limit is 510 tokens. Words, and one without a space.
        for text in [String(repeating: "777777 ", count: 28), String(repeating: "WXYZ", count: 25)] {
            let samples = try await speak(text)
            XCTAssertGreaterThan(samples.count, 15 * 24_000)
            XCTAssertGreaterThan(samples.suffix(5 * 24_000).map(abs).max() ?? 0, 0.05, "speech to the end")
        }
    }

    func testTextThatOutgrowsTheTokenLimitDoesNotTearAStream() async throws {
        try await requireKokoro()
        let long = String(repeating: "777777 ", count: 28)
        let bodies: [[String: Any]] = [
            ["text": "Hello foo. [pause 1s] foo", "pronunciations": [["from": "foo", "to": long]]],
            ["text": "Hello. " + String(repeating: "777777 ", count: 30)],
        ]
        for body in bodies {
            let json = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
            let reply = try await send("/tts/stream", json)
            XCTAssertEqual(reply.status, 200)
            // Walk the frames: all announced ones must be there, and complete.
            var offset = 16
            var frames = 0
            while offset + 8 <= reply.data.count {
                offset += 8 + reply.data[(offset + 4)..<(offset + 8)].reduce(0) { $0 << 8 | Int($1) }
                frames += 1
            }
            XCTAssertEqual(offset, reply.data.count)
            XCTAssertEqual(String(frames), reply.headers["x-freekoko-total-chunks"])
        }
    }

    func testCombiningMarksAreFastAndLinksDoNotCrash() async throws {
        try await requireKokoro()
        let started = Date()
        for text in [
            "a" + String(repeating: "\u{301}", count: 5000), String(repeating: "x\u{301}\u{302}", count: 400),
            String(repeating: "1a", count: 40), String(repeating: "😀", count: 20) + " [a](b)",
        ] {
            let samples = try await speak(text)
            XCTAssertFalse(samples.isEmpty)
        }
        XCTAssertLessThan(Date().timeIntervalSince(started), 10)
    }
}
