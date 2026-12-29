// Tests/FreekokoSidecarTests/ModelAPITests.swift
//
// Multi-model HTTP behaviour, driven through a stub engine so it needs no MLX.

import Foundation
import NIOCore
import XCTest

@testable import FreekokoSidecar

private struct StubError: Error {}

/// Returns a ramp whose length depends on the chunk, and records its params.
/// Text starting with "*" has nothing to pronounce. `delay` is per chunk.
private actor StubEngine: TTSEngine {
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
    private var loaded: Bool
    private let voiceList: [EngineVoice]
    private(set) var receivedParams: [[String: ParamValue]] = []

    init(
        id: String, sampleRate: Int = 24000, maxChunkChars: Int = 400,
        loaded: Bool = true, failsToLoad: Bool = false, delay: Duration = .zero,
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
        if text.hasPrefix("*") { throw NothingToPronounceError() }
        receivedParams.append(params)
        // Not cancellable, like a running inference.
        if delay > .zero { await Task { try? await Task.sleep(for: delay) }.value }
        return Self.pcm(text)
    }
}

private struct Reply: Sendable {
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

final class ModelAPITests: XCTestCase {

    private static let longText = String(repeating: "The quick brown fox jumps. ", count: 40)

    /// GET when `json` is nil, else POST.
    private func send(_ path: String, _ json: String? = nil) async throws -> Reply {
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
    private func replaceDefaultEngine(with stub: StubEngine) async {
        let original = await EngineWrapper.shared.defaultModel.engine
        addTeardownBlock { await EngineWrapper.shared.register(original) }
        await EngineWrapper.shared.register(stub)
    }

    private func u32LE(_ data: Data, _ offset: Int) -> Int {
        Int(data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self) })
    }

    // MARK: - Model selection

    func testOmittedModelUsesKokoroAndKeepsTheResponseShape() async throws {
        await replaceDefaultEngine(with: StubEngine(id: "kokoro"))
        let chunks = TextChunker.chunk(Self.longText, maxChars: 400)
        XCTAssertGreaterThan(chunks.count, 1)
        let expected = WAVEncoder.encode(samples: Array(
            chunks.map(StubEngine.pcm).joined(separator: [Float](repeating: 0, count: 3600))
        ), sampleRate: 24000)

        for model in ["", #""model":"kokoro","#] {
            let reply = try await send("/tts", #"{\#(model)"text":"\#(Self.longText)"}"#)
            XCTAssertEqual(reply.status, 200)
            XCTAssertEqual(reply.data, expected)
            XCTAssertEqual(
                Set(reply.headers.keys.filter { $0.hasPrefix("x-freekoko-") }),
                ["x-freekoko-model", "x-freekoko-voice", "x-freekoko-duration-ms", "x-freekoko-sample-count"]
            )
            XCTAssertEqual(reply.headers["x-freekoko-model"], "kokoro")
            XCTAssertEqual(reply.headers["x-freekoko-voice"], "v1")
            XCTAssertEqual(reply.headers["content-type"], "audio/wav")
        }
    }

    func testUnknownModelIsRejected() async throws {
        for path in ["/tts", "/tts/stream"] {
            let reply = try await send(path, #"{"text":"Hi","model":"nope"}"#)
            XCTAssertEqual(reply.status, 400)
            XCTAssertEqual(reply.errorCode, "model_not_found")
            XCTAssertEqual(reply.details, ["model": "nope"])
        }
    }

    func testRegisteredButUnloadedModelReturns503() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-unloaded", loaded: false))
        for path in ["/tts", "/tts/stream"] {
            let reply = try await send(path, #"{"text":"Hi","model":"stub-unloaded"}"#)
            XCTAssertEqual(reply.status, 503)
            XCTAssertEqual(reply.errorCode, "model_not_loaded")
        }
    }

    // MARK: - Params

    func testInvalidParamsAreRejected() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-params"))
        let cases = [
            ("pitch", "1"),              // unknown id
            ("emotion", #""furious""#),  // not an option
            ("emotion", "1"),            // wrong type
            ("strength", "1.01"),        // out of range
            ("strength", "-0.1"),
            ("strength", #""1""#),       // wrong type
            ("strength", "true"),        // valid JSON, but never a param value
            ("strength", "null"),
            ("strength", "[1]"),
            ("strength", #"{"a":1}"#),
            ("emotion", "false"),
            ("emotion", "null"),
            ("emotion", #"["happy"]"#),
            ("emotion", "{}"),
        ]
        for path in ["/tts", "/tts/stream"] {
            for (id, value) in cases {
                let reply = try await send(
                    path, #"{"text":"Hi","model":"stub-params","params":{"\#(id)":\#(value)}}"#
                )
                XCTAssertEqual(reply.status, 400, "\(id)=\(value)")
                XCTAssertEqual(reply.errorCode, "invalid_param", "\(id)=\(value)")
                XCTAssertEqual(reply.details, ["param": id])
            }
        }
    }

    func testParamsReachTheEngineWithDefaultsFilledIn() async throws {
        let stub = StubEngine(id: "stub-params")
        await EngineWrapper.shared.register(stub)
        for path in ["/tts", "/tts/stream"] {
            let reply = try await send(
                path, #"{"text":"Hi","model":"stub-params","params":{"emotion":"happy"}}"#
            )
            XCTAssertEqual(reply.status, 200)
        }
        let received = await stub.receivedParams
        XCTAssertEqual(
            received,
            Array(repeating: ["emotion": .string("happy"), "strength": .number(1)], count: 2)
        )
    }

    // MARK: - Sample rate and chunk limit

    func testEngineSampleRateAndChunkLimitReachBothEndpoints() async throws {
        await EngineWrapper.shared.register(
            StubEngine(id: "stub-22k", sampleRate: 22050, maxChunkChars: 100)
        )
        XCTAssertEqual(TTSHandler.interChunkSilenceSamples(sampleRate: 24000), 3600)
        XCTAssertEqual(TTSHandler.interChunkSilenceSamples(sampleRate: 22050), 3308)

        let chunks = TextChunker.chunk(Self.longText, maxChars: 100)
        let pcm = chunks.map(StubEngine.pcm)
        let speechSamples = pcm.map(\.count).reduce(0, +)
        let body = #"{"model":"stub-22k","text":"\#(Self.longText)"}"#

        let wav = try await send("/tts", body)
        XCTAssertEqual(u32LE(wav.data, 24), 22050)
        XCTAssertEqual(u32LE(wav.data, 40) / 2, speechSamples + (chunks.count - 1) * 3308)

        try await TestServer.withServer { port in
            let reader = try await StreamHarness.openStream(
                port: port, body: ["model": "stub-22k", "text": Self.longText]
            )
            XCTAssertEqual(reader.preamble.sampleRate, 22050)
            XCTAssertEqual(Int(reader.preamble.totalChunks), chunks.count)
            XCTAssertEqual(reader.response.value(forHTTPHeaderField: "x-freekoko-model"), "stub-22k")
            XCTAssertEqual(reader.response.value(forHTTPHeaderField: "x-freekoko-sample-rate"), "22050")
            var streamed: [[Float]] = []
            for try await frame in reader.frames { streamed.append(frame.pcm) }
            XCTAssertEqual(streamed, pcm)
        }
    }

    // MARK: - Listings

    func testUnpronounceableChunkIsSilentInsideALongerTextOnly() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-silent", maxChunkChars: 5))
        XCTAssertEqual(TextChunker.chunk("Hello *****", maxChars: 5), ["Hello", "*****"])

        let wav = try await send("/tts", #"{"model":"stub-silent","text":"Hello *****"}"#)
        XCTAssertEqual(wav.status, 200)
        XCTAssertEqual(wav.headers["x-freekoko-sample-count"], String(50 + 3600 + 2400))
        let stream = try await send("/tts/stream", #"{"model":"stub-silent","text":"Hello *****"}"#)
        let expectedBytes: Int = 16 + (8 + 200) + (8 + 9600)
        XCTAssertEqual(stream.data.count, expectedBytes)

        for path in ["/tts", "/tts/stream"] {
            let alone = try await send(path, #"{"model":"stub-silent","text":"***"}"#)
            XCTAssertEqual(alone.status, 400, path)
            XCTAssertEqual(alone.errorCode, "text_unpronounceable", path)
        }
    }

    func testTTSAnswersAClientThatHalfClosesAndKeepsConnectionsAlive() async throws {
        await EngineWrapper.shared.register(
            StubEngine(id: "stub-slow", maxChunkChars: 5, delay: .milliseconds(100))
        )
        let json = #"{"model":"stub-slow","text":"Hello there"}"#

        let reply = try await TestServer.withServer { port in
            try await Task.detached { try Self.halfClosingPost("/tts", json, port: port) }.value
        }
        XCTAssertTrue(reply.starts(with: Data("HTTP/1.1 200".utf8)))
        XCTAssertNotNil(reply.range(of: Data("RIFF".utf8)))

        let ordinary = try await send("/tts", json)
        XCTAssertEqual(ordinary.status, 200)
        XCTAssertNotEqual(ordinary.headers["connection"]?.lowercased(), "close")
    }

    /// Sends one request, shuts down the sending side, and reads until the end.
    private static func halfClosingPost(_ path: String, _ json: String, port: Int) throws -> Data {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(fd) }
        var timeout = timeval(tv_sec: 10, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(port).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard connected == 0 else { throw POSIXError(.ECONNREFUSED) }

        let request = "POST \(path) HTTP/1.1\r\nHost: localhost\r\n"
            + "Content-Length: \(json.utf8.count)\r\n\r\n\(json)"
        guard write(fd, request, request.utf8.count) == request.utf8.count else {
            throw POSIXError(.EIO)
        }
        shutdown(fd, SHUT_WR)

        var reply = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while case let count = read(fd, &buffer, buffer.count), count > 0 {
            reply.append(contentsOf: buffer[..<count])
        }
        return reply
    }

    func testOnlyConnectionErrorsCountAsAClientThatLeft() {
        XCTAssertTrue(TTSHandler.isClientGone(ChannelError.ioOnClosedChannel))
        XCTAssertTrue(TTSHandler.isClientGone(IOError(errnoCode: EPIPE, reason: "write")))
        XCTAssertFalse(TTSHandler.isClientGone(StubError()))
    }

    func testExitWithParentFlagIsOffByDefault() throws {
        let arguments = ["--resources-dir", "/tmp"]
        XCTAssertFalse(try FreekokoSidecar.parse(arguments).exitWithParent)
        XCTAssertTrue(try FreekokoSidecar.parse(arguments + ["--exit-with-parent"]).exitWithParent)
    }

    func testModelsListsEveryRegisteredModel() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-listed", sampleRate: 22050))
        let reply = try await send("/models")
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.array.first?["id"] as? String, "kokoro")
        XCTAssertEqual((reply.array.first?["params"] as? [Any])?.count, 0)

        let stub = try XCTUnwrap(reply.array.first { $0["id"] as? String == "stub-listed" })
        XCTAssertEqual(stub as NSDictionary, [
            "id": "stub-listed", "name": "Stub", "sampleRate": 22050,
            "defaultVoice": "v1", "loaded": true,
            "params": [
                ["id": "emotion", "label": "Emotion", "kind": "enum",
                 "options": ["neutral", "happy"], "default": "neutral"],
                ["id": "strength", "label": "Strength", "kind": "number",
                 "min": 0, "max": 1, "step": 0.05, "default": 1],
            ],
        ] as NSDictionary)
    }

    func testVoicesForOneModel() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-voices"))
        let reply = try await send("/voices?model=stub-voices")
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.array as NSArray, [
            ["id": "v1", "name": "One", "language": "de-DE", "gender": "Female", "quality": "A",
             "description": "Warm", "recommended": true, "available": true, "model": "stub-voices"],
            ["id": "v2", "name": "Two", "language": "de-DE", "gender": NSNull(), "quality": NSNull(),
             "available": true, "model": "stub-voices"],
        ] as NSArray)

        let unknown = try await send("/voices?model=nope")
        XCTAssertEqual(unknown.status, 400)
        XCTAssertEqual(unknown.errorCode, "model_not_found")
    }

    func testVoicesWithoutQueryReturnsTheKokoroCatalogue() async throws {
        await replaceDefaultEngine(with: StubEngine(
            id: "kokoro", voices: KokoroTTSEngine.voices(loadedIDs: ["af_heart"])
        ))
        let reply = try await send("/voices")
        XCTAssertEqual(reply.array.count, 36)
        for voice in reply.array {
            XCTAssertEqual(
                Set(voice.keys),
                ["id", "name", "language", "gender", "quality", "available", "model"]
            )
            XCTAssertEqual(voice["model"] as? String, "kokoro")
        }
        let available = { (id: String) in
            reply.array.first { $0["id"] as? String == id }?["available"] as? Bool
        }
        XCTAssertEqual(available("af_heart"), true)
        XCTAssertEqual(available("af_bella"), false)
    }

    func testLoadedVoicesOutsideTheCatalogueAreUsable() async throws {
        let voices = KokoroTTSEngine.voices(loadedIDs: ["bf_custom", "af_heart", "af_custom"])
        XCTAssertEqual(voices.map(\.id), ["af_heart", "af_custom", "bf_custom"])
        XCTAssertEqual(voices.map(\.name), ["Heart", "af_custom", "bf_custom"])
        XCTAssertEqual(voices.map(\.language), ["en-US", "en-US", "en-GB"])

        await replaceDefaultEngine(with: StubEngine(id: "kokoro", voices: voices))
        let reply = try await send("/tts", #"{"text":"Hi","voice":"af_custom"}"#)
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.headers["x-freekoko-voice"], "af_custom")
        let health = try await send("/health")
        XCTAssertEqual(health.object["voice_count"] as? Int, 3)
    }

    func testHealthReportsEachModel() async throws {
        await replaceDefaultEngine(with: StubEngine(id: "kokoro"))
        await EngineWrapper.shared.register(StubEngine(id: "stub-unloaded", loaded: false))
        let reply = try await send("/health")
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(reply.object["status"] as? String, "ok")
        XCTAssertEqual(reply.object["model_loaded"] as? Bool, true)
        XCTAssertEqual(reply.object["voice_count"] as? Int, 2)
        let models = try XCTUnwrap(reply.object["models"] as? [[String: Any]])
        XCTAssertEqual(
            models.first { $0["id"] as? String == "stub-unloaded" } as NSDictionary?,
            ["id": "stub-unloaded", "loaded": false, "voice_count": 0] as NSDictionary
        )
    }

    // MARK: - Background loading

    /// Runs the production server, so this also covers the after-bind hook.
    func testServerLoadsAdditionalModelsAndSurvivesFailures() async throws {
        let modelsURL = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        addTeardownBlock { try FileManager.default.removeItem(at: modelsURL) }
        for id in ["stub-bg-broken", "stub-bg-good"] {
            try FileManager.default.createDirectory(
                at: modelsURL.appendingPathComponent(id), withIntermediateDirectories: true
            )
        }
        // "good" is registered last, so it loads only if the others are non-fatal.
        let registry = EngineWrapper.shared
        await registry.register(StubEngine(id: "stub-bg-missing", loaded: false))
        await registry.register(StubEngine(id: "stub-bg-broken", loaded: false, failsToLoad: true))
        await registry.register(StubEngine(id: "stub-bg-good", loaded: false))

        let server = Task {
            try await Server(host: "127.0.0.1", port: 0, modelsURL: modelsURL).run()
        }
        for _ in 0..<500 {
            if await registry.model("stub-bg-good")?.loaded == true { break }
            try await Task.sleep(for: .milliseconds(10))
        }

        let good = await registry.model("stub-bg-good")
        XCTAssertEqual(good?.loaded, true)
        XCTAssertEqual(good?.voices.count, 2)
        for id in ["stub-bg-missing", "stub-bg-broken"] {
            let model = await registry.model(id)
            XCTAssertEqual(model?.loaded, false, id)
        }

        server.cancel()
        _ = await server.result
    }
}
