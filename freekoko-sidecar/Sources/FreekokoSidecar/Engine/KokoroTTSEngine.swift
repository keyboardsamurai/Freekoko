// Engine/KokoroTTSEngine.swift
//
// Adapts the upstream KokoroEngine actor (MLX, GPU) to `TTSEngine`.

import Foundation
import KokoroVoiceShared
import MLX

enum KokoroTTSEngineError: Error, LocalizedError {
    case modelWeightsMissing(URL)
    case resourcesDirMissing(URL)

    var errorDescription: String? {
        switch self {
        case .modelWeightsMissing(let url):
            return "kokoro-v1_0.safetensors not found at \(url.path)"
        case .resourcesDirMissing(let url):
            return "Resources directory not found at \(url.path)"
        }
    }
}

actor KokoroTTSEngine: TTSEngine {

    nonisolated let id = "kokoro"
    nonisolated let name = "Kokoro"
    nonisolated let sampleRate = Int(Constants.sampleRate)
    nonisolated let defaultVoice = Constants.defaultVoice
    /// Keeps chunks under Kokoro's 510-token limit.
    nonisolated let maxChunkChars = 400
    nonisolated let params: [ModelParam] = []

    func load(assetsURL: URL) async throws {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: assetsURL.path, isDirectory: &isDir),
              isDir.boolValue
        else {
            throw KokoroTTSEngineError.resourcesDirMissing(assetsURL)
        }

        let modelFile = assetsURL.appendingPathComponent("kokoro-v1_0.safetensors")
        guard fm.fileExists(atPath: modelFile.path) else {
            throw KokoroTTSEngineError.modelWeightsMissing(modelFile)
        }

        try await KokoroEngine.shared.loadModel(from: assetsURL)
    }

    func isLoaded() async -> Bool {
        await KokoroEngine.shared.isModelLoaded
    }

    func voices() async -> [EngineVoice] {
        Self.voices(loadedIDs: Set(await KokoroEngine.shared.availableVoiceIds()))
    }

    /// Catalogue voices first, then user-added embeddings the catalogue lacks.
    static func voices(loadedIDs: Set<String>) -> [EngineVoice] {
        let known = Constants.availableVoices.filter { loadedIDs.contains($0.id) }.map {
            EngineVoice(
                id: $0.id,
                name: $0.name,
                language: $0.language,
                gender: $0.gender.rawValue,
                quality: $0.quality.rawValue
            )
        }
        let custom = loadedIDs.subtracting(known.map(\.id)).sorted().map {
            EngineVoice(id: $0, name: $0, language: KokoroLanguage.from(voiceId: $0).rawValue)
        }
        return known + custom
    }

    func synthesize(
        text: String,
        voice: String,
        speed: Float,
        params: [String: ParamValue]
    ) async throws -> [Float] {
        try Task.checkCancellation()
        // MLX parks every freed Metal buffer in a cache capped at ~95% of RAM.
        // Chunk lengths vary, so buffers rarely get reused and the cache grows by
        // gigabytes per generation and then sits there while idle. Drop it after
        // each chunk; idle footprint is then just the model weights.
        // ponytail: per-chunk clear costs a few ms of re-allocation; if that ever
        // matters, set `Memory.cacheLimit` once at startup instead.
        defer { Memory.clearCache() }
        return try await KokoroEngine.shared.generateAudio(
            text: text,
            voiceId: voice,
            speed: speed
        )
    }
}
