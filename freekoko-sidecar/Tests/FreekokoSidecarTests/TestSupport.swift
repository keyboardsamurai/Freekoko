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
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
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

/// Runs blocking `work` on a thread of its own. In a task, detached or not, it
/// would hold a thread of Swift's pool, which has one per core and also runs the
/// server under test: three blocked clients stop the server of a 3-core machine.
func onOwnThread<Result: Sendable>(_ work: @escaping @Sendable () throws -> Result) async throws -> Result {
    try await withCheckedThrowingContinuation { continuation in
        Thread.detachNewThread { continuation.resume(with: Swift.Result { try work() }) }
    }
}

/// A blocking HTTP/1.1 client that sends exactly the bytes it is given. Use it
/// inside `onOwnThread`, never directly in a task.
final class RawClient: @unchecked Sendable {
    private let fd: Int32
    private var isOpen = true

    init(port: Int, timeout: Double = 10) throws {
        fd = socket(AF_INET, SOCK_STREAM, 0)
        var limit = timeval(
            tv_sec: Int(timeout), tv_usec: Int32(timeout.truncatingRemainder(dividingBy: 1) * 1_000_000)
        )
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        // Otherwise a write to a connection the server closed kills the tests.
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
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
    }

    deinit { hangUp() }

    static func post(_ path: String, _ json: String, headers: String = "") -> String {
        "POST \(path) HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n\(headers)"
            + "Content-Length: \(json.utf8.count)\r\n\r\n\(json)"
    }

    func send(_ text: String) throws {
        let bytes = Array(text.utf8)
        var sent = 0
        while sent < bytes.count {
            let count = bytes[sent...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
            guard count > 0 else { throw POSIXError(.EIO) }
            sent += count
        }
    }

    func finishSending() { shutdown(fd, SHUT_WR) }

    /// One read. Empty when the server closed the connection, nil after the timeout.
    func receive() -> Data? {
        var buffer = [UInt8](repeating: 0, count: 65536)
        let count = read(fd, &buffer, buffer.count)
        if count < 0 { return errno == EAGAIN ? nil : Data() }
        return Data(buffer[..<count])
    }

    /// Everything until the server closes the connection or the timeout passes.
    func receiveAll() -> Data {
        var reply = Data()
        while let part = receive(), !part.isEmpty { reply.append(part) }
        return reply
    }

    /// The status of the next reply, 0 when there is none.
    func status() -> Int {
        guard let head = receive(), head.count > 12 else { return 0 }
        return Int(String(decoding: head[9..<12], as: UTF8.self)) ?? 0
    }

    func hangUp() {
        if isOpen { close(fd) }
        isOpen = false
    }
}
