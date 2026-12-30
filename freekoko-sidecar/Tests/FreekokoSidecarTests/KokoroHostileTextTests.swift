// Tests/FreekokoSidecarTests/KokoroHostileTextTests.swift
//
// Text that Kokoro's frontend or token limit used to choke on. The tests
// that speak need FREEKOKO_TEST_RUN_ENGINE=1.

import Foundation
import KokoroVoiceShared
import XCTest

@testable import FreekokoSidecar

final class KokoroHostileTextTests: XCTestCase {

    func testSpeakableLeavesOrdinaryTextAlone() {
        for text in ["Hello, [Misaki](/misˈɑki/)!", "été, việt, größer 😀 [x] (y)", String(repeating: "a", count: 62),
                     "Unlisted" + String(repeating: "WordAfterWord", count: 7), String(repeating: "WXYZ", count: 25),
                     "[Misaki](/misˈɑki/)'s ([docs](https://example.com/a b)) [really](2)",
                     "9223372036854775807, 1,234,567.25, 1.2.3, -0.5 and .5", "3." + String(repeating: "14159", count: 12)] {
            XCTAssertEqual(KokoroTTSEngine.speakable(text), text)
        }
        let marks = String(repeating: "\u{301}", count: 5000)
        XCTAssertEqual(Array(KokoroTTSEngine.speakable("e" + marks + "x" + marks).unicodeScalars), ["é", "x"])
        XCTAssertEqual(KokoroTTSEngine.speakable(String(repeating: "1a", count: 60)),
                       String(repeating: "1a", count: 50) + " " + String(repeating: "1a", count: 10))
        XCTAssertEqual(KokoroTTSEngine.speakable("😀 [a](b)"), "😀 [a] (b)")
        XCTAssertEqual(KokoroTTSEngine.speakable("one\r\ntwo\u{2028}three\n\nfour"), "one two three  four")
    }

    func testSpeakableLimitsWordsAsTheFrontendReadsThem() {
        let a62 = String(repeating: "a", count: 62)
        XCTAssertEqual(KokoroTTSEngine.speakable(a62 + "aaa"), a62 + " aaa")
        // The target of a link is not read, and its white space joins nothing.
        XCTAssertEqual(KokoroTTSEngine.speakable("\(a62)[bb]( )c"), "\(a62)[ bb]( )c")
        let unit = String(repeating: "1a", count: 47) + "[1]( )"
        let linked = KokoroTTSEngine.speakable(String(repeating: unit, count: 4))
        let read = linked.replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]( )", with: "")
        XCTAssertEqual(read.filter { $0 != " " }.count, 380)
        XCTAssertEqual(read.split(separator: " ").map(\.count), [100, 100, 100, 80])
    }

    func testSpeakableTakesNumbersBeyondTheFrontendsIntegersApart() {
        XCTAssertEqual(KokoroTTSEngine.speakable("9223372036854775808.5"),
                       "9 2 2 3 3 7 2 0 3 6 8 5 4 7 7 5 8 0 8 .5")
        XCTAssertEqual(KokoroTTSEngine.speakable("1.1" + String(repeating: "0", count: 63) + ".5"),
                       "1.1" + String(repeating: " 0", count: 63) + " .5")
        for text in [overlongDecimal, "9" + String(repeating: ",999", count: 9) + ".5"] {
            let once = KokoroTTSEngine.speakable(text)
            XCTAssertFalse(once.contains("99"))
            XCTAssertEqual(KokoroTTSEngine.speakable(once), once)
        }
    }

    /// 360 digits and a fraction once the frontend has dropped the links: infinite as a Double.
    private let overlongDecimal = String(repeating: "[" + String(repeating: "9", count: 90) + "]( )", count: 4) + ".5"

    func testOnlyMarksHaveNothingToPronounce() async throws {
        do {
            _ = try await speak(String(repeating: "\u{301}", count: 10))
            XCTFail("spoken")
        } catch is NothingToPronounceError {}
        for text in ["... ?! —", "…", "\n", "\u{200b}"] {
            do {
                _ = try await speak(text)
                XCTFail("spoken: \(text)")
            } catch is NothingToPronounceError {}
        }
    }

    func testSignsWithoutAReadingHaveNothingToPronounce() async throws {
        try await requireKokoro()
        for text in ["***", "@ @", "$"] {
            do {
                _ = try await speak(text)
                XCTFail("spoken: \(text)")
            } catch is NothingToPronounceError {}
        }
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

    // The vendored frontend and model on their own, without `speakable`. Without
    // their patches most of these end the test process.

    private func speakRaw(_ text: String, voice: String = "af_heart", speed: Float = 1) async throws -> [Float] {
        try await KokoroEngine.shared.generateAudio(text: text, voiceId: voice, speed: speed)
    }

    func testNumbersBeyondTheFrontendsIntegersAreRead() async throws {
        try await requireKokoro()
        for text in [
            "9223372036854775808.5", "9223372036854775807.5", "$9223372036854775807.99",
            "1" + String(repeating: "0", count: 63) + ".5.5",
        ] {
            let raw = try await speakRaw(text)
            XCTAssertGreaterThan(raw.count, 3 * 24_000)
            let samples = try await speak(text)
            XCTAssertGreaterThan(samples.count, 3 * 24_000)
        }
        // Read digit by digit, so it exceeds the token limit; an error, not a crash.
        do {
            _ = try await speakRaw(overlongDecimal)
            XCTFail("spoken")
        } catch is KokoroEngineError {}
        let samples = try await speak(overlongDecimal)
        XCTAssertGreaterThan(samples.count, 30 * 24_000)
    }

    func testAWordBeyondThePositionTableIsReadInPieces() async throws {
        try await requireKokoro()
        // The network says at most 49 phonemes at a time, however long the word.
        let word = String(repeating: "xqzv", count: 15) + "xq"
        let one = try await speakRaw(word)
        let three = try await speakRaw(word + word + word)
        XCTAssertGreaterThan(three.count, one.count * 2)
    }

    func testLinkedPartsDoNotMakeOneLongWord() async throws {
        try await requireKokoro()
        let unit = String(repeating: "1a", count: 47)
        func time(_ text: String) async -> TimeInterval {
            let started = Date()
            _ = try? await speakRaw(text)  // over the token limit, so only the frontend runs
            return Date().timeIntervalSince(started)
        }
        _ = await time("Hello.")
        let control = await time(String(repeating: unit + "1 ", count: 4))
        for joint in ["[1]( )", "1\n"] {
            let joined = await time(String(repeating: unit + joint, count: 4))
            XCTAssertLessThan(joined, control * 4)
        }
    }

    func testALineBreakSeparatesWords() async throws {
        try await requireKokoro()
        let expected = try await speakRaw("Buy milk Call mother").count
        let raw = try await speakRaw("Buy milk\nCall mother").count
        let guarded = try await speak("Buy milk\nCall mother").count
        XCTAssertEqual(raw, expected)
        XCTAssertEqual(guarded, expected)
        _ = try await speakRaw(String(repeating: "😀", count: 20) + " [a](b)")
    }

    func testPredictedLengthIsLimited() async throws {
        try await requireKokoro()
        // The API's slowest speed is 0.5, where 400 characters stay below the limit
        // of 3000 frames (600 samples each). Only a lower one gets there.
        let text = String(repeating: "The quick brown fox jumps over the lazy dog, again and again. ", count: 6)
        let slow = try await speakRaw(text, speed: 0.5)
        XCTAssertGreaterThan(slow.count, 1000 * 600)
        do {
            _ = try await speakRaw(text, speed: 0.2)
            XCTFail("spoken in one piece")
        } catch is KokoroEngineError {}
        let samples = try await KokoroTTSEngine().synthesize(text: text, voice: "af_heart", speed: 0.2, params: [:])
        XCTAssertGreaterThan(samples.count, 3000 * 600)
    }

    func testAlternatingVariantsKeepTheirFrontends() async throws {
        try await requireKokoro()
        func time(_ voices: [String]) async throws -> TimeInterval {
            let started = Date()
            for voice in voices { _ = try await speakRaw("Hello.", voice: voice) }
            return Date().timeIntervalSince(started)
        }
        _ = try await time(["af_heart", "bf_emma"])
        let same = try await time(Array(repeating: "af_heart", count: 6))
        let alternating = try await time(["bf_emma", "af_heart", "bf_emma", "af_heart", "bf_emma", "af_heart"])
        XCTAssertLessThan(alternating, same * 2)
    }
}
