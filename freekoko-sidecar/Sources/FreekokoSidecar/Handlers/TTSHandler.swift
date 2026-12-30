// Handlers/TTSHandler.swift
//
// POST /tts        — validate → plan → generate → concatenate → encode WAV → respond.
// POST /tts/stream — validate → plan → stream PCM frames as each chunk completes.
// POST /tts/plan   — validate → plan → respond with the chunks' source offsets.
//
// Another endpoint that speaks needs only `decode`, `validate` and `wholeAudio`.

import Foundation
import HTTPTypes
import Hummingbird
import NIOCore
import Synchronization

struct TTSRequest: Decodable {
    let text: String
    var voice: String?
    var speed: Float?
    var model: String?
    var params: [String: ParamValue]?
    var pronunciations: PronunciationList?
}

/// A failed request, before it takes the shape of an endpoint's error body.
struct TTSRequestError: Error {
    let status: HTTPResponse.Status
    let code: String
    let message: String
    var details: [String: any Sendable] = [:]
    /// In seconds, for the `Retry-After` header.
    var retryAfter: Int?
}

/// Custom `x-freekoko-*` response headers. `HTTPField.Name.init(String)` is a
/// failable initializer that only fails for names containing characters illegal
/// in HTTP field names — these literals are all valid, but wrapping them in
/// static constants initialized once at load time avoids littering the
/// handlers with `try!`/`!` force-unwraps on fixed string literals.
private enum FreekokoHeaders {
    /// Crash at process start (not per-request) if any of these literals are
    /// ever edited to something invalid.
    static let voice: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-voice") else {
            fatalError("invalid HTTP field name literal: x-freekoko-voice")
        }
        return name
    }()
    static let model: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-model") else {
            fatalError("invalid HTTP field name literal: x-freekoko-model")
        }
        return name
    }()
    static let durationMs: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-duration-ms") else {
            fatalError("invalid HTTP field name literal: x-freekoko-duration-ms")
        }
        return name
    }()
    static let sampleCount: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-sample-count") else {
            fatalError("invalid HTTP field name literal: x-freekoko-sample-count")
        }
        return name
    }()
    static let totalChunks: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-total-chunks") else {
            fatalError("invalid HTTP field name literal: x-freekoko-total-chunks")
        }
        return name
    }()
    static let sampleRate: HTTPField.Name = {
        guard let name = HTTPField.Name("x-freekoko-sample-rate") else {
            fatalError("invalid HTTP field name literal: x-freekoko-sample-rate")
        }
        return name
    }()
}

enum TTSHandler {

    /// Samples of silence inserted between chunks (0.15 s; 3600 at 24 kHz).
    static func interChunkSilenceSamples(sampleRate: Int) -> Int {
        Int((0.15 * Double(sampleRate)).rounded())
    }

    /// Hard input ceiling for the legacy `/tts` endpoint (per ARCHITECTURE §2.3), in
    /// UTF-16 units like JavaScript's `length`, before and after pronunciations.
    /// `/tts/stream` deliberately drops this cap — see plan §"Phase 1".
    private static let maxTextLength = 8000

    /// Ceilings for all pauses together: where the whole audio is held in
    /// memory, and on a stream.
    private static let maxTotalPauseMilliseconds = 60_000
    private static let maxStreamPauseMilliseconds = 3_600_000

    /// Ceiling for a reply that is held in memory. The slowest voice at half speed
    /// needs about 25 minutes for 8000 characters; long numbers take more.
    private static let maxAudioSeconds = 45 * 60

    /// Ceiling for the text of all requests that are synthesised before they are
    /// answered: they run to the end even when their clients have left. A short
    /// text costs the engine more than its length says, hence `minPendingLength`.
    private static let maxPendingLength = 4 * maxTextLength
    private static let minPendingLength = 400
    private static let pendingLength = Mutex(0)

    /// 4-byte ASCII magic prefix for `/tts/stream` responses ("FKST" = FreeKoko STream).
    static let streamMagic: [UInt8] = [0x46, 0x4B, 0x53, 0x54]

    // MARK: - /tts

    /// Also for `/v1/audio/speech`. Fits the app's largest dictionary: 500 entries of
    /// 100 + 200 UTF-16 units at 3 bytes are 450,000 bytes, and 900,000 if JSON
    /// escapes every one; keys and 8000 characters of text add less than 70,000.
    static let bodyLimit = 1024 * 1024

    /// Does not watch for the client leaving: an inbound close looks the same as
    /// a client that only shut down its sending side and still wants the audio.
    static func handle(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let startedAt: Date
        let validated: ValidatedRequest
        let sampleCount: Int
        let wav: Data
        do {
            validated = try await validate(decode(request, upTo: bodyLimit), bounded: true)
            startedAt = Date()
            let sampleRate = validated.engine.sampleRate
            (sampleCount, wav) = try await wholeAudio(validated) {
                try WAVEncoder.encode(samples: $0, sampleRate: sampleRate)
            }
        } catch let error as TTSRequestError {
            return errorResponse(error)
        }

        let engine = validated.engine
        let durationMs = Int(Date().timeIntervalSince(startedAt) * 1000)

        JSONLogger.info("tts_done", [
            "model": engine.id,
            "voice": validated.voice,
            "speed": Double(validated.speed),
            "chunks": validated.plan.chunks.count,
            "samples": sampleCount,
            "bytes": wav.count,
            "text_length": validated.textLength,
            "duration_ms": durationMs,
        ])

        let buffer = ByteBuffer(data: wav)
        var headers: HTTPFields = [:]
        headers[.contentType] = "audio/wav"
        headers[.contentLength] = String(wav.count)
        headers[FreekokoHeaders.model] = engine.id
        headers[FreekokoHeaders.voice] = validated.voice
        headers[FreekokoHeaders.durationMs] = String(durationMs)
        headers[FreekokoHeaders.sampleCount] = String(sampleCount)
        return Response(
            status: .ok,
            headers: headers,
            body: .init(byteBuffer: buffer)
        )
    }

    // MARK: - /tts/stream

    /// Streaming endpoint. Wire format:
    ///
    ///   Preamble (16 B): ["FKST"][u32 BE sampleRate][u32 BE totalChunks][u32 BE 0]
    ///   Per chunk:       [u32 BE chunkIndex][u32 BE pcmByteLen][Float32 LE PCM bytes]
    ///
    /// Frames carry **speech-only** PCM; the 0.15 s inter-chunk silence is re-inserted
    /// client-side during WAV assembly and playback scheduling so saved WAVs remain
    /// byte-identical to `/tts`. See plan §"Inter-chunk silence (parity rule)".
    static func handleStream(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        // The streaming endpoint intentionally drops the 8k character cap — long
        // inputs are precisely the case streaming exists to serve.
        let validated: ValidatedRequest
        do {
            validated = try await validate(decode(request, upTo: streamBodyLimit), bounded: false)
        } catch let error as TTSRequestError {
            return errorResponse(error)
        }

        let engine = validated.engine
        let chunks = validated.plan.chunks
        let voice = validated.voice
        let speed = validated.speed
        let textLength = validated.textLength
        let totalChunks = chunks.count
        let sampleRate = engine.sampleRate

        var headers: HTTPFields = [:]
        headers[.contentType] = "application/octet-stream"
        headers[FreekokoHeaders.model] = engine.id
        headers[FreekokoHeaders.voice] = voice
        headers[FreekokoHeaders.totalChunks] = String(totalChunks)
        headers[FreekokoHeaders.sampleRate] = String(sampleRate)

        let startedAt = Date()
        // A single speech chunk is synthesised before the 200 is sent, so that
        // its failure can still become an error status.
        var onlySpeech: [Float]?
        if validated.plan.speechCount == 1,
           let index = chunks.firstIndex(where: \.isSpeech) {
            do {
                onlySpeech = try await admitted(validated) {
                    try await synthesize(chunks[index], for: validated)
                }
            } catch let error as TTSRequestError {
                return errorResponse(error)
            } catch let error where !(error is CancellationError) {
                return errorResponse(synthesisFailed(error, chunk: index, for: validated))
            }
        }

        let body = ResponseBody { [onlySpeech] writer in
            JSONLogger.info("tts_stream_start", [
                "model": engine.id,
                "voice": voice,
                "speed": Double(speed),
                "text_length": textLength,
                "total_chunks": totalChunks,
                "sample_rate": sampleRate,
            ])

            // Preamble — 16 B, sent up front so the client can size buffers and
            // know how many chunk frames to expect.
            var preamble = ByteBuffer()
            preamble.reserveCapacity(16)
            preamble.writeBytes(Self.streamMagic)
            preamble.writeInteger(UInt32(sampleRate), endianness: .big, as: UInt32.self)
            preamble.writeInteger(UInt32(totalChunks), endianness: .big, as: UInt32.self)
            preamble.writeInteger(UInt32(0), endianness: .big, as: UInt32.self) // reserved
            try await writer.write(preamble)

            var sentChunks = 0
            do {
                for (i, chunk) in chunks.enumerated() {
                    // Between-chunk cancellation point. The engine serialises
                    // `synthesize`, so this fires before kicking off the next inference.
                    try Task.checkCancellation()

                    let samples: [Float]
                    if let onlySpeech, chunk.isSpeech {
                        samples = onlySpeech
                    } else {
                        samples = try await synthesize(chunk, for: validated)
                    }

                    let pcmByteLen = samples.count * MemoryLayout<Float32>.size
                    var frame = ByteBuffer()
                    frame.reserveCapacity(8 + pcmByteLen)
                    frame.writeInteger(UInt32(i), endianness: .big, as: UInt32.self)
                    frame.writeInteger(UInt32(pcmByteLen), endianness: .big, as: UInt32.self)
                    // Float32 little-endian on every supported Apple Silicon host;
                    // the array's storage layout matches the wire format directly.
                    samples.withUnsafeBufferPointer { ptr in
                        _ = frame.writeBytes(UnsafeRawBufferPointer(ptr))
                    }

                    try await writer.write(frame)
                    sentChunks += 1

                    JSONLogger.info("tts_stream_chunk", [
                        "voice": voice,
                        "chunk_index": i,
                        "total_chunks": totalChunks,
                        "sample_count": samples.count,
                        "ms_since_start": Int(Date().timeIntervalSince(startedAt) * 1000),
                    ])
                }

                try await writer.finish(nil)

                JSONLogger.info("tts_stream_complete", [
                    "voice": voice,
                    "total_chunks": totalChunks,
                    "sent_chunks": sentChunks,
                    "total_ms": Int(Date().timeIntervalSince(startedAt) * 1000),
                ])
            } catch where error is CancellationError || isClientGone(error) {
                JSONLogger.info("tts_stream_cancelled", [
                    "voice": voice,
                    "total_chunks": totalChunks,
                    "sent_chunks": sentChunks,
                    "total_ms": Int(Date().timeIntervalSince(startedAt) * 1000),
                ])
                // Re-throw so Hummingbird tears down the response — we don't
                // try to write a trailer because the connection is gone.
                throw error
            } catch {
                JSONLogger.error("tts_stream_error", [
                    "model": engine.id,
                    "voice": voice,
                    "total_chunks": totalChunks,
                    "sent_chunks": sentChunks,
                    "error": String(describing: error),
                    "total_ms": Int(Date().timeIntervalSince(startedAt) * 1000),
                ])
                throw error
            }
        }

        return Response(status: .ok, headers: headers, body: body)
    }

    /// Only the response writer throws NIO's errors; the engines never do.
    static func isClientGone(_ error: any Error) -> Bool {
        error is ChannelError || error is IOError || error is NIOAsyncWriterError
    }

    // MARK: - /tts/plan

    /// The chunks `/tts/stream` would send for the same body, without audio.
    static func handlePlan(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let validated: ValidatedRequest
        do {
            validated = try await validate(decode(request, upTo: streamBodyLimit), bounded: false)
        } catch let error as TTSRequestError {
            return errorResponse(error)
        }
        return try await offPool(size: validated.textLength) {
            try JSONResponse.make([
                "model": validated.engine.id,
                "sampleRate": validated.engine.sampleRate,
                "gapMs": 150,
                "chunks": validated.plan.chunks.enumerated().map { index, chunk in
                    var entry = [
                        "index": index, "start": chunk.range.lowerBound, "end": chunk.range.upperBound,
                    ]
                    if case .pause(let milliseconds) = chunk.content { entry["pauseMs"] = milliseconds }
                    return entry
                },
            ] as [String: Any])
        }
    }

    // MARK: - Work off the thread pool

    /// Large jobs have a queue of their own, so a small one never waits for them.
    private static let largeWorkers = workers(3)
    private static let smallWorkers = workers(2)

    private static func workers(_ count: Int) -> OperationQueue {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = count
        queue.qualityOfService = .userInitiated
        return queue
    }

    /// For work that grows with the request. The threads of Swift's own pool also
    /// answer /health, which the app expects within a second. `size` is in bytes,
    /// characters or samples; up to 65,536 of any take some 20 ms at most.
    static func offPool<Result: Sendable>(
        size: Int, _ work: @escaping @Sendable () throws -> Result
    ) async throws -> Result {
        let queue = size > 65_536 ? largeWorkers : smallWorkers
        return try await withCheckedThrowingContinuation { continuation in
            queue.addOperation { continuation.resume(with: Swift.Result { try work() }) }
        }
    }

    // MARK: - Shared synthesis

    /// The whole request as one encoded reply.
    /// Throws `TTSRequestError`, what `encode` throws, or `CancellationError` when
    /// the task is cancelled.
    static func wholeAudio(
        _ request: ValidatedRequest, encode: @escaping @Sendable ([Float]) throws -> Data
    ) async throws -> (sampleCount: Int, data: Data) {
        try await admitted(request) {
            let samples = try await render(request)
            return (samples.count, try await offPool(size: samples.count) { try encode(samples) })
        }
    }

    /// Runs `work`, which synthesises before the answer starts, unless too much of
    /// that is pending already.
    private static func admitted<Result>(
        _ request: ValidatedRequest, _ work: () async throws -> Result
    ) async throws -> Result {
        let cost = max(request.spokenLength, minPendingLength)
        let isAdmitted = pendingLength.withLock { pending in
            guard pending + cost <= maxPendingLength else { return false }
            pending += cost
            return true
        }
        guard isAdmitted else {
            throw TTSRequestError(
                status: .tooManyRequests,
                code: "server_busy",
                message: "The server is still working on other requests. Try again in a moment.",
                retryAfter: 10
            )
        }
        defer { pendingLength.withLock { $0 -= cost } }
        return try await work()
    }

    /// The whole request as one buffer, with the silence between chunks.
    private static func render(_ request: ValidatedRequest) async throws -> [Float] {
        let engine = request.engine
        let chunks = request.plan.chunks
        let gap = interChunkSilenceSamples(sampleRate: engine.sampleRate)
        var combined: [Float] = []
        combined.reserveCapacity(chunks.count * engine.sampleRate)

        for (i, chunk) in chunks.enumerated() {
            do {
                try Task.checkCancellation()
                let samples = try await synthesize(chunk, for: request)
                if i > 0 {
                    combined.append(contentsOf: repeatElement(0.0, count: gap))
                }
                combined.append(contentsOf: samples)
                if combined.count > maxAudioSeconds * engine.sampleRate {
                    throw TTSRequestError(
                        status: .badRequest,
                        code: "audio_too_long",
                        message: "The audio is longer than \(maxAudioSeconds / 60) minutes. Split the text, or use /tts/stream."
                    )
                }
            } catch let error as TTSRequestError {
                throw error
            } catch is CancellationError {
                JSONLogger.info("tts_cancelled", [
                    "model": engine.id,
                    "voice": request.voice,
                    "chunk_index": i,
                    "total_chunks": chunks.count,
                ])
                throw CancellationError()
            } catch {
                throw synthesisFailed(error, chunk: i, for: request)
            }
        }
        return combined
    }

    /// The one buffer for a chunk.
    ///
    /// Speech with nothing to pronounce (a "***" separator, a run of emoji)
    /// becomes 0.1 s of silence when there is other speech, because the
    /// stream has already announced its chunk count. Not zero samples: Web Audio
    /// refuses empty buffers. As the only speech it is an error.
    private static func synthesize(
        _ chunk: SpeechPlan.Chunk, for request: ValidatedRequest
    ) async throws -> [Float] {
        let sampleRate = request.engine.sampleRate
        switch chunk.content {
        case .pause(let milliseconds):
            return [Float](repeating: 0, count: SpeechPlan.pauseSamples(
                milliseconds: milliseconds, sampleRate: sampleRate
            ))
        case .speech(let text):
            do {
                return try await speak(text, for: request)
            } catch is NothingToPronounceError where request.plan.speechCount > 1 {
                return [Float](repeating: 0, count: sampleRate / 10)
            }
        }
    }

    /// Applies the pronunciations. Text that outgrew the engine's limit is split
    /// again and its pieces joined, so a chunk stays one buffer.
    private static func speak(_ text: String, for request: ValidatedRequest) async throws -> [Float] {
        let engine = request.engine
        var pieces = [text]
        if let pronunciations = request.pronunciations {
            pieces = TextChunker.chunk(pronunciations.apply(to: text), maxChars: engine.maxChunkChars)
        }
        var joined: [Float] = []
        for piece in pieces {
            do {
                try Task.checkCancellation()
                let samples = try await engine.synthesize(
                    text: piece, voice: request.voice, speed: request.speed, params: request.params
                )
                if pieces.count == 1 { return samples }
                if !joined.isEmpty {
                    joined += repeatElement(0, count: interChunkSilenceSamples(sampleRate: engine.sampleRate))
                }
                joined += samples
            } catch is NothingToPronounceError {
                // Skipped; only an error when no piece can be spoken.
            }
        }
        // Also reached when the replacements left no text at all.
        if joined.isEmpty { throw NothingToPronounceError() }
        return joined
    }

    private static func synthesisFailed(
        _ error: any Error, chunk: Int, for request: ValidatedRequest
    ) -> TTSRequestError {
        if error is NothingToPronounceError {
            return unpronounceable()
        }
        JSONLogger.error("tts_error", [
            "model": request.engine.id,
            "voice": request.voice,
            "chunk_index": chunk,
            "total_chunks": request.plan.chunks.count,
            "error": String(describing: error),
        ])
        return TTSRequestError(
            status: .internalServerError,
            code: "synthesis_failed",
            message: "Engine error: \(error.localizedDescription)"
        )
    }

    // MARK: - Shared validation

    struct ValidatedRequest {
        let engine: any TTSEngine
        /// Ranges refer to the request text as sent.
        let plan: SpeechPlan
        /// In UTF-16 units, without surrounding whitespace.
        let textLength: Int
        /// `textLength` after the pronunciations.
        let spokenLength: Int
        let voice: String
        let speed: Float
        /// One value for every parameter the engine declares.
        let params: [String: ParamValue]
        let pronunciations: Pronunciations?
    }

    /// Larger than for `/tts`: streaming exists precisely to serve long texts.
    private static let streamBodyLimit = 4 * 1024 * 1024

    static func decode<Payload: Decodable & Sendable>(
        _ request: Request, upTo limit: Int, as type: Payload.Type = TTSRequest.self
    ) async throws -> Payload {
        do {
            let body = try await request.body.collect(upTo: limit)
            return try await offPool(size: body.readableBytes) { try JSONDecoder().decode(type, from: Data(buffer: body)) }
        } catch {
            throw TTSRequestError(
                status: .badRequest,
                code: "invalid_json",
                message: "Request body must be valid JSON: \(error.localizedDescription)"
            )
        }
    }

    /// Throws `TTSRequestError`. `bounded` applies the 8000-character and 60 s pause
    /// limits of endpoints that answer with the whole audio at once.
    static func validate(_ payload: TTSRequest, bounded: Bool) async throws -> ValidatedRequest {
        let modelID = payload.model ?? EngineWrapper.defaultModelID
        guard let model = await EngineWrapper.shared.model(modelID) else {
            throw modelNotFoundError(modelID)
        }
        guard model.loaded else {
            throw TTSRequestError(
                status: .serviceUnavailable,
                code: "model_not_loaded",
                message: modelID == EngineWrapper.defaultModelID
                    ? "Model is still loading, retry shortly."
                    : "Model '\(modelID)' is still loading or failed to load."
            )
        }

        return try await offPool(size: payload.text.utf8.count) { try check(payload, against: model, bounded: bounded) }
    }

    private static func check(
        _ payload: TTSRequest, against model: RegisteredModel, bounded: Bool
    ) throws -> ValidatedRequest {
        let engine = model.engine

        // Validate text.
        let text = payload.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            throw TTSRequestError(
                status: .badRequest,
                code: "text_empty",
                message: "Text field is required and must not be empty."
            )
        }
        let textLength = text.utf16.count
        if bounded, textLength > maxTextLength {
            throw TTSRequestError(
                status: .badRequest,
                code: "text_too_long",
                message: "Text exceeds \(maxTextLength) character limit.",
                details: ["length": textLength]
            )
        }

        // Validate voice.
        let requestedVoice = payload.voice ?? engine.defaultVoice
        let voice: String
        switch engine.accepts(voice: requestedVoice, loaded: model.voices) {
        case .accepted(let accepted):
            voice = accepted
        case .unknown(let unknown):
            throw TTSRequestError(
                status: .badRequest,
                code: "voice_not_found",
                message: "Voice '\(unknown)' is not available.",
                details: ["voice": unknown]
            )
        case .invalid(let reason):
            throw TTSRequestError(
                status: .badRequest,
                code: "invalid_voice",
                message: reason,
                details: ["voice": requestedVoice]
            )
        }

        // Validate speed.
        let speed = payload.speed ?? 1.0
        if !(0.5...2.0).contains(speed) {
            throw TTSRequestError(
                status: .badRequest,
                code: "invalid_speed",
                message: "Speed must be between 0.5 and 2.0.",
                details: ["speed": Double(speed)]
            )
        }

        // Validate params, starting from the defaults.
        var params = Dictionary(
            uniqueKeysWithValues: engine.params.map { ($0.id, $0.defaultValue) }
        )
        for (id, value) in payload.params ?? [:] {
            guard let param = engine.params.first(where: { $0.id == id }) else {
                throw invalidParam(id, "Model '\(engine.id)' has no parameter '\(id)'.")
            }
            guard param.accepts(value) else {
                throw invalidParam(id, "Value for parameter '\(id)' is not allowed.")
            }
            params[id] = value
        }

        var pronunciations: Pronunciations?
        if let list = payload.pronunciations {
            guard let entries = list.entries, let valid = Pronunciations(entries) else {
                throw invalidParam("pronunciations", """
                    Pronunciations must be at most 1000 entries with a 'from' of 1 to 100 \
                    characters and a 'to' of at most 200.
                    """)
            }
            pronunciations = entries.isEmpty ? nil : valid
        }

        let plan = SpeechPlan(text: payload.text, maxChunkChars: engine.maxChunkChars)
        if bounded, plan.totalPauseMilliseconds > maxTotalPauseMilliseconds {
            throw invalidParam("text", "Pauses add up to more than 60 seconds.")
        }
        if plan.totalPauseMilliseconds > maxStreamPauseMilliseconds {
            throw invalidParam("text", "Pauses add up to more than one hour.")
        }
        let spokenLength = try checkSpeech(of: plan, with: pronunciations, for: engine, bounded: bounded)

        return ValidatedRequest(
            engine: engine, plan: plan, textLength: textLength, spokenLength: spokenLength ?? textLength,
            voice: voice, speed: speed, params: params, pronunciations: pronunciations
        )
    }

    /// Refuses a text with nothing to say, and replacements that make a chunk, or a
    /// `bounded` text, too long. The length after replacements, nil without any.
    private static func checkSpeech(
        of plan: SpeechPlan, with pronunciations: Pronunciations?, for engine: any TTSEngine, bounded: Bool
    ) throws -> Int? {
        let limit = TextChunker.maxUTF16Length(maxChars: engine.maxChunkChars)
        var total = 0
        var speaks = false
        for case .speech(let text) in plan.chunks.lazy.map(\.content) {
            guard let pronunciations else {
                speaks = SpeechPlan.hasSomethingToSay(text)
                if speaks { break }
                continue
            }
            let spoken = pronunciations.apply(to: text)
            let length = spoken.utf16.count
            total += length
            if length > limit || (bounded && total > maxTextLength) {
                throw invalidParam("pronunciations", "The replacements make the text too long.")
            }
            speaks = speaks || SpeechPlan.hasSomethingToSay(spoken)
        }
        guard speaks else { throw unpronounceable() }
        return pronunciations == nil ? nil : total
    }

    // MARK: - Error response helpers

    static func modelNotFound(_ id: String) -> Response {
        errorResponse(modelNotFoundError(id))
    }

    private static func modelNotFoundError(_ id: String) -> TTSRequestError {
        TTSRequestError(
            status: .badRequest,
            code: "model_not_found",
            message: "Model '\(id)' does not exist.",
            details: ["model": id]
        )
    }

    private static func unpronounceable() -> TTSRequestError {
        TTSRequestError(
            status: .badRequest,
            code: "text_unpronounceable",
            message: NothingToPronounceError().localizedDescription
        )
    }

    private static func invalidParam(_ id: String, _ message: String) -> TTSRequestError {
        TTSRequestError(
            status: .badRequest,
            code: "invalid_param",
            message: message,
            details: ["param": id]
        )
    }

    static func errorResponse(_ error: TTSRequestError) -> Response {
        var payload: [String: Any] = [
            "error": error.code,
            "message": error.message,
        ]
        if !error.details.isEmpty {
            payload["details"] = error.details
        }
        let data = (try? JSONSerialization.data(
            withJSONObject: payload,
            options: [.sortedKeys]
        )) ?? Data("{\"error\":\"\(error.code)\"}".utf8)
        let buffer = ByteBuffer(data: data)
        var headers: HTTPFields = [.contentType: "application/json"]
        headers[.retryAfter] = error.retryAfter.map(String.init)
        return Response(status: error.status, headers: headers, body: .init(byteBuffer: buffer))
    }
}
