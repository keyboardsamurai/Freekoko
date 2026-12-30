// FrontDoor.swift
//
// What the server refuses before a handler sees it: requests that no local
// program would send, and connections that never finish a request.

import Foundation
import HTTPTypes
import Hummingbird
import NIOCore
import NIOHTTPTypes
import Synchronization

enum Loopback {

    /// "localhost", an address in 127.0.0.0/8, or "::1".
    static func isHost(_ host: String) -> Bool {
        if host.lowercased() == "localhost" { return true }
        // inet_pton takes "::1%anything" for "::1".
        guard !host.contains("%") else { return false }
        var v4 = in_addr()
        if inet_pton(AF_INET, host, &v4) == 1 { return UInt32(bigEndian: v4.s_addr) >> 24 == 127 }
        var v6 = in6_addr()
        guard inet_pton(AF_INET6, host, &v6) == 1 else { return false }
        return withUnsafeBytes(of: v6) { $0.dropLast().allSatisfy { $0 == 0 } && $0.last == 1 }
    }

    /// `host` or `host:port`, an IPv6 host in brackets. Any port: it may be forwarded.
    static func isAuthority(_ authority: String) -> Bool {
        let parts: (host: Substring, rest: Substring)
        if authority.hasPrefix("["), let end = authority.firstIndex(of: "]") {
            parts = (authority[..<end].dropFirst(), authority[end...].dropFirst())
            guard parts.host.contains(":") else { return false }
        } else {
            let end = authority.firstIndex(of: ":") ?? authority.endIndex
            parts = (authority[..<end], authority[end...])
        }
        return isHost(String(parts.host)) && parts.rest.wholeMatch(of: /(:[0-9]{1,5})?/) != nil
    }

    static func isOrigin(_ origin: String) -> Bool {
        ["http://", "https://"].contains { origin.hasPrefix($0) && isAuthority(String(origin.dropFirst($0.count))) }
    }
}

/// The main defence against web pages. The host check stops a page whose own name
/// was made to resolve to 127.0.0.1, the origin check any page that names itself,
/// and the content type makes a browser ask first, which is never answered. A
/// refused connection is closed (see `RequestDeadlineHandler`): it holds a place
/// that a local program may need.
struct FrontDoorMiddleware<Context: RequestContext>: RouterMiddleware {

    private static var host: HTTPField.Name { HTTPField.Name("host")! }

    func handle(
        _ request: Request, context: Context, next: (Request, Context) async throws -> Response
    ) async throws -> Response {
        guard let error = Self.refusal(of: request) else { return try await next(request, context) }
        var response = request.uri.path.hasPrefix("/v1/")
            ? try OpenAIHandler.errorResponse(error)
            : TTSHandler.errorResponse(error)
        response.headers[.connection] = "close"
        return response
    }

    private static func refusal(of request: Request) -> TTSRequestError? {
        // The first Host header is the authority; a second one stays a header.
        guard let authority = request.head.authority, Loopback.isAuthority(authority),
              request.headers[Self.host] == nil
        else {
            return TTSRequestError(
                status: .forbidden, code: "forbidden_origin",
                message: "This server only answers requests to localhost or 127.0.0.1."
            )
        }
        if let origin = request.headers[.origin], !Loopback.isOrigin(origin) {
            return TTSRequestError(
                status: .forbidden, code: "forbidden_origin",
                message: "Web pages from other hosts may not use this server."
            )
        }
        if request.method == .post {
            let type = request.headers[.contentType]?.prefix { $0 != ";" }
                .trimmingCharacters(in: .whitespaces).lowercased()
            if type != "application/json" {
                return TTSRequestError(
                    status: .unsupportedMediaType, code: "unsupported_media_type",
                    message: "Send the request body with 'Content-Type: application/json'."
                )
            }
        }
        return nil
    }
}

/// Closes a connection that has had `limit` to send its next request and did not
/// complete it. Time spent on answering does not count, however long it takes.
///
/// Also closes it after an answer with `Connection: close`, once the request has
/// arrived in full or a second has passed: closing on unread bytes resets the
/// connection, and the client could lose the answer.
///
/// Not Hummingbird's `idleTimeout`: that one takes a response for finished once it
/// is queued, so it can cut off a client that is still reading a long one.
final class RequestDeadlineHandler: ChannelDuplexHandler, RemovableChannelHandler {
    typealias InboundIn = HTTPRequestPart
    typealias InboundOut = HTTPRequestPart
    typealias OutboundIn = HTTPResponsePart
    typealias OutboundOut = HTTPResponsePart

    private let limit: TimeAmount
    /// Requests received to the end, minus responses sent to the end. Negative
    /// after an answer that did not wait for the end of its request.
    private var unanswered = 0
    private var deadline: Scheduled<Void>?
    /// The answer being sent, or sent last, is the last one.
    private var isLastAnswer = false
    private var isFinished = false

    init(limit: TimeAmount) { self.limit = limit }

    func handlerAdded(context: ChannelHandlerContext) { restart(context) }

    func handlerRemoved(context: ChannelHandlerContext) { deadline?.cancel() }

    func channelInactive(context: ChannelHandlerContext) {
        deadline?.cancel()
        context.fireChannelInactive()
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        switch unwrapInboundIn(data) {
        case .head where unanswered == 0 && !isFinished:
            restart(context)
        case .end:
            unanswered += 1
            if isFinished { return context.close(promise: nil) }
            if unanswered > 0 { deadline?.cancel() }
        default:
            break
        }
        context.fireChannelRead(data)
    }

    func write(context: ChannelHandlerContext, data: NIOAny, promise: EventLoopPromise<Void>?) {
        if case .head(let head) = unwrapOutboundIn(data) { isLastAnswer = head.headerFields[.connection] == "close" }
        guard case .end = unwrapOutboundIn(data) else { return context.write(data, promise: promise) }
        // Fulfilled when the bytes have reached the socket.
        let sent = context.eventLoop.makePromise(of: Void.self)
        sent.futureResult.assumeIsolated().whenComplete { [self] _ in
            unanswered -= 1
            guard context.channel.isActive else { return }
            if isLastAnswer {
                isFinished = true
                if unanswered >= 0 { return context.close(promise: nil) }
                restart(context, limit: min(limit, .seconds(1)))
            } else if unanswered <= 0 {
                restart(context)
            }
        }
        sent.futureResult.cascade(to: promise)
        context.write(data, promise: sent)
    }

    private func restart(_ context: ChannelHandlerContext, limit: TimeAmount? = nil) {
        deadline?.cancel()
        deadline = context.eventLoop.assumeIsolated().scheduleTask(in: limit ?? self.limit) {
            context.close(promise: nil)
        }
    }
}

/// The open connections of one server, and since when their clients have taken
/// nothing of what is waiting for them.
final class StalledConnections: Sendable {
    private let capacity: Int
    let patience: TimeAmount
    private let stalledSince = Mutex<[ObjectIdentifier: NIODeadline?]>([:])

    /// `patience`: how long a client may read nothing while others wait for its place.
    init(capacity: Int, patience: TimeAmount) {
        self.capacity = capacity
        self.patience = patience
    }

    /// True when `connection` must make room: every place is taken, and no other
    /// client has stalled for longer.
    func mustClose(_ connection: ObjectIdentifier, stalledSince since: NIODeadline?) -> Bool {
        stalledSince.withLock { all in
            all[connection] = .some(since)
            guard all.count >= capacity, let since, .now() - since > patience,
                  since == all.values.compactMap({ $0 }).min()
            else { return false }
            // At once, so that a second one does not go for the same new client.
            all[connection] = nil
            return true
        }
    }

    func remove(_ connection: ObjectIdentifier) {
        stalledSince.withLock { $0[connection] = nil }
    }
}

/// Watches whether the client takes what it is sent. Waiting for synthesis is not
/// stalling: then nothing is left to take.
final class StalledReaderHandler: ChannelOutboundHandler, RemovableChannelHandler {
    typealias OutboundIn = HTTPResponsePart
    typealias OutboundOut = HTTPResponsePart

    private let connections: StalledConnections
    private var check: Scheduled<Void>?
    private var stalledSince: NIODeadline?
    /// Bytes that the client had not acknowledged at the last check, and bytes
    /// written since. Without headers and framing, so progress is never invented.
    private var untaken = 0
    private var written = 0

    init(_ connections: StalledConnections) { self.connections = connections }

    func handlerAdded(context: ChannelHandlerContext) {
        _ = connections.mustClose(ObjectIdentifier(self), stalledSince: nil)
        scheduleCheck(context)
    }

    func handlerRemoved(context: ChannelHandlerContext) {
        check?.cancel()
        connections.remove(ObjectIdentifier(self))
    }

    func write(context: ChannelHandlerContext, data: NIOAny, promise: EventLoopPromise<Void>?) {
        if case .body(let buffer) = unwrapOutboundIn(data) { written += buffer.readableBytes }
        context.write(data, promise: promise)
    }

    private func scheduleCheck(_ context: ChannelHandlerContext) {
        let interval = TimeAmount.nanoseconds(connections.patience.nanoseconds / 30)
        check = context.eventLoop.assumeIsolated().scheduleTask(in: interval) { [self] in
            scheduleCheck(context)
            look(context)
        }
    }

    private func look(_ context: ChannelHandlerContext) {
        // What NIO holds, and what the socket holds.
        guard let options = context.channel.syncOptions,
              let queued = try? options.getOption(.bufferedWritableBytes),
              let sending = try? options.getOption(.socketOption(.init(rawValue: SO_NWRITE)))
        else { return }
        let now = queued + Int(sending)
        if now == 0 {
            stalledSince = nil
        } else if stalledSince == nil || now < untaken + written {
            stalledSince = .now()
        }
        untaken = now
        written = 0
        if connections.mustClose(ObjectIdentifier(self), stalledSince: stalledSince) { context.close(promise: nil) }
    }
}
