// FrontDoor.swift
//
// What the server refuses before a handler sees it: requests that no local
// program would send, and connections that never finish a request.

import Foundation
import HTTPTypes
import Hummingbird
import NIOCore
import NIOHTTPTypes

enum Loopback {

    /// "localhost", an address in 127.0.0.0/8, or "::1".
    static func isHost(_ host: String) -> Bool {
        if host.lowercased() == "localhost" { return true }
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
/// and the content type makes a browser ask first, which is never answered.
struct FrontDoorMiddleware<Context: RequestContext>: RouterMiddleware {

    private static var host: HTTPField.Name { HTTPField.Name("host")! }

    func handle(
        _ request: Request, context: Context, next: (Request, Context) async throws -> Response
    ) async throws -> Response {
        guard let error = Self.refusal(of: request) else { return try await next(request, context) }
        return request.uri.path.hasPrefix("/v1/")
            ? try OpenAIHandler.errorResponse(error)
            : TTSHandler.errorResponse(error)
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

    init(limit: TimeAmount) { self.limit = limit }

    func handlerAdded(context: ChannelHandlerContext) { restart(context) }

    func handlerRemoved(context: ChannelHandlerContext) { deadline?.cancel() }

    func channelInactive(context: ChannelHandlerContext) {
        deadline?.cancel()
        context.fireChannelInactive()
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        switch unwrapInboundIn(data) {
        case .head where unanswered == 0:
            restart(context)
        case .end:
            unanswered += 1
            if unanswered > 0 { deadline?.cancel() }
        default:
            break
        }
        context.fireChannelRead(data)
    }

    func write(context: ChannelHandlerContext, data: NIOAny, promise: EventLoopPromise<Void>?) {
        guard case .end = unwrapOutboundIn(data) else { return context.write(data, promise: promise) }
        // Fulfilled when the bytes have reached the socket.
        let sent = context.eventLoop.makePromise(of: Void.self)
        sent.futureResult.assumeIsolated().whenComplete { [self] _ in
            unanswered -= 1
            if unanswered <= 0, context.channel.isActive { restart(context) }
        }
        sent.futureResult.cascade(to: promise)
        context.write(data, promise: sent)
    }

    private func restart(_ context: ChannelHandlerContext) {
        deadline?.cancel()
        deadline = context.eventLoop.assumeIsolated().scheduleTask(in: limit) {
            context.close(promise: nil)
        }
    }
}
