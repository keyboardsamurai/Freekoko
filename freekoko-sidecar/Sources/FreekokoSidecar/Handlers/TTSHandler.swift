// Handlers/TTSHandler.swift
//
// POST /tts        — validate → chunk → generate → concatenate → encode WAV → respond.
// POST /tts/stream — validate → chunk → stream PCM frames as each chunk completes.

import Foundation
import HTTPTypes
import Hummingbird
import NIOCore

struct TTSRequest: Codable {
    let text: String
    let voice: String?
    let speed: Float?
    let model: String?
    let params: [String: ParamValue]?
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

    /// Hard input ceiling for the legacy `/tts` endpoint (per ARCHITECTURE §2.3).
    /// `/tts/stream` deliberately drops this cap — see plan §"Phase 1".
    private static let maxTextLength = 8000

    /// 4-byte ASCII magic prefix for `/tts/stream` responses ("FKST" = FreeKoko STream).
    static let streamMagic: [UInt8] = [0x46, 0x4B, 0x53, 0x54]

    // MARK: - /tts (unchanged behavior — byte-identical responses)

    /// Does not watch for the client leaving: an inbound close looks the same as
    /// a client that only shut down its sending side and still wants the audio.
    static func handle(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let validated: ValidatedRequest
        switch await validate(request: request, enforceMaxLength: true) {
        case .ok(let v): validated = v
        case .err(let r): return r
        }

        let engine = validated.engine
        let chunks = TextChunker.chunk(validated.text, maxChars: engine.maxChunkChars)
        if chunks.isEmpty {
            return errorResponse(
                .badRequest,
                code: "text_empty",
                message: "Text produced no usable chunks."
            )
        }

        let startedAt = Date()
        let silenceSamples = interChunkSilenceSamples(sampleRate: engine.sampleRate)
        var combined: [Float] = []
        combined.reserveCapacity(chunks.count * engine.sampleRate)

        for (i, chunk) in chunks.enumerated() {
            do {
                try Task.checkCancellation()
                let samples = try await synthesize(chunk, of: chunks.count, for: validated)
                if i > 0 {
                    combined.append(contentsOf: repeatElement(0.0, count: silenceSamples))
                }
                combined.append(contentsOf: samples)
            } catch is CancellationError {
                JSONLogger.info("tts_cancelled", [
                    "model": engine.id,
                    "voice": validated.voice,
                    "chunk_index": i,
                    "total_chunks": chunks.count,
                ])
                throw CancellationError()
            } catch {
                return synthesisFailed(error, chunk: i, of: chunks.count, for: validated)
            }
        }

        let wav = WAVEncoder.encode(samples: combined, sampleRate: engine.sampleRate, channels: 1)
        let durationMs = Int(Date().timeIntervalSince(startedAt) * 1000)

        JSONLogger.info("tts_done", [
            "model": engine.id,
            "voice": validated.voice,
            "speed": Double(validated.speed),
            "chunks": chunks.count,
            "samples": combined.count,
            "bytes": wav.count,
            "text_length": validated.text.count,
            "duration_ms": durationMs,
        ])

        let buffer = ByteBuffer(data: wav)
        var headers: HTTPFields = [:]
        headers[.contentType] = "audio/wav"
        headers[.contentLength] = String(wav.count)
        headers[FreekokoHeaders.model] = engine.id
        headers[FreekokoHeaders.voice] = validated.voice
        headers[FreekokoHeaders.durationMs] = String(durationMs)
        headers[FreekokoHeaders.sampleCount] = String(combined.count)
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
        switch await validate(request: request, enforceMaxLength: false) {
        case .ok(let v): validated = v
        case .err(let r): return r
        }

        let engine = validated.engine
        let chunks = TextChunker.chunk(validated.text, maxChars: engine.maxChunkChars)
        if chunks.isEmpty {
            return errorResponse(
                .badRequest,
                code: "text_empty",
                message: "Text produced no usable chunks."
            )
        }

        let voice = validated.voice
        let speed = validated.speed
        let textLength = validated.text.count
        let totalChunks = chunks.count
        let sampleRate = engine.sampleRate

        var headers: HTTPFields = [:]
        headers[.contentType] = "application/octet-stream"
        headers[FreekokoHeaders.model] = engine.id
        headers[FreekokoHeaders.voice] = voice
        headers[FreekokoHeaders.totalChunks] = String(totalChunks)
        headers[FreekokoHeaders.sampleRate] = String(sampleRate)

        let startedAt = Date()
        // A single chunk is synthesised before the 200 is sent, so that its
        // failure can still become an error status.
        var firstChunk: [Float]?
        if totalChunks == 1 {
            do {
                firstChunk = try await synthesize(chunks[0], of: 1, for: validated)
            } catch let error where !(error is CancellationError) {
                return synthesisFailed(error, chunk: 0, of: 1, for: validated)
            }
        }

        let body = ResponseBody { [firstChunk] writer in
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
                    if let firstChunk {
                        samples = firstChunk
                    } else {
                        samples = try await synthesize(chunk, of: totalChunks, for: validated)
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

    // MARK: - Shared synthesis

    /// A chunk with nothing to pronounce (a "***" separator, a run of emoji)
    /// becomes 0.1 s of silence when it is part of a longer text, because the
    /// stream has already announced its chunk count. Not zero samples: Web Audio
    /// refuses empty buffers. As the whole text it is an error.
    private static func synthesize(
        _ chunk: String, of totalChunks: Int, for request: ValidatedRequest
    ) async throws -> [Float] {
        do {
            return try await request.engine.synthesize(
                text: chunk,
                voice: request.voice,
                speed: request.speed,
                params: request.params
            )
        } catch is NothingToPronounceError where totalChunks > 1 {
            return [Float](repeating: 0, count: request.engine.sampleRate / 10)
        }
    }

    private static func synthesisFailed(
        _ error: any Error, chunk: Int, of totalChunks: Int, for request: ValidatedRequest
    ) -> Response {
        if error is NothingToPronounceError {
            return errorResponse(
                .badRequest,
                code: "text_unpronounceable",
                message: error.localizedDescription
            )
        }
        JSONLogger.error("tts_error", [
            "model": request.engine.id,
            "voice": request.voice,
            "chunk_index": chunk,
            "total_chunks": totalChunks,
            "error": String(describing: error),
        ])
        return errorResponse(
            .internalServerError,
            code: "synthesis_failed",
            message: "Engine error: \(error.localizedDescription)"
        )
    }

    // MARK: - Shared validation

    struct ValidatedRequest {
        let engine: any TTSEngine
        let text: String
        let voice: String
        let speed: Float
        /// One value for every parameter the engine declares.
        let params: [String: ParamValue]
    }

    enum ValidationResult {
        case ok(ValidatedRequest)
        case err(Response)
    }

    private static func validate(
        request: Request,
        enforceMaxLength: Bool
    ) async -> ValidationResult {
        // Decode body up front as JSON. The legacy `/tts` endpoint keeps its tight
        // 64 KB ceiling (paired with the 8k character cap); `/tts/stream` allows
        // larger bodies because the streaming path exists precisely to serve them.
        let bodyLimit = enforceMaxLength ? 64 * 1024 : 4 * 1024 * 1024
        let payload: TTSRequest
        do {
            let bodyBuffer = try await request.body.collect(upTo: bodyLimit)
            let bodyData = Data(buffer: bodyBuffer)
            payload = try JSONDecoder().decode(TTSRequest.self, from: bodyData)
        } catch {
            return .err(errorResponse(
                .badRequest,
                code: "invalid_json",
                message: "Request body must be valid JSON: \(error.localizedDescription)"
            ))
        }

        let modelID = payload.model ?? EngineWrapper.defaultModelID
        guard let model = await EngineWrapper.shared.model(modelID) else {
            return .err(modelNotFound(modelID))
        }
        let engine = model.engine

        guard model.loaded else {
            return .err(errorResponse(
                .serviceUnavailable,
                code: "model_not_loaded",
                message: modelID == EngineWrapper.defaultModelID
                    ? "Model is still loading, retry shortly."
                    : "Model '\(modelID)' is still loading or failed to load."
            ))
        }

        // Validate text.
        let text = payload.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            return .err(errorResponse(
                .badRequest,
                code: "text_empty",
                message: "Text field is required and must not be empty."
            ))
        }
        if enforceMaxLength, text.count > maxTextLength {
            return .err(errorResponse(
                .badRequest,
                code: "text_too_long",
                message: "Text exceeds \(maxTextLength) character limit.",
                details: ["length": text.count]
            ))
        }

        // Validate voice.
        let voice = payload.voice ?? engine.defaultVoice
        if !model.voices.contains(where: { $0.id == voice }) {
            return .err(errorResponse(
                .badRequest,
                code: "voice_not_found",
                message: "Voice '\(voice)' is not available.",
                details: ["voice": voice]
            ))
        }

        // Validate speed.
        let speed = payload.speed ?? 1.0
        if speed < 0.5 || speed > 2.0 {
            return .err(errorResponse(
                .badRequest,
                code: "invalid_speed",
                message: "Speed must be between 0.5 and 2.0.",
                details: ["speed": Double(speed)]
            ))
        }

        // Validate params, starting from the defaults.
        var params = Dictionary(
            uniqueKeysWithValues: engine.params.map { ($0.id, $0.defaultValue) }
        )
        for (id, value) in payload.params ?? [:] {
            guard let param = engine.params.first(where: { $0.id == id }) else {
                return .err(invalidParam(id, "Model '\(modelID)' has no parameter '\(id)'."))
            }
            guard param.accepts(value) else {
                return .err(invalidParam(id, "Value for parameter '\(id)' is not allowed."))
            }
            params[id] = value
        }

        return .ok(ValidatedRequest(
            engine: engine, text: text, voice: voice, speed: speed, params: params
        ))
    }

    // MARK: - Error response helpers

    static func modelNotFound(_ id: String) -> Response {
        errorResponse(
            .badRequest,
            code: "model_not_found",
            message: "Model '\(id)' does not exist.",
            details: ["model": id]
        )
    }

    private static func invalidParam(_ id: String, _ message: String) -> Response {
        errorResponse(
            .badRequest,
            code: "invalid_param",
            message: message,
            details: ["param": id]
        )
    }

    private static func errorResponse(
        _ status: HTTPResponse.Status,
        code: String,
        message: String,
        details: [String: Any] = [:]
    ) -> Response {
        var payload: [String: Any] = [
            "error": code,
            "message": message,
        ]
        if !details.isEmpty {
            payload["details"] = details
        }
        let data = (try? JSONSerialization.data(
            withJSONObject: payload,
            options: [.sortedKeys]
        )) ?? Data("{\"error\":\"\(code)\"}".utf8)
        let buffer = ByteBuffer(data: data)
        return Response(
            status: status,
            headers: [.contentType: "application/json"],
            body: .init(byteBuffer: buffer)
        )
    }
}
