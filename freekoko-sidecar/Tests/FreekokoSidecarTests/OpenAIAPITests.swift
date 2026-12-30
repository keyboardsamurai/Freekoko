// Tests/FreekokoSidecarTests/OpenAIAPITests.swift
//
// The OpenAI-compatible endpoints, driven through a stub engine.

import AVFAudio
import Foundation
import XCTest

@testable import FreekokoSidecar

final class OpenAIAPITests: XCTestCase {

    private static let input = String(repeating: "The quick brown fox jumps. ", count: 8)
    private static var samples: [Float] { StubEngine.pcm(input.trimmingCharacters(in: .whitespaces)) }

    override func setUp() async throws {
        await replaceDefaultEngine(with: StubEngine(id: "kokoro", voices: ["v1", "af_nova", "am_echo", "bm_echo"].map {
            EngineVoice(id: $0, name: $0, language: "en-US")
        }))
    }

    private func speech(_ fields: [String: Any]) async throws -> Reply {
        let body = ["model": "tts-1", "input": Self.input, "voice": "v1"].merging(fields) { $1 }
        let json = try JSONSerialization.data(withJSONObject: body)
        return try await send("/v1/audio/speech", String(decoding: json, as: UTF8.self))
    }

    private func assertError(
        _ reply: Reply, _ status: Int, _ code: String, param: String?,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertEqual(reply.status, status, file: file, line: line)
        XCTAssertEqual(reply.headers["content-type"], "application/json", file: file, line: line)
        XCTAssertEqual(Set(reply.object.keys), ["error"], file: file, line: line)
        let error = reply.object["error"] as? [String: Any] ?? [:]
        XCTAssertEqual(Set(error.keys), ["message", "type", "param", "code"], file: file, line: line)
        XCTAssertEqual(error["code"] as? String, code, file: file, line: line)
        XCTAssertEqual(error["param"] as? String, param, file: file, line: line)
        XCTAssertEqual(
            error["type"] as? String, status < 500 ? "invalid_request_error" : "server_error",
            file: file, line: line
        )
        XCTAssertFalse((error["message"] as? String ?? "").isEmpty, file: file, line: line)
    }

    // MARK: - Formats

    func testWAVAndPCMCarryTheSameSamples() async throws {
        let expected = try WAVEncoder.encode(samples: Self.samples, sampleRate: 24000)
        let wav = try await speech(["response_format": "wav"])
        XCTAssertEqual(wav.status, 200)
        XCTAssertEqual(wav.headers["content-type"], "audio/wav")
        XCTAssertEqual(wav.headers["x-freekoko-model"], "kokoro")
        XCTAssertEqual(wav.headers["x-freekoko-voice"], "v1")
        XCTAssertNil(wav.headers["x-freekoko-format-fallback"])
        XCTAssertNil(wav.headers["access-control-allow-origin"])
        XCTAssertEqual(wav.data.prefix(4), Data("RIFF".utf8))
        XCTAssertEqual(wav.data, expected)

        let pcm = try await speech(["response_format": "pcm"])
        XCTAssertEqual(pcm.status, 200)
        XCTAssertEqual(pcm.headers["content-type"], "audio/pcm")
        XCTAssertEqual(pcm.data.count, Self.samples.count * 2)
        XCTAssertEqual(pcm.data, Data(expected.dropFirst(44)))
    }

    func testAACIsADTS() async throws {
        let reply = try await speech(["response_format": "aac"])
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.headers["content-type"], "audio/aac")
        let bytes = [UInt8](reply.data.prefix(2))
        XCTAssertEqual(bytes.first, 0xFF)
        XCTAssertEqual(try XCTUnwrap(bytes.last) & 0xF0, 0xF0)
    }

    /// The short one is less than a FLAC packet. `AudioExport` pads only below 256 frames.
    func testFLAC() async throws {
        for input in ["Hi", String(repeating: "a", count: 1000)] {
            let reply = try await speech(["input": input, "response_format": "flac"])
            XCTAssertEqual(reply.status, 200)
            XCTAssertEqual(reply.headers["content-type"], "audio/flac")
            XCTAssertEqual(reply.data.prefix(4), Data("fLaC".utf8))

            let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).flac")
            defer { try? FileManager.default.removeItem(at: file) }
            try reply.data.write(to: file)
            let wav = try await speech(["input": input, "response_format": "wav"])
            XCTAssertEqual(
                try AVAudioFile(forReading: file).length,
                AVAudioFramePosition(max(256, (wav.data.count - 44) / 2))
            )
        }
    }

    func testMP3AndNoFormatFallBackToWAV() async throws {
        for fields in [["response_format": "mp3"], ["response_format": NSNull()], [:]] as [[String: Any]] {
            let reply = try await speech(fields)
            XCTAssertEqual(reply.status, 200)
            XCTAssertEqual(reply.headers["content-type"], "audio/wav")
            XCTAssertEqual(reply.headers["x-freekoko-format-fallback"], "mp3")
            XCTAssertEqual(reply.data.prefix(4), Data("RIFF".utf8))
        }
    }

    func testOtherFormatsAreRejected() async throws {
        for format in ["opus", "ogg", ""] {
            assertError(
                try await speech(["response_format": format]), 400, "unsupported_format", param: "response_format"
            )
        }
    }

    // MARK: - Aliases

    func testModelAliases() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-openai"))
        for (model, expected) in [
            "tts-1": "kokoro", "tts-1-hd": "kokoro", "gpt-4o-mini-tts": "kokoro",
            "kokoro": "kokoro", "stub-openai": "stub-openai",
        ] {
            let reply = try await speech(["model": model])
            XCTAssertEqual(reply.status, 200, model)
            XCTAssertEqual(reply.headers["x-freekoko-model"], expected, model)
        }
        assertError(try await speech(["model": "nope"]), 400, "model_not_found", param: "model")
    }

    func testVoiceAliases() async throws {
        for (voice, expected) in [
            "bm_echo": "bm_echo",  // an exact id
            "nova": "af_nova",     // a loaded voice of that name
            "echo": "am_echo",     // the first of two
            "alloy": "v1",         // a stock name without a counterpart
        ] {
            let reply = try await speech(["voice": voice])
            XCTAssertEqual(reply.status, 200, voice)
            XCTAssertEqual(reply.headers["x-freekoko-voice"], expected, voice)
        }
        for voice in ["nobody", ""] {
            assertError(try await speech(["voice": voice]), 400, "voice_not_found", param: "voice")
        }
        // The stub cannot blend, which is a different answer from "unknown".
        assertError(try await speech(["voice": "v1+af_nova"]), 400, "invalid_voice", param: "voice")
    }

    // MARK: - Speed and limits

    func testSpeedIsClamped() async throws {
        for speed in [0.25, 4, 1e300, -1] {
            let reply = try await speech(["speed": speed])
            XCTAssertEqual(reply.status, 200, "\(speed)")
        }
    }

    func testInputLimits() async throws {
        let longest = try await speech(["input": String(repeating: "a", count: 8000)])
        XCTAssertEqual(longest.status, 200)
        assertError(
            try await speech(["input": String(repeating: "a", count: 8001)]), 400, "text_too_long", param: "input"
        )
        assertError(try await speech(["input": "  "]), 400, "text_empty", param: "input")
        assertError(try await speech(["input": "***"]), 400, "text_unpronounceable", param: "input")
        assertError(
            try await speech(["input": String(repeating: " ", count: 1024 * 1024)]), 400, "invalid_json", param: nil
        )
    }

    func testInputHasTheLimitsOfTTS() async throws {
        assertError(
            try await speech(["input": "Hi" + String(repeating: "[pause 10s]", count: 7)]),
            400, "invalid_param", param: "input"
        )
        // One character, but too long for one chunk.
        let stub = StubEngine(id: "stub-openai-marks")
        await EngineWrapper.shared.register(stub)
        let marks = "a" + String(repeating: "\u{301}", count: 5000)
        let reply = try await speech(["model": "stub-openai-marks", "voice": "v1", "input": marks])
        XCTAssertEqual(reply.status, 200)
        let lengths = await stub.receivedTexts.map(\.utf16.count)
        XCTAssertEqual(lengths, [1600, 1600, 1600, 201])
    }

    // MARK: - Errors

    func testMalformedBody() async throws {
        for body in ["{", #"{"model":"tts-1"}"#] {
            assertError(try await send("/v1/audio/speech", body), 400, "invalid_json", param: nil)
        }
    }

    func testUnloadedModelIs503() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-openai-unloaded", loaded: false))
        assertError(
            try await speech(["model": "stub-openai-unloaded", "voice": "nova"]),
            503, "model_not_loaded", param: "model"
        )
    }

    // MARK: - GET /v1/models

    func testModels() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-openai"))
        let reply = try await send("/v1/models")
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.object["object"] as? String, "list")
        let models = try XCTUnwrap(reply.object["data"] as? [[String: Any]])
        let registered = await EngineWrapper.shared.models.map(\.engine.id)
        XCTAssertEqual(models.compactMap { $0["id"] as? String }, registered + ["tts-1"])
        for model in models {
            XCTAssertEqual(Set(model.keys), ["id", "object", "created", "owned_by"])
            XCTAssertEqual(model["object"] as? String, "model")
            XCTAssertEqual(model["created"] as? Int, 0)
            XCTAssertEqual(model["owned_by"] as? String, "freekoko")
        }
    }
}
