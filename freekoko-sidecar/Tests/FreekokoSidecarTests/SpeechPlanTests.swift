// Tests/FreekokoSidecarTests/SpeechPlanTests.swift
//
// Chunk offsets, pause markup and POST /tts/plan, without a model.

import Foundation
import XCTest

@testable import FreekokoSidecar

final class SpeechPlanTests: XCTestCase {

    private func collapsed(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private func slice(_ text: String, _ range: Range<Int>) -> String {
        (text as NSString).substring(with: NSRange(location: range.lowerBound, length: range.count))
    }

    /// Every chunk's range must cover exactly its text, in order.
    private func assertRangesMatch(_ text: String, limit: Int, line: UInt = #line) {
        var previousEnd = 0
        for chunk in SpeechPlan(text: text, maxChunkChars: limit).chunks {
            XCTAssertGreaterThanOrEqual(chunk.range.lowerBound, previousEnd, line: line)
            previousEnd = chunk.range.upperBound
            let source = slice(text, chunk.range)
            switch chunk.content {
            case .speech(let speech):
                XCTAssertEqual(collapsed(source), collapsed(speech), line: line)
                XCTAssertEqual(source, source.trimmingCharacters(in: .whitespacesAndNewlines), line: line)
            case .pause:
                XCTAssertTrue(source.lowercased().hasPrefix("[pause") && source.hasSuffix("]"), line: line)
            }
        }
        // What lies outside the ranges is whitespace only.
        var rest = text as NSString
        for chunk in SpeechPlan(text: text, maxChunkChars: limit).chunks.reversed() {
            rest = rest.replacingCharacters(
                in: NSRange(location: chunk.range.lowerBound, length: chunk.range.count), with: ""
            ) as NSString
        }
        XCTAssertEqual(collapsed(rest as String), "", line: line)
    }

    private func contents(_ text: String, limit: Int = 400) -> [SpeechPlan.Content] {
        SpeechPlan(text: text, maxChunkChars: limit).chunks.map(\.content)
    }

    // MARK: - Offsets

    func testRangesCoverTheSourceText() {
        let texts = [
            "Hello, world.",
            " \n\t 😀 Hi there.  \r\n\r\n  Second   sentence 👩‍👩‍👧‍👦 here!\n𝒳 is a letter. ",
            String(repeating: "Größere Übungen, für Jörg; 😀 kosten \u{65}\u{301}twas. \n\n", count: 20),
            "  " + String(repeating: "👍🏽", count: 95) + "  x " + String(repeating: "donau ", count: 60),
            String(repeating: "alpha beta,   gamma ", count: 30) + "[pause 1s]\n tail 😀 [PAUSE 20 ms] end ",
        ]
        for text in texts {
            for limit in [5, 40, 100, 400] { assertRangesMatch(text, limit: limit) }
        }
    }

    func testOffsetsAreUTF16OfTheTextAsSent() {
        let chunks = SpeechPlan(text: "  😀 Hi. [pause 0.8s] Yes", maxChunkChars: 400).chunks
        XCTAssertEqual(chunks, [
            .init(content: .speech("😀 Hi."), range: 2..<8),
            .init(content: .pause(milliseconds: 800), range: 9..<21),
            .init(content: .speech("Yes"), range: 22..<25),
        ])
    }

    /// Both take well under a second; quadratic work would take minutes.
    func testHugeInputsPlanInLinearTime() {
        for (unit, count, expected) in [
            ("[pause 1s]", 400_000, 400_000), ("ä[pause 1s] ", 100_000, 200_000),
            ("[pause ", 100_000, nil), ("Ein Satz. ", 100_000, nil),
        ] as [(String, Int, Int?)] {
            let started = Date()
            let plan = SpeechPlan(text: String(repeating: unit, count: count), maxChunkChars: 200)
            XCTAssertLessThan(Date().timeIntervalSince(started), 20, unit)
            if let expected { XCTAssertEqual(plan.chunks.count, expected, unit) }
        }
        for junk in [" ", "1", "1.1"] {
            let started = Date()
            let text = "[pause 1" + String(repeating: junk, count: 1_000_000)
            XCTAssertEqual(SpeechPlan(text: text, maxChunkChars: 200).totalPauseMilliseconds, 0)
            XCTAssertLessThan(Date().timeIntervalSince(started), 20, junk)
        }
    }

    // MARK: - Pause markup

    func testPausesAtTheEdgesAndNextToEachOther() {
        XCTAssertEqual(contents("[pause 1s]Hi[pause 500ms] [Pause  2.5 S]there.[pause 1s]"), [
            .pause(milliseconds: 1000), .speech("Hi"), .pause(milliseconds: 500),
            .pause(milliseconds: 2500), .speech("there."), .pause(milliseconds: 1000),
        ])
    }

    func testPauseLengthsAreClamped() {
        XCTAssertEqual(contents("[pause 0s][pause 99ms][pause 11s][pause \(String(repeating: "9", count: 20))s]"), [
            .pause(milliseconds: 100), .pause(milliseconds: 100),
            .pause(milliseconds: 10_000), .pause(milliseconds: 10_000),
        ])
        XCTAssertEqual(SpeechPlan.pauseSamples(milliseconds: 800, sampleRate: 24000), 12_000)
        XCTAssertEqual(SpeechPlan.pauseSamples(milliseconds: 350, sampleRate: 24000), 1200)
        XCTAssertEqual(SpeechPlan.pauseSamples(milliseconds: 100, sampleRate: 24000), 1200)
        XCTAssertEqual(SpeechPlan.pauseSamples(milliseconds: 1000, sampleRate: 22050), 15_435)
    }

    func testAMissingUnitMeansSeconds() {
        XCTAssertEqual(contents("[pause 5]Hi[Pause 0.8]you[pause 800]"), [
            .pause(milliseconds: 5000), .speech("Hi"), .pause(milliseconds: 800),
            .speech("you"), .pause(milliseconds: 10_000),
        ])
    }

    func testMalformedMarkupStaysLiteral() {
        for text in [
            "[pause]", "[pause 1 ]", "[pause1]", "[pause1s]", "[pause -1s]", "[pause 1.s]", "[pause .5s]",
            "[pause 1,5s]", "[pause 1 min]", "[ pause 1s]", "[pause 1s ]", "[pause 1s", "[pause ٣s]",
        ] {
            XCTAssertEqual(contents(text), [.speech(text)])
        }
    }

    /// Such a number used to exhaust ICU's stack and so hide the pause after it.
    func testOverlongMarkupStaysLiteralAndHidesNothing() {
        for junk in ["1", " ", "1.1"] {
            let text = "[pause 1" + String(repeating: junk, count: 300_000) + "s]"
            let plan = SpeechPlan(text: text + "[pause 2s]", maxChunkChars: 400)
            XCTAssertEqual(plan.totalPauseMilliseconds, 2000, junk)
        }
        XCTAssertEqual(contents("[pause 0.\(String(repeating: "3", count: 20))s]"), [.pause(milliseconds: 333)])
    }

    // MARK: - HTTP

    private func json(_ object: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    private func frames(_ data: Data) -> [[Float]] {
        var frames: [[Float]] = []
        var offset = 16
        while offset < data.count {
            let length = Int(data[(offset + 4)..<(offset + 8)].reduce(UInt32(0)) { $0 << 8 | UInt32($1) })
            let body = data.subdata(in: (offset + 8)..<(offset + 8 + length))
            frames.append(body.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) })
            offset += 8 + length
        }
        return frames
    }

    func testPlanHasTheResponseShapeOfTheContract() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-plan", sampleRate: 22050))
        let reply = try await send("/tts/plan", json([
            "model": "stub-plan", "text": " Hi. [pause 800ms] 😀 Yes",
        ]))
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.object as NSDictionary, [
            "model": "stub-plan", "sampleRate": 22050, "gapMs": 150,
            "chunks": [
                ["index": 0, "start": 1, "end": 4],
                ["index": 1, "start": 5, "end": 18, "pauseMs": 800],
                ["index": 2, "start": 19, "end": 25],
            ],
        ] as NSDictionary)
    }

    func testPlanStreamAndWAVAgree() async throws {
        let stub = StubEngine(id: "stub-agree", maxChunkChars: 60)
        await EngineWrapper.shared.register(stub)
        let text = "[pause 1s] " + String(repeating: "The quick brown fox jumps. ", count: 9)
            + "[pause 0.2s][pause 2s] The end, SQL. "
        let body = try json([
            "model": "stub-agree", "text": text, "pronunciations": [["from": "SQL", "to": "sequel"]],
        ])
        let plan = try await send("/tts/plan", body)
        let planned = try XCTUnwrap(plan.object["chunks"] as? [[String: Int]])
        let afterPlan = await stub.receivedTexts
        XCTAssertEqual(afterPlan, [], "a plan synthesises nothing")

        let stream = try await send("/tts/stream", body)
        let received = frames(stream.data)
        XCTAssertEqual(received.count, planned.count)
        XCTAssertEqual(stream.headers["x-freekoko-total-chunks"], String(planned.count))
        for (frame, chunk) in zip(received, planned) {
            guard let pause = chunk["pauseMs"] else { continue }
            XCTAssertEqual(frame, [Float](repeating: 0, count: max(pause - 300, 50) * 24))
        }
        XCTAssertEqual(planned.compactMap { $0["pauseMs"] }, [1000, 200, 2000])

        let wav = try await send("/tts", body)
        XCTAssertEqual(wav.data, try WAVEncoder.encode(
            samples: Array(received.joined(separator: [Float](repeating: 0, count: 3600))),
            sampleRate: 24000
        ))
    }

    func testSingleSpeechChunkFailsBeforeTheHeader() async throws {
        let stub = StubEngine(id: "stub-single")
        await EngineWrapper.shared.register(stub)
        for path in ["/tts", "/tts/stream"] {
            let reply = try await send(path, json([
                "model": "stub-single", "text": "[pause 1s] *** [pause 1s]",
            ]))
            XCTAssertEqual(reply.status, 400, path)
            XCTAssertEqual(reply.errorCode, "text_unpronounceable", path)
        }
        let reply = try await send("/tts/stream", json([
            "model": "stub-single", "text": "[pause 1s] Hi [pause 1s]",
        ]))
        let pause = [Float](repeating: 0, count: 16_800)
        XCTAssertEqual(frames(reply.data), [pause, StubEngine.pcm("Hi"), pause])
        let texts = await stub.receivedTexts
        XCTAssertEqual(texts, ["Hi"], "synthesised once")
    }

    func testTextWithNothingToSay() async throws {
        let stub = StubEngine(id: "stub-empty")
        await EngineWrapper.shared.register(stub)
        for path in ["/tts", "/tts/stream", "/tts/plan"] {
            for (text, code) in [
                ("  ", "text_empty"), ("", "text_empty"),
                ("[pause 1s]", "text_unpronounceable"), (" [pause 1s]\n[pause 2s] ", "text_unpronounceable"),
                ("... ?!", "text_unpronounceable"), ("\u{2026} [pause 1s] \u{2014}", "text_unpronounceable"),
            ] {
                let reply = try await send(path, json(["model": "stub-empty", "text": text]))
                XCTAssertEqual(reply.status, 400, "\(path) \(text)")
                XCTAssertEqual(reply.errorCode, code, "\(path) \(text)")
            }
        }
        let texts = await stub.receivedTexts
        XCTAssertEqual(texts, [])
        // Something to say: a digit, spoken signs, an entry of the dictionary, other speech.
        for body in [
            ["text": "7"], ["text": "%"], ["text": "&"], ["text": "\u{20AC}"], ["text": "\u{1F600}"], ["text": "\u{8A9E}"],
            ["text": "?!", "pronunciations": [["from": "?!", "to": "what"]]],
            ["text": "... [pause 1s] Hi"],
        ] as [[String: Any]] {
            let reply = try await send("/tts/stream", json(body.merging(["model": "stub-empty"]) { $1 }))
            XCTAssertEqual(reply.status, 200, "\(body)")
        }
    }

    func testOnlyTTSCapsTheTotalPause() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-cap"))
        let sixty = "Hi" + String(repeating: "[pause 10s]", count: 6)
        for (text, path, status) in [
            (sixty, "/tts", 200), (sixty + "[pause 0.1s]", "/tts", 400),
            (sixty + "[pause 0.1s]", "/tts/stream", 200), (sixty + "[pause 0.1s]", "/tts/plan", 200),
        ] {
            let reply = try await send(path, json(["model": "stub-cap", "text": text]))
            XCTAssertEqual(reply.status, status, path)
            if status == 400 {
                XCTAssertEqual(reply.errorCode, "invalid_param")
                XCTAssertEqual(reply.details, ["param": "text"])
            }
        }
    }

    func testStreamAndPlanCapTheTotalPauseAtOneHour() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-hour"))
        let hour = "Hi" + String(repeating: "[pause 10s]", count: 360)
        let accepted = try await send("/tts/plan", json(["model": "stub-hour", "text": hour]))
        XCTAssertEqual(accepted.status, 200)
        for path in ["/tts/plan", "/tts/stream"] {
            let reply = try await send(path, json(["model": "stub-hour", "text": hour + "[pause 0.1s]"]))
            XCTAssertEqual(reply.status, 400, path)
            XCTAssertEqual(reply.errorCode, "invalid_param", path)
            XCTAssertEqual(reply.details, ["param": "text"], path)
        }
    }

    func testBodyLimitOfTTSIs1MB() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-body"))
        for (padding, status) in [(1000 * 1024, 200), (1025 * 1024, 400)] {
            let body = try json(["model": "stub-body", "text": "Hi"])
                + String(repeating: " ", count: padding)
            let reply = try await send("/tts", body)
            XCTAssertEqual(reply.status, status)
        }
    }

    func testLargestDictionaryOfTheAppFitsTTS() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-dictionary"))
        let entries = (0..<500).map { index in
            [
                "from": String(format: "%03d", index) + String(repeating: "語", count: 97),
                "to": String(repeating: "語", count: 200),
            ]
        }
        let body = try json(["model": "stub-dictionary", "text": "Hi", "pronunciations": entries])
        XCTAssertGreaterThan(body.utf8.count, 256 * 1024)
        let reply = try await send("/tts", body)
        XCTAssertEqual(reply.status, 200)
    }
}
