// Tests/FreekokoSidecarTests/FrontDoorTests.swift
//
// What the server refuses before a handler runs, and what bounds its work.

import os
import Foundation
import NIOCore
import Synchronization
import XCTest

@testable import FreekokoSidecar

final class FrontDoorTests: XCTestCase {

    private static func json(_ object: [String: any Sendable]) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    /// Sends raw requests one after another, each on its own connection.
    private func statuses(_ requests: [String]) async throws -> [Int] {
        try await TestServer.withServer { port in
            try await onOwnThread {
                try requests.map {
                    let client = try RawClient(port: port)
                    try client.send($0)
                    return client.status()
                }
            }
        }
    }

    // MARK: - Host, Origin, Content-Type

    func testOnlyLoopbackHostsAreServed() async throws {
        let accepted = [
            "127.0.0.1:5002", "127.0.0.1", "localhost:5002", "LOCALHOST", "[::1]:5002", "[::1]", "127.1.2.3:80",
        ]
        let refused = [
            "rebind.example:5002", "localhost.evil.example", "127.0.0.1.evil.example", "evil.example#localhost",
            "192.168.0.1:5002", "0.0.0.0", "[::2]", "[::1", "::1", "localhost:", "localhost:x", "a@localhost", "",
            "[::1%25evil.example]", "[::1%lo0]:5002",
        ]
        let get = { (host: String) in "GET /voices HTTP/1.1\r\nHost: \(host)\r\n\r\n" }
        let replies = try await statuses((accepted + refused).map(get) + [
            "GET /voices HTTP/1.1\r\n\r\n",
            "GET /voices HTTP/1.1\r\nHost: localhost\r\nHost: evil.example\r\n\r\n",
            // An unknown path must not answer more kindly than a known one.
            "GET /nope HTTP/1.1\r\nHost: evil.example\r\n\r\n",
        ])
        XCTAssertEqual(Array(replies.prefix(accepted.count)), accepted.map { _ in 200 })
        for (host, status) in zip(refused + ["none", "two", "unknown path"], replies.dropFirst(accepted.count)) {
            // NIO itself answers 400 to a malformed head.
            XCTAssertTrue([400, 403].contains(status), "\(host): \(status)")
        }
        XCTAssertEqual(replies[accepted.count], 403)
    }

    func testAnOriginMustBeLoopback() async throws {
        let accepted = ["http://localhost:3000", "https://127.0.0.1", "http://[::1]:5002"]
        let refused = [
            "https://evil.example", "null", "", "http://localhost.evil.example", "http://localhost@evil.example",
            "file://", "chrome-extension://abc", "localhost", "http://localhost/path",
        ]
        let replies = try await statuses((accepted + refused).map {
            "GET /health HTTP/1.1\r\nHost: localhost\r\nOrigin: \($0)\r\n\r\n"
        })
        // 503: the model is not loaded, so the handler ran.
        for (origin, status) in zip(accepted + refused, replies) {
            XCTAssertEqual(status == 403, refused.contains(origin), "\(origin): \(status)")
        }
    }

    func testPostBodiesMustBeJSON() async throws {
        await replaceDefaultEngine(with: StubEngine(id: "kokoro"))
        let post = { (path: String, header: String) in
            let json = #"{"text":"Hi","input":"Hi"}"#
            return "POST \(path) HTTP/1.1\r\nHost: localhost\r\n\(header)Content-Length: \(json.count)\r\n\r\n\(json)"
        }
        for path in ["/tts", "/tts/stream", "/tts/plan", "/v1/audio/speech"] {
            let replies = try await statuses([
                post(path, "Content-Type: application/json\r\n"),
                post(path, "Content-Type: Application/JSON; charset=utf-8\r\n"),
                post(path, "Content-Type: text/plain\r\n"),
                post(path, "Content-Type: text/plain; a=application/json\r\n"),
                post(path, "Content-Type: application/jsonx\r\n"),
                post(path, "Content-Type: application/x-www-form-urlencoded\r\n"),
                post(path, ""),
            ])
            XCTAssertEqual(replies, [200, 200, 415, 415, 415, 415, 415], path)
        }
    }

    // MARK: - Text and audio limits

    func testTheTextLimitCountsUTF16Units() async throws {
        let stub = StubEngine(id: "stub-units")
        await EngineWrapper.shared.register(stub)
        // One character each time, for Swift.
        for unit in ["\u{A9}\u{200D}", "\u{301}"] {
            let text = "a" + String(repeating: unit, count: 8000)
            for (path, field) in [("/tts", "text"), ("/v1/audio/speech", "input")] {
                let reply = try await send(path, Self.json(["model": "stub-units", field: text]))
                XCTAssertEqual(reply.status, 400, path)
                XCTAssertTrue(String(decoding: reply.data, as: UTF8.self).contains("text_too_long"), path)
            }
        }
        let texts = await stub.receivedTexts
        XCTAssertEqual(texts, [])
    }

    func testPronunciationsCannotRaiseTheTextLimit() async throws {
        let stub = StubEngine(id: "stub-raise")
        await EngineWrapper.shared.register(stub)
        // Accepted once as a single character of 9000 units, all of them spoken.
        let marks = String(repeating: "\u{301}", count: 10)
        let reply = try await send("/tts", Self.json([
            "model": "stub-raise", "text": "a" + String(repeating: marks, count: 900),
            "pronunciations": [["from": marks, "to": "xxxxxxxxxx"]],
        ]))
        XCTAssertEqual(reply.status, 400)
        let spoken = await stub.receivedTexts.joined().count { $0 == "x" }
        XCTAssertEqual(spoken, 0)
    }

    func testARenderedReplyHasAMaximumLength() async throws {
        // Ten samples per character at one sample per second.
        let stub = StubEngine(id: "stub-hours", sampleRate: 1)
        await EngineWrapper.shared.register(stub)
        let text = String(repeating: "The quick brown fox jumps. ", count: 200)
        for (path, field) in [("/tts", "text"), ("/v1/audio/speech", "input")] {
            let reply = try await send(path, Self.json(["model": "stub-hours", field: text]))
            XCTAssertEqual(reply.status, 400, path)
            XCTAssertTrue(String(decoding: reply.data, as: UTF8.self).contains("audio_too_long"), path)
        }
        let texts = await stub.receivedTexts
        XCTAssertLessThan(texts.count, 4, "stops as soon as the limit is passed")
        let stream = try await send("/tts/stream", Self.json(["model": "stub-hours", "text": text]))
        XCTAssertEqual(stream.status, 200)
    }

    func testAnOverflowingSpeedIsRefused() async throws {
        await replaceDefaultEngine(with: StubEngine(id: "kokoro"))
        for speed in ["1e39", "-1e39", "1e400"] {
            let reply = try await send("/tts", #"{"text":"Hi","speed":\#(speed)}"#)
            XCTAssertEqual(reply.status, 400, speed)
        }
    }

    // MARK: - Pending work

    /// Clients that leave do not cancel their request, so what they leave behind
    /// must be bounded.
    func testAbandonedRequestsAreBounded() async throws {
        let stub = StubEngine(id: "stub-queue", delay: .milliseconds(100))
        await EngineWrapper.shared.register(stub)
        let text = String(repeating: "The quick brown fox jumps. ", count: 290)
        let long = Self.json(["model": "stub-queue", "text": text])
        let speech = Self.json(["model": "stub-queue", "input": "Hi"])

        let (statuses, busy) = try await TestServer.withServer { port in
            try await onOwnThread {
                let clients = try (0..<10).map { _ in
                    let client = try RawClient(port: port, timeout: 1)
                    try client.send(RawClient.post("/tts", long))
                    return client
                }
                // The refusals come at once, the audio only much later.
                Thread.sleep(forTimeInterval: 0.4)
                let full = try RawClient(port: port)
                try full.send(RawClient.post("/tts", long))
                let busy = String(decoding: full.receive() ?? Data(), as: UTF8.self)
                // Small requests still fit beside the long ones.
                let small = try RawClient(port: port)
                try small.send(RawClient.post("/v1/audio/speech", speech))
                let statuses = [small.status()]
                clients.forEach { $0.hangUp() }
                return (statuses, busy)
            }
        }
        XCTAssertEqual(statuses, [200])
        XCTAssertTrue(busy.hasPrefix("HTTP/1.1 429"), busy)
        XCTAssertTrue(busy.lowercased().contains("retry-after: "), busy)
        XCTAssertTrue(busy.contains("server_busy"), busy)
        let spoken = await stub.receivedTexts.reduce(0) { $0 + $1.utf16.count }
        XCTAssertLessThanOrEqual(spoken, 32_000 + 2)

        // Finished work makes room again.
        let after = try await send("/tts", long)
        XCTAssertEqual(after.status, 200)
    }

    /// A stream's only chunk is synthesised before the header, so it counts too.
    func testAbandonedStreamsOfOneChunkAreBounded() async throws {
        let stub = StubEngine(id: "stub-one-chunk", maxChunkChars: 8000, delay: .seconds(1))
        await EngineWrapper.shared.register(stub)
        let json = Self.json(["model": "stub-one-chunk", "text": String(repeating: "a", count: 7000)])
        let statuses = try await TestServer.withServer { port in
            try await onOwnThread {
                let clients = try (0..<7).map { _ in
                    let client = try RawClient(port: port)
                    try client.send(RawClient.post("/tts/stream", json))
                    return client
                }
                return clients.map { $0.status() }
            }
        }
        XCTAssertEqual(statuses.sorted(), [200, 200, 200, 200, 429, 429, 429])
        let after = try await send("/tts/stream", json)
        XCTAssertEqual(after.status, 200)
    }

    func testTinyRequestsAreNotFree() async throws {
        // One chunk each, long enough for all requests to arrive meanwhile.
        await EngineWrapper.shared.register(StubEngine(id: "stub-tiny", maxChunkChars: 8000, delay: .seconds(1.5)))
        let long = Self.json(["model": "stub-tiny", "text": String(repeating: "The quick brown fox jumps. ", count: 290)])
        let tiny = Self.json(["model": "stub-tiny", "text": "a"])
        let refused = try await TestServer.withServer { port in
            try await onOwnThread {
                func post(_ json: String) throws -> RawClient {
                    let client = try RawClient(port: port, timeout: 1)
                    try client.send(RawClient.post("/tts", json))
                    return client
                }
                let first = try (0..<3).map { _ in try post(long) }
                Thread.sleep(forTimeInterval: 0.2)
                // Room for 21 of these at 400 units each.
                let clients = try (0..<40).map { _ in try post(tiny) }
                Thread.sleep(forTimeInterval: 0.2)
                (first + clients[..<20]).forEach { $0.hangUp() }
                return clients[20...].count { $0.status() == 429 }
            }
        }
        XCTAssertGreaterThan(refused, 5)
    }

    func testASmallJobNeverWaitsForLargeOnes() async throws {
        // Sendable, unlike a local Mutex, which Swift 6.2 refuses to pass to a task.
        let running = OSAllocatedUnfairLock(initialState: (now: 0, most: 0))
        let started = Date()
        try await withThrowingTaskGroup(of: Void.self) { group in
            for _ in 0..<8 {
                group.addTask {
                    try await TTSHandler.offPool(size: 4_000_000) {
                        running.withLock { $0 = ($0.now + 1, max($0.most, $0.now + 1)) }
                        Thread.sleep(forTimeInterval: 1.0)
                        running.withLock { $0.now -= 1 }
                    }
                }
            }
            try await Task.sleep(for: .milliseconds(100))
            try await TTSHandler.offPool(size: 10) {}
            // Well under the large jobs' second, with room for a slow CI runner.
            XCTAssertLessThan(Date().timeIntervalSince(started), 0.8)
            try await group.waitForAll()
        }
        XCTAssertEqual(running.withLock { $0.most }, 3)
    }

    func testHealthAnswersWhileLongTextsArePlanned() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-plan-load"))
        let body = Self.json(["model": "stub-plan-load", "text": String(repeating: "A.\n", count: 900_000)])
        let request = RawClient.post("/tts/plan", body)
        let (latency, unfinished) = try await TestServer.withServer { port in
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<(Double, Int), any Error>) in
                Thread.detachNewThread {
                    done.resume(with: Result {
                        // Several rounds even for a small pool: on the pool's threads, 12 plans
                        // keep /health waiting for 1.8 s with 3 cores, and 6 only for 0.6 s.
                        let count = max(ProcessInfo.processInfo.activeProcessorCount * 2, 12)
                        let planning = try (0..<count).map { _ in try RawClient(port: port, timeout: 0.001) }
                        for client in planning {
                            Thread.detachNewThread { try? client.send(request) }
                        }
                        Thread.sleep(forTimeInterval: 0.3)
                        let started = Date()
                        let health = try RawClient(port: port, timeout: 60)
                        try health.send("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
                        _ = health.receive()
                        let latency = Date().timeIntervalSince(started)
                        let unfinished = planning.count { $0.receive() == nil }
                        planning.forEach { $0.hangUp() }
                        return (latency, unfinished)
                    })
                }
            }
        }
        XCTAssertGreaterThan(unfinished, 0, "the load must outlast the health request")
        XCTAssertLessThan(latency, 1, "the app gives up on /health after 1.5 s")
    }

    // MARK: - Connections

    func testAnUnfinishedRequestIsClosedAtTheDeadline() async throws {
        let seconds = try await TestServer.withServer(requestDeadline: .milliseconds(400)) { port in
            try await onOwnThread {
                try [
                    "",
                    "GET /hea",
                    "POST /tts HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 9\r\n\r\n{",
                    // Refused without waiting for its body, which never comes.
                    "POST /tts HTTP/1.1\r\nHost: localhost\r\nContent-Length: 9\r\n\r\n{",
                    // Answered, then idle.
                    "GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n",
                ].map { request in
                    let client = try RawClient(port: port, timeout: 5)
                    let started = Date()
                    try client.send(request)
                    _ = client.receiveAll()
                    return Date().timeIntervalSince(started)
                }
            }
        }
        for (index, elapsed) in seconds.enumerated() {
            XCTAssertGreaterThan(elapsed, 0.3, "\(index)")
            XCTAssertLessThan(elapsed, 3, "\(index)")
        }
    }

    func testARefusedConnectionIsClosedAfterTheAnswer() async throws {
        let head = "POST /tts HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\n"
        let replies = try await TestServer.withServer(maxConnections: 4) { port in
            try await onOwnThread {
                let requests = [
                    "GET /voices HTTP/1.1\r\nHost: evil.example\r\n\r\n",
                    head + "Content-Length: 2\r\n\r\nhi",
                    // Must be read, or the close would destroy the answer.
                    head + "Content-Length: 3000000\r\n\r\n" + String(repeating: "x", count: 3_000_000),
                    // A body that never comes gets a second.
                    head + "Content-Length: 9\r\n\r\n{",
                ]
                let clients = try requests.map { request in
                    let client = try RawClient(port: port)
                    try client.send(request)
                    return client
                }
                // All places were taken by them.
                let started = Date()
                let health = try RawClient(port: port)
                try health.send("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
                let status = health.status()
                let wait = Date().timeIntervalSince(started)
                let texts = clients.map { String(decoding: $0.receiveAll(), as: UTF8.self) }
                return (status, wait, texts, Date().timeIntervalSince(started))
            }
        }
        XCTAssertEqual(replies.0, 503, "answered by the handler: no model is loaded")
        XCTAssertLessThan(replies.1, 0.8)
        XCTAssertEqual(replies.2.map { $0.dropFirst(9).prefix(3) }, ["403", "415", "415", "415"])
        XCTAssertTrue(replies.2.allSatisfy { $0.lowercased().contains("connection: close") })
        XCTAssertLessThan(replies.3, 3)
    }

    // 4 s of sound at 2 MB per second: more than the buffers of a connection hold.
    private static let largeReply = json(["model": "stub-stall", "text": "Hi [pause 4s]"])

    func testAClientThatNeverReadsMakesRoomWhenEveryPlaceIsTaken() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-stall", sampleRate: 2_000_000))
        let (steady, health, stalled) = try await TestServer.withServer(
            maxConnections: 2, stallPatience: .milliseconds(600)
        ) { port in
            try await withThrowingTaskGroup(of: (String, Int).self) { group in
                let stalled = try RawClient(port: port)
                try stalled.send(RawClient.post("/tts", Self.largeReply))
                group.addTask {
                    try await onOwnThread {
                        // Slow, but never without progress; takes far longer than the patience.
                        let client = try RawClient(port: port, timeout: 3)
                        try client.send(RawClient.post("/tts", Self.largeReply, headers: "Connection: close\r\n"))
                        var count = 0
                        while let part = client.receive(), !part.isEmpty {
                            count += part.count
                            Thread.sleep(forTimeInterval: 0.008)
                        }
                        return ("steady", count)
                    }
                }
                group.addTask {
                    try await onOwnThread {
                        Thread.sleep(forTimeInterval: 0.3)
                        let client = try RawClient(port: port, timeout: 5)
                        try client.send("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
                        return ("health", client.status())
                    }
                }
                let results = try await group.reduce(into: [:]) { $0[$1.0] = $1.1 }
                let received = try await onOwnThread { stalled.receiveAll().count }
                return (results["steady"] ?? 0, results["health"] ?? 0, received)
            }
        }
        XCTAssertEqual(health, 503, "answered by the handler: no model is loaded")
        XCTAssertGreaterThan(steady, 2 * 2_000_000 * 3)
        XCTAssertLessThan(stalled, 2 * 2_000_000 * 3)
    }

    func testAClientThatPausesKeepsItsPlaceWhileOthersAreFree() async throws {
        await EngineWrapper.shared.register(StubEngine(id: "stub-stall", sampleRate: 2_000_000))
        // Every place is taken in the second round, but the client waits for the server.
        await EngineWrapper.shared.register(StubEngine(id: "stub-slow", delay: .seconds(1.5)))
        let paused = try await TestServer.withServer(maxConnections: 2, stallPatience: .milliseconds(300)) { port in
            try await onOwnThread {
                let client = try RawClient(port: port, timeout: 3)
                try client.send(RawClient.post("/tts", Self.largeReply, headers: "Connection: close\r\n"))
                Thread.sleep(forTimeInterval: 1.5)
                return client.receiveAll().count
            }
        }
        XCTAssertGreaterThan(paused, 2 * 2_000_000 * 3)
        let waiting = try await TestServer.withServer(maxConnections: 1, stallPatience: .milliseconds(300)) { port in
            try await onOwnThread {
                let client = try RawClient(port: port, timeout: 5)
                try client.send(RawClient.post("/tts", Self.json(["model": "stub-slow", "text": "Hi"])))
                return client.status()
            }
        }
        XCTAssertEqual(waiting, 200)
    }

    /// Bytes that keep trickling in do not extend the deadline.
    func testATrickledBodyIsClosedAtTheDeadline() async throws {
        let elapsed = try await TestServer.withServer(requestDeadline: .milliseconds(400)) { port in
            try await onOwnThread {
                let client = try RawClient(port: port)
                let started = Date()
                try client.send(
                    "POST /tts HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 999\r\n\r\n"
                )
                for _ in 0..<60 {
                    do { try client.send(" ") } catch { break }
                    Thread.sleep(forTimeInterval: 0.05)
                }
                return Date().timeIntervalSince(started)
            }
        }
        XCTAssertLessThan(elapsed, 2)
    }

    func testTheDeadlineNeverCutsOffAnAnswer() async throws {
        // Eight chunks of 0.3 s against a deadline of 1 s. The deadline is for the
        // request's arrival, so it must leave a loaded CI runner time to read one.
        await EngineWrapper.shared.register(
            StubEngine(id: "stub-long", maxChunkChars: 5, delay: .milliseconds(300))
        )
        // 39 MB for ten seconds: more than the buffers of a connection hold.
        await EngineWrapper.shared.register(StubEngine(id: "stub-large", sampleRate: 2_000_000))
        let long = Self.json(["model": "stub-long", "text": "Hello there Hello there Hello there Hello there"])
        let large = Self.json(["model": "stub-large", "text": "Hi [pause 10s]"])
        let sizes = try await TestServer.withServer(requestDeadline: .seconds(1)) { port in
            try await withThrowingTaskGroup(of: (String, Int).self) { group in
                for path in ["/tts", "/tts/stream"] {
                    group.addTask {
                        try await onOwnThread {
                            let client = try RawClient(port: port)
                            try client.send(RawClient.post(path, long, headers: "Connection: close\r\n"))
                            client.finishSending()
                            return (path, client.receiveAll().count)
                        }
                    }
                }
                group.addTask {
                    try await onOwnThread {
                        // Reads nothing for longer than the deadline, then the whole reply.
                        let client = try RawClient(port: port)
                        try client.send(RawClient.post("/tts", large))
                        Thread.sleep(forTimeInterval: 1.5)
                        return ("slow reader", client.receiveAll().count)
                    }
                }
                return try await group.reduce(into: [:]) { $0[$1.0] = $1.1 }
            }
        }
        let samples = 8 * 50 + 7 * 3600
        XCTAssertGreaterThan(sizes["/tts"] ?? 0, 44 + samples * 2)
        XCTAssertGreaterThan(sizes["/tts/stream"] ?? 0, 16 + 8 * (8 + 50 * 4))
        XCTAssertGreaterThan(sizes["slow reader"] ?? 0, 2 * 2_000_000 * 9)
    }

    func testConnectionsOverTheCapWaitForAFreePlace() async throws {
        let (held, freed) = try await TestServer.withServer(maxConnections: 4) { port in
            try await onOwnThread {
                let idle = try (0..<8).map { _ in try RawClient(port: port) }
                Thread.sleep(forTimeInterval: 0.2)
                let client = try RawClient(port: port, timeout: 0.5)
                try client.send("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
                let held = client.receive()
                idle.forEach { $0.hangUp() }
                Thread.sleep(forTimeInterval: 0.2)
                // Half a second each.
                let freed = (0..<10).lazy.map { _ in client.status() }.first { $0 != 0 }
                return (held, freed)
            }
        }
        XCTAssertNil(held)
        XCTAssertEqual(freed, 503, "answered by the handler: no model is loaded")
    }

    // MARK: - The command line

    func testOnlyLoopbackAddressesCanBeBound() throws {
        for host in ["127.0.0.1", "localhost", "::1", "127.0.0.2"] {
            XCTAssertNoThrow(try FreekokoSidecar.parse(["--resources-dir", "/tmp", "--host", host]), host)
        }
        for host in ["0.0.0.0", "::", "192.168.1.2", "example.com", "", "::ffff:127.0.0.1"] {
            XCTAssertThrowsError(try FreekokoSidecar.parse(["--resources-dir", "/tmp", "--host", host]), host)
        }
    }

    func testOnlyOldTemporaryAudioIsRemovedAtStart() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let old = "freekoko-\(UUID().uuidString)"
        let kept = ["freekoko-\(UUID().uuidString)", "freekoko-notes", UUID().uuidString]
        for name in kept + [old] {
            let path = folder.appendingPathComponent(name).path
            XCTAssertTrue(FileManager.default.createFile(atPath: path, contents: nil))
            if name != kept[0] {
                try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -7200)], ofItemAtPath: path)
            }
        }
        FreekokoSidecar.removeStaleAudioFiles(in: folder)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted(), kept.sorted())
    }

    // MARK: - The log

    func testUnknownPathsAreNotLogged() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).log")
        defer { try? FileManager.default.removeItem(at: file) }
        fflush(stdout)
        let original = dup(STDOUT_FILENO)
        let log = open(file.path, O_CREAT | O_WRONLY, 0o600)
        dup2(log, STDOUT_FILENO)
        let replies = try? await [send("/addrinuse"), send("/health?a=addrinuse")]
        fflush(stdout)
        dup2(original, STDOUT_FILENO)
        close(log)
        close(original)
        XCTAssertEqual(replies?.first?.status, 404)
        let text = try String(contentsOf: file, encoding: .utf8)
        XCTAssertFalse(text.contains("addrinuse"), text)
        XCTAssertTrue(text.contains(#""path":"\/health""#), text)
    }
}
