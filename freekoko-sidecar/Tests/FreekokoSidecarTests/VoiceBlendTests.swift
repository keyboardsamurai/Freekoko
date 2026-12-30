// Tests/FreekokoSidecarTests/VoiceBlendTests.swift
//
// Voice expressions: grammar, HTTP errors, and one synthesis test that needs
// FREEKOKO_TEST_RUN_ENGINE=1.

import Foundation
import MLX
import XCTest

@testable import FreekokoSidecar

/// Checks voices as Kokoro does and records what it is asked to speak with.
private actor BlendingStubEngine: TTSEngine {
    nonisolated let id = "stub-blend"
    nonisolated let name = "Stub"
    nonisolated let sampleRate = 24000
    nonisolated let defaultVoice = "af_a"
    nonisolated let maxChunkChars = 400
    nonisolated let params: [ModelParam] = []
    private(set) var receivedVoices: [String] = []

    func load(assetsURL: URL) {}
    func isLoaded() -> Bool { true }
    func voices() -> [EngineVoice] { VoiceBlendTests.loaded }
    nonisolated func accepts(voice: String, loaded: [EngineVoice]) -> VoiceCheck {
        KokoroTTSEngine().accepts(voice: voice, loaded: loaded)
    }
    func synthesize(
        text: String, voice: String, speed: Float, params: [String: ParamValue]
    ) -> [Float] {
        receivedVoices.append(voice)
        return [0.1, 0.2]
    }
}

final class VoiceBlendTests: XCTestCase {

    fileprivate static let loaded =
        ["af_a", "am_b", "bf_c", "bm_d", "af_e", "x+y"].map {
            EngineVoice(id: $0, name: $0, language: "en-US")
        } + [EngineVoice(id: "odd", name: "odd", language: "en-US", blendable: false)]

    private func check(_ voice: String) -> VoiceCheck {
        VoiceBlend.check(voice, loaded: Self.loaded)
    }

    // MARK: - Grammar

    func testAcceptedExpressionsAndTheirCanonicalForm() throws {
        let long = String(repeating: "0", count: 120)
        for (expression, canonical) in [
            ("af_a", "af_a"),
            ("af_a*1", "af_a"),
            ("af_a * 0.3", "af_a"),
            ("odd*2", "odd"),
            ("x+y", "x+y"),
            ("af_a+am_b", "af_a*0.5+am_b*0.5"),
            ("am_b+af_a", "am_b*0.5+af_a*0.5"),
            ("  af_a * 3 +  am_b*2 ", "af_a*0.6+am_b*0.4"),
            ("af_a*0.6+am_b*0.4", "af_a*0.6+am_b*0.4"),
            ("af_a*100+am_b*100.0", "af_a*0.5+am_b*0.5"),
            ("af_a*0.01+am_b*0.99", "af_a*0.01+am_b*0.99"),
            ("af_a+am_b+bf_c", "af_a*0.333334+am_b*0.333333+bf_c*0.333333"),
            ("af_a+am_b+bf_c+bm_d", "af_a*0.25+am_b*0.25+bf_c*0.25+bm_d*0.25"),
            // A share too small to print keeps the smallest one that can be printed.
            ("af_a*100+am_b*0.\(long)1", "af_a*0.999999+am_b*0.000001"),
        ] {
            let result = check(expression)
            guard case .accepted(let voice) = result else {
                XCTFail("\(expression): \(result)")
                continue
            }
            XCTAssertEqual(voice, canonical, expression)
            XCTAssertEqual(check(voice), .accepted(voice), "canonical form is stable")
        }
    }

    func testWeightsAddUpToOne() throws {
        for expression in ["a*1+b*2+c*4", "a*0.1+b*0.7+c*33+d*99.9", "a*100+b*0.0000001+c*0.0000001"] {
            let terms = try VoiceBlend(expression).terms
            XCTAssertEqual(terms.map(\.millionths).reduce(0, +), 1_000_000, expression)
            XCTAssertTrue(terms.allSatisfy { $0.weight > 0 }, expression)
        }
    }

    func testBadGrammarIsInvalid() {
        for expression in [
            "+", "*", "af_a+", "+af_a", "af_a++am_b", "af_a+ +am_b", "*0.5", "af_a*", "af_a* +am_b",
            "af_a*0.5*2", "af_a**2", "0.5*af_a",
            "af_a*0+am_b", "af_a*0.000", "af_a*-1+am_b", "af_a*100.01+am_b", "af_a*101",
            "af_a*nan+am_b", "af_a*inf+am_b", "af_a*infinity", "af_a*1e1+am_b", "af_a*1E-1", "af_a*0x1",
            "af_a*.5", "af_a*5.", "af_a*0,5", "af_a*1 0", "af_a*\u{0661}",
            "af_a+af_a", "af_a*0.3 + am_b + af_a*0.2",
            "af_a+am_b+bf_c+bm_d+af_e",
            "af_a+odd",
            "af_a+am_b" + String(repeating: " ", count: 200),
        ] {
            guard case .invalid = check(expression) else {
                XCTFail("\(expression): \(check(expression))")
                continue
            }
        }
    }

    func testUnknownVoicesAreNamed() {
        XCTAssertEqual(check("nope"), .unknown("nope"))
        XCTAssertEqual(check(""), .unknown(""))
        XCTAssertEqual(check("af_a*0.5 + nope*0.5"), .unknown("nope"))
        XCTAssertEqual(check("nope*1"), .unknown("nope"))
        XCTAssertEqual(check("AF_A+am_b"), .unknown("AF_A"))
        let long = String(repeating: "n", count: 300)
        XCTAssertEqual(check(long), .unknown(long))
    }

    func testEnginesCannotBlendByDefault() {
        let engine = KartoffelEngine()
        let loaded = [EngineVoice(id: "a", name: "a", language: "de-DE"),
                      EngineVoice(id: "b", name: "b", language: "de-DE"),
                      EngineVoice(id: "c+d", name: "c", language: "de-DE")]
        XCTAssertEqual(engine.accepts(voice: "a", loaded: loaded), .accepted("a"))
        XCTAssertEqual(engine.accepts(voice: "c+d", loaded: loaded), .accepted("c+d"))
        XCTAssertEqual(engine.accepts(voice: "nope", loaded: loaded), .unknown("nope"))
        for voice in ["a+b", "a*1", "nope+a"] {
            XCTAssertEqual(engine.accepts(voice: voice, loaded: loaded),
                           .invalid("Model 'kartoffel-nano' cannot blend voices."))
        }
    }

    // MARK: - HTTP

    func testBlendIsSynthesisedAndReportedInCanonicalForm() async throws {
        let engine = BlendingStubEngine()
        await EngineWrapper.shared.register(engine)
        for path in ["/tts", "/tts/stream"] {
            let reply = try await send(
                path, #"{"text":"Hi","model":"stub-blend","voice":"af_a*3 + am_b*2"}"#
            )
            XCTAssertEqual(reply.status, 200)
            XCTAssertEqual(reply.headers["x-freekoko-voice"], "af_a*0.6+am_b*0.4")
        }
        let received = await engine.receivedVoices
        XCTAssertEqual(received, ["af_a*0.6+am_b*0.4", "af_a*0.6+am_b*0.4"])

        let voices = try await send("/voices?model=stub-blend")
        XCTAssertEqual(voices.array.compactMap { $0["id"] as? String }, Self.loaded.map(\.id))
        XCTAssertNil(voices.array.first?["blendable"])
    }

    func testVoiceErrors() async throws {
        await EngineWrapper.shared.register(BlendingStubEngine())
        await EngineWrapper.shared.register(StubEngine(id: "stub-no-blend"))
        for (model, voice, code, named) in [
            ("stub-blend", "af_a + nope*2", "voice_not_found", "nope"),
            ("stub-blend", "nope", "voice_not_found", "nope"),
            ("stub-blend", "af_a*0+am_b", "invalid_voice", "af_a*0+am_b"),
            ("stub-blend", "af_a+", "invalid_voice", "af_a+"),
            ("stub-no-blend", "v1+v2", "invalid_voice", "v1+v2"),
            ("stub-no-blend", "nope", "voice_not_found", "nope"),
        ] {
            for path in ["/tts", "/tts/stream", "/tts/plan"] {
                let reply = try await send(path, #"{"text":"Hi","model":"\#(model)","voice":"\#(voice)"}"#)
                XCTAssertEqual(reply.status, 400, "\(path) \(voice)")
                XCTAssertEqual(reply.errorCode, code, "\(path) \(voice)")
                XCTAssertEqual(reply.details, ["voice": named], "\(path) \(voice)")
            }
        }
    }

    // MARK: - Engine-backed

    func testKokoroSpeaksABlend() async throws {
        let status = await EngineState.shared.ensureLoaded()
        try XCTSkipUnless(status.loaded, "Kokoro engine not loaded; set FREEKOKO_TEST_RUN_ENGINE=1.")

        let engine = KokoroTTSEngine()
        let voices = await engine.voices()
        XCTAssertTrue(voices.allSatisfy(\.blendable))

        func speak(_ requested: String) async throws -> [Float] {
            guard case .accepted(let voice) = engine.accepts(voice: requested, loaded: voices) else {
                throw StubError()
            }
            // The decoder adds noise; the same noise each time leaves only the voice to differ.
            MLX.seed(7)
            return try await engine.synthesize(
                text: "The quick brown fox jumps over the lazy dog.", voice: voice, speed: 1, params: [:]
            )
        }
        let heart = try await speak("af_heart")
        let adam = try await speak("am_adam")
        let blend = try await speak("af_heart+am_adam")
        let single = try await speak("af_heart*1")
        let nearlyHeart = try await speak("af_heart*100+am_adam*0.0001")

        XCTAssertGreaterThan(blend.count, 24000)
        XCTAssertTrue(blend.allSatisfy(\.isFinite))
        XCTAssertGreaterThan(blend.map(abs).max() ?? 0, 0.05)
        XCTAssertTrue(blend != heart)
        XCTAssertTrue(blend != adam)
        XCTAssertTrue(single == heart)
        XCTAssertEqual(Double(nearlyHeart.count), Double(heart.count), accuracy: 1200)

        // Never the silent fallback to the default voice.
        for voice in ["af_heart+nope", "nope+af_heart", "nope"] {
            do {
                _ = try await engine.synthesize(text: "Hi.", voice: voice, speed: 1, params: [:])
                XCTFail("\(voice) was spoken")
            } catch {}
        }
    }
}
