// Tests/FreekokoSidecarTests/TestSupport.swift
//
// A stub engine and an HTTP client for tests that need no model.

import Foundation
import XCTest

@testable import FreekokoSidecar

struct StubError: Error {}

/// Returns a ramp whose length depends on the chunk, and records its texts and params.
/// Text starting with "*" has nothing to pronounce. `delay` is per chunk. Text over
/// `budget` characters is too long: halved like Kokoro does, or refused.
actor StubEngine: TTSEngine {
    nonisolated let id: String
    nonisolated let name = "Stub"
    nonisolated let sampleRate: Int
    nonisolated let defaultVoice = "v1"
    nonisolated let maxChunkChars: Int
    nonisolated let params = [
        ModelParam(
            id: "emotion", label: "Emotion", kind: "enum",
            options: ["neutral", "happy"], defaultValue: .string("neutral")
        ),
        ModelParam(
            id: "strength", label: "Strength", kind: "number",
            min: 0, max: 1, step: 0.05, defaultValue: .number(1)
        ),
    ]
    private let failsToLoad: Bool
    private let delay: Duration
    private let budget: Int
    private let halves: Bool
    private var loaded: Bool
    private let voiceList: [EngineVoice]
    private(set) var receivedParams: [[String: ParamValue]] = []
    private(set) var receivedTexts: [String] = []

    init(
        id: String, sampleRate: Int = 24000, maxChunkChars: Int = 400,
        loaded: Bool = true, failsToLoad: Bool = false, delay: Duration = .zero,
        budget: Int = .max, halves: Bool = true,
        voices: [EngineVoice] = [
            EngineVoice(id: "v1", name: "One", language: "de-DE", gender: "Female", quality: "A",
                        description: "Warm", recommended: true),
            EngineVoice(id: "v2", name: "Two", language: "de-DE"),
        ]
    ) {
        self.id = id
        self.sampleRate = sampleRate
        self.maxChunkChars = maxChunkChars
        self.loaded = loaded
        self.failsToLoad = failsToLoad
        self.delay = delay
        self.budget = budget
        self.halves = halves
        self.voiceList = voices
    }

    func load(assetsURL: URL) async throws {
        if failsToLoad { throw StubError() }
        loaded = true
    }

    func isLoaded() -> Bool { loaded }

    func voices() -> [EngineVoice] { loaded ? voiceList : [] }

    static func pcm(_ text: String) -> [Float] {
        (0..<(text.count * 10)).map { Float($0 % 100) / 200 }
    }

    func synthesize(
        text: String, voice: String, speed: Float, params: [String: ParamValue]
    ) async throws -> [Float] {
        guard halves else { return try await render(text, params) }
        return try await renderInHalves(text, sampleRate: sampleRate) { try await render($0, params) }
    }

    private func render(_ text: String, _ params: [String: ParamValue]) async throws -> [Float] {
        if text.count > budget { throw TextTooLongError() }
        if text.hasPrefix("*") { throw NothingToPronounceError() }
        receivedParams.append(params)
        receivedTexts.append(text)
        // Not cancellable, like a running inference.
        if delay > .zero { await Task { try? await Task.sleep(for: delay) }.value }
        return Self.pcm(text)
    }
}

struct Reply: Sendable {
    let status: Int
    let headers: [String: String]
    let data: Data

    var object: [String: Any] {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
    var array: [[String: Any]] {
        (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] ?? []
    }
    var errorCode: String? { object["error"] as? String }
    var details: [String: String]? { object["details"] as? [String: String] }
}

extension XCTestCase {

    /// GET when `json` is nil, else POST.
    func send(_ path: String, _ json: String? = nil) async throws -> Reply {
        try await TestServer.withServer { port in
            var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)\(path)")!)
            if let json {
                request.httpMethod = "POST"
                request.httpBody = Data(json.utf8)
            }
            let (data, response) = try await URLSession.shared.data(for: request)
            let http = try XCTUnwrap(response as? HTTPURLResponse)
            var headers: [String: String] = [:]
            for (key, value) in http.allHeaderFields {
                headers["\(key)".lowercased()] = "\(value)"
            }
            return Reply(status: http.statusCode, headers: headers, data: data)
        }
    }

    /// Put a stub in Kokoro's place for this test only.
    func replaceDefaultEngine(with stub: StubEngine) async {
        let original = await EngineWrapper.shared.defaultModel.engine
        addTeardownBlock { await EngineWrapper.shared.register(original) }
        await EngineWrapper.shared.register(stub)
    }
}
