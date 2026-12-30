// Handlers/OpenAIHandler.swift
//
// POST /v1/audio/speech — OpenAI's speech request on top of `TTSHandler`.
// GET  /v1/models       — the registered models, plus the alias "tts-1".
//
// No CORS headers, so web pages cannot read the answers.

import AudioExport
import Foundation
import HTTPTypes
import Hummingbird
import NIOCore

enum OpenAIHandler {

    private struct SpeechRequest: Decodable, Sendable {
        let input: String
        var model: String?
        var voice: String?
        var responseFormat: String?
        /// Not Float: decoding 1e300 as one would fail instead of being clamped.
        var speed: Double?

        enum CodingKeys: String, CodingKey {
            case input, model, voice, speed
            case responseFormat = "response_format"
        }
    }

    private enum AudioFormat: String {
        case wav, pcm, aac, flac

        var contentType: String { "audio/\(rawValue)" }
    }

    private enum Headers {
        static let voice = HTTPField.Name("x-freekoko-voice")!
        static let model = HTTPField.Name("x-freekoko-model")!
        static let formatFallback = HTTPField.Name("x-freekoko-format-fallback")!
    }

    /// OpenAI's own voices. Clients send them without knowing ours.
    private static let stockVoices: Set = [
        "alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse",
    ]

    // MARK: - POST /v1/audio/speech

    static func handleSpeech(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        do {
            return try await speech(request)
        } catch let error as TTSRequestError {
            return try errorResponse(error)
        }
    }

    private static func speech(_ request: Request) async throws -> Response {
        let payload = try await TTSHandler.decode(request, upTo: TTSHandler.bodyLimit, as: SpeechRequest.self)

        // macOS has no MP3 encoder, and mp3 is what clients ask for by default:
        // they get WAV, labelled as such.
        let isFallback = (payload.responseFormat ?? "mp3") == "mp3"
        guard let format = isFallback ? .wav : AudioFormat(rawValue: payload.responseFormat ?? "") else {
            throw TTSRequestError(
                status: .badRequest,
                code: "unsupported_format",
                message: "response_format must be wav, pcm, aac, flac or mp3 (answered with WAV)."
            )
        }

        let modelID = await resolveModel(payload.model)
        let validated = try await TTSHandler.validate(
            TTSRequest(
                text: payload.input,
                voice: await resolveVoice(payload.voice, modelID: modelID),
                speed: payload.speed.map { Float(min(max($0, 0.5), 2.0)) },
                model: modelID
            ),
            bounded: true
        )
        let sampleRate = validated.engine.sampleRate
        let audio = try await TTSHandler.wholeAudio(validated) {
            try encode($0, sampleRate: sampleRate, as: format)
        }.data

        var headers: HTTPFields = [:]
        headers[.contentType] = format.contentType
        headers[.contentLength] = String(audio.count)
        headers[Headers.model] = validated.engine.id
        headers[Headers.voice] = validated.voice
        if isFallback { headers[Headers.formatFallback] = "mp3" }
        return Response(
            status: .ok, headers: headers, body: .init(byteBuffer: ByteBuffer(data: audio))
        )
    }

    // MARK: - Aliases

    /// Whatever is not an alias passes through, for `validate` to judge.
    private static func resolveModel(_ requested: String?) async -> String {
        guard let requested else { return EngineWrapper.defaultModelID }
        let isAlias = requested.hasPrefix("tts-") || requested.hasPrefix("gpt-")
        if isAlias, await EngineWrapper.shared.model(requested) == nil {
            return EngineWrapper.defaultModelID
        }
        return requested
    }

    private static func resolveVoice(_ requested: String?, modelID: String) async -> String? {
        guard let requested, let model = await EngineWrapper.shared.model(modelID),
              case .unknown = model.engine.accepts(voice: requested, loaded: model.voices)
        else { return requested }
        if let match = model.voices.first(where: { $0.id.hasSuffix("_\(requested)") }) {
            return match.id
        }
        return stockVoices.contains(requested) ? model.engine.defaultVoice : requested
    }

    // MARK: - Encoding

    private static func encode(_ samples: [Float], sampleRate: Int, as format: AudioFormat) throws -> Data {
        do {
            switch format {
            case .wav:
                return try WAVEncoder.encode(samples: samples, sampleRate: sampleRate)
            case .pcm:
                // The same 16-bit samples without the RIFF header.
                return try Data(WAVEncoder.encode(samples: samples, sampleRate: sampleRate).dropFirst(44))
            case .aac:
                return try AudioExport.encode(samples: samples, sampleRate: sampleRate, format: .aacADTS)
            case .flac:
                return try AudioExport.encode(samples: samples, sampleRate: sampleRate, format: .flac)
            }
        } catch {
            JSONLogger.error("encode_error", [
                "format": format.rawValue, "error": String(describing: error),
            ])
            throw TTSRequestError(
                status: .internalServerError,
                code: "synthesis_failed",
                message: "The audio could not be encoded as \(format.rawValue)."
            )
        }
    }

    // MARK: - GET /v1/models

    static func handleModels(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let ids = await EngineWrapper.shared.models.map(\.engine.id) + ["tts-1"]
        return try JSONResponse.make([
            "object": "list",
            "data": ids.map {
                ["id": $0, "object": "model", "created": 0, "owned_by": "freekoko"] as [String: Any]
            },
        ])
    }

    // MARK: - Errors

    static func errorResponse(_ error: TTSRequestError) throws -> Response {
        let param: String? = switch error.code {
        case "model_not_found", "model_not_loaded": "model"
        case "voice_not_found", "invalid_voice": "voice"
        case "unsupported_format": "response_format"
        // `invalid_param` can only be about the pauses in the text here.
        case "text_empty", "text_too_long", "text_unpronounceable", "audio_too_long", "invalid_param": "input"
        default: nil
        }
        var response = try JSONResponse.make([
            "error": [
                "message": error.message,
                "type": error.status.code < 500 ? "invalid_request_error" : "server_error",
                "param": param ?? NSNull(),
                "code": error.code,
            ] as [String: Any],
        ], status: error.status)
        response.headers[.retryAfter] = error.retryAfter.map(String.init)
        return response
    }
}
