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
    /// Keeps ordinary chunks under Kokoro's 510-token limit; `synthesize` halves the rest.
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
        let blendable = Set(await KokoroEngine.shared.blendableVoiceIds())
        return Self.voices(loadedIDs: Set(await KokoroEngine.shared.availableVoiceIds())).map {
            var voice = $0
            voice.blendable = blendable.contains($0.id)
            return voice
        }
    }

    nonisolated func accepts(voice: String, loaded: [EngineVoice]) -> VoiceCheck {
        VoiceBlend.check(voice, loaded: loaded)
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
        let text = Self.speakable(text)
        // Nothing but marks: Kokoro would return no samples at all.
        if text.allSatisfy(\.isWhitespace) { throw NothingToPronounceError() }
        return try await renderInHalves(text, sampleRate: sampleRate) { piece in
            do {
                return try await generate(text: piece, voice: voice, speed: speed)
            } catch KokoroEngineError.synthesisError(let message) where message.contains("KokoroTTSError") {
                // KokoroEngine keeps only the error's type name, and that type
                // has a single case, `tooManyTokens`.
                throw TextTooLongError()
            }
        }
    }

    /// Takes out what the upstream text frontend cannot handle.
    static func speakable(_ text: String) -> String {
        // It takes a word apart at everything but letters, combining marks
        // included, and then needs cubic time in the parts. No mark is left after
        // composing in a language Kokoro speaks, nor is any word this long.
        let text = text.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: #"\p{M}+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(\S{100})(?=\S)"#, with: "$1 ", options: .regularExpression)
        // It finds "[word](/phonemes/)" by UTF-16 offset but cuts by character,
        // which crashes the process once the two differ. The space hides the link.
        return text.utf16.count == text.count ? text : text
            .replacingOccurrences(of: "](", with: "] (", options: .literal)
    }

    private func generate(text: String, voice: String, speed: Float) async throws -> [Float] {
        // MLX parks every freed Metal buffer in a cache capped at ~95% of RAM.
        // Chunk lengths vary, so buffers rarely get reused and the cache grows by
        // gigabytes per generation and then sits there while idle. Drop it after
        // each chunk; idle footprint is then just the model weights.
        // ponytail: per-chunk clear costs a few ms of re-allocation; if that ever
        // matters, set `Memory.cacheLimit` once at startup instead.
        defer { Memory.clearCache() }
        // An exact id wins over parsing. Anything else goes through `mix`, which
        // throws for an unknown voice where a bare id would become the default voice.
        if await KokoroEngine.shared.isVoiceAvailable(voice) {
            return try await KokoroEngine.shared.generateAudio(text: text, voiceId: voice, speed: speed)
        }
        let terms = try VoiceBlend(voice).terms
        return try await KokoroEngine.shared.generateAudio(
            text: text,
            voiceId: terms[0].id,
            speed: speed,
            mix: terms.map { (voiceId: $0.id, weight: $0.weight) }
        )
    }
}
