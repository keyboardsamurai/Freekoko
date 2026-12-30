// Engine/TTSEngine.swift
//
// The seam between the HTTP handlers and a concrete TTS model.

import Foundation

/// A model parameter value: a bare JSON string or number.
enum ParamValue: Codable, Sendable, Equatable {
    case string(String)
    case number(Double)
    /// Any other JSON value. No parameter accepts it, so the request fails with
    /// `invalid_param` naming the parameter rather than `invalid_json`.
    case unsupported

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let string = try? container.decode(String.self) {
            self = .string(string)
        } else if let number = try? container.decode(Double.self) {
            self = .number(number)
        } else {
            self = .unsupported
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .unsupported: try container.encodeNil()
        }
    }
}

struct ModelParam: Codable, Sendable {
    let id: String
    let label: String
    /// "enum" | "number"
    let kind: String
    /// Enum only.
    var options: [String]?
    /// Number only.
    var min: Double?
    var max: Double?
    var step: Double?
    let defaultValue: ParamValue

    enum CodingKeys: String, CodingKey {
        case id, label, kind, options, min, max, step
        case defaultValue = "default"
    }

    func accepts(_ value: ParamValue) -> Bool {
        switch value {
        case .string(let string):
            return kind == "enum" && options?.contains(string) == true
        case .number(let number):
            return kind == "number"
                && number >= (min ?? -.infinity)
                && number <= (max ?? .infinity)
        case .unsupported:
            return false
        }
    }
}

struct EngineVoice: Codable, Sendable {
    let id: String
    let name: String
    /// BCP-47, e.g. "de-DE".
    let language: String
    /// "Female" | "Male" | nil
    var gender: String?
    /// "A" | "B" | nil
    var quality: String?
    var description: String?
    var recommended: Bool?
    /// Whether the voice may be one of several in a `VoiceBlend`. Not part of the API.
    var blendable = true
}

/// An engine's verdict on the `voice` of a request.
enum VoiceCheck: Equatable, Sendable {
    /// The voice to synthesise with and to report.
    case accepted(String)
    /// This voice id is not loaded.
    case unknown(String)
    /// Not a voice this engine could ever have; the text says why.
    case invalid(String)
}

/// `synthesize` throws this for a chunk without any speech in it, such as "***".
struct NothingToPronounceError: LocalizedError {
    var errorDescription: String? { "The text contains nothing that can be pronounced." }
}

/// One attempt at a text that exceeds a limit only the model can measure.
struct TextTooLongError: Error {}

/// `render(text)`; while that throws `TextTooLongError`, both halves of the text
/// joined. Halves meet at the whitespace nearest the middle, with the 0.15 s
/// that also separates chunks, or without a gap inside a word. What is still too
/// long after `depth` rounds becomes 0.1 s of silence: a stream must not break off.
func renderInHalves(
    _ text: String, sampleRate: Int, depth: Int = 8,
    isolation: isolated (any Actor)? = #isolation,
    render: (String) async throws -> [Float]
) async throws -> [Float] {
    try Task.checkCancellation()
    do {
        return try await render(text)
    } catch is TextTooLongError {
        guard depth > 0, text.count > 1 else { return [Float](repeating: 0, count: sampleRate / 10) }
    }
    let middle = text.index(text.startIndex, offsetBy: text.count / 2)
    let spaces = [
        text[..<middle].lastIndex(where: \.isWhitespace), text[middle...].firstIndex(where: \.isWhitespace),
    ].compactMap { $0 }
    let space = spaces.min {
        abs(text.distance(from: middle, to: $0)) < abs(text.distance(from: middle, to: $1))
    }
    let cut = space ?? middle
    let gap = space == nil ? 0 : TTSHandler.interChunkSilenceSamples(sampleRate: sampleRate)
    var joined: [Float] = []
    for half in [text[..<cut], text[cut...]] {
        let piece = half.trimmingCharacters(in: .whitespacesAndNewlines)
        if piece.isEmpty { continue }
        if !joined.isEmpty { joined += repeatElement(0, count: gap) }
        joined += try await renderInHalves(
            piece, sampleRate: sampleRate, depth: depth - 1, isolation: isolation, render: render
        )
    }
    return joined
}

protocol TTSEngine: Sendable {
    var id: String { get }
    var name: String { get }
    var sampleRate: Int { get }
    var defaultVoice: String { get }
    var maxChunkChars: Int { get }
    var params: [ModelParam] { get }

    func load(assetsURL: URL) async throws
    func isLoaded() async -> Bool
    /// Only voices that can actually be synthesised. `EngineWrapper` reads this
    /// and `isLoaded()` once after `load`, so neither may change later.
    func voices() async -> [EngineVoice]
    /// Checks a requested voice against the `loaded` ones. `synthesize` must not
    /// fail because of a voice accepted here: a stream has sent its 200 by then.
    nonisolated func accepts(voice: String, loaded: [EngineVoice]) -> VoiceCheck
    /// One chunk in, mono Float32 PCM at `sampleRate` out. `params` holds a
    /// validated value for every entry of `self.params`. Implementations should
    /// call `Task.checkCancellation()` on entry, so a request cancelled while
    /// queued behind another one never starts inference.
    func synthesize(
        text: String,
        voice: String,
        speed: Float,
        params: [String: ParamValue]
    ) async throws -> [Float]
}

extension TTSEngine {
    /// For engines that cannot blend: only the loaded ids.
    nonisolated func accepts(voice: String, loaded: [EngineVoice]) -> VoiceCheck {
        if loaded.contains(where: { $0.id == voice }) { return .accepted(voice) }
        return VoiceBlend.isExpression(voice)
            ? .invalid("Model '\(id)' cannot blend voices.")
            : .unknown(voice)
    }
}
