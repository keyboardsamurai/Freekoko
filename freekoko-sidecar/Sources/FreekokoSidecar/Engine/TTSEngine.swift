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
}

/// `synthesize` throws this for a chunk without any speech in it, such as "***".
struct NothingToPronounceError: LocalizedError {
    var errorDescription: String? { "The text contains nothing that can be pronounced." }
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
