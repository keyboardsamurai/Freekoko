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
        guard SpeechPlan.hasSomethingToSay(text) else { throw NothingToPronounceError() }
        let samples = try await renderInHalves(Self.speakable(text), sampleRate: sampleRate) { piece in
            do {
                // Again, because a cut through a link lets its target be read.
                return try await generate(text: Self.speakable(piece), voice: voice, speed: speed)
            } catch KokoroEngineError.synthesisError(let message) where message.contains("KokoroTTSError") {
                // KokoroEngine keeps only the error's type name, and both cases of
                // that type, `tooManyTokens` and `tooManyFrames`, call for halving.
                throw TextTooLongError()
            }
        }
        // Signs without a reading, such as "@".
        if samples.isEmpty { throw NothingToPronounceError() }
        return samples
    }

    /// Takes out what the upstream text frontend cannot handle. The frontend has
    /// its own limits for the same cases (see "Upstream patches" in CLAUDE.md).
    static func speakable(_ text: String) -> String {
        // No mark is left after composing in a language Kokoro speaks. A line
        // break would join the words around it into one.
        var text = text.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: #"\p{M}+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\R"#, with: " ", options: .regularExpression)
        // `visibleIndices` needs UTF-16 offsets that are character offsets. Where
        // they differ, a space hides the links.
        if text.utf16.count != text.count {
            text = text.replacingOccurrences(of: "](", with: "] (", options: .literal)
        }
        let characters = Array(text)
        let visible = visibleIndices(characters, in: text)
        var breaks = overlongNumberBreaks(characters, visible)

        // The frontend takes a word apart at everything but letters and needs cubic
        // time in the parts. An unlisted word has 62 letters at most; capitals start
        // a new part, so they and what follows count anew.
        var run = 0
        var letters = 0
        for index in visible {
            let character = characters[index]
            if character.isWhitespace {
                run = 0
                letters = 0
                continue
            }
            let continuesPart = character.isLetter && !character.isUppercase
            if run == 100 || (letters == 62 && continuesPart) { breaks.insert(index) }
            if breaks.contains(index) {
                run = 0
                letters = 0
            }
            run += 1
            letters = continuesPart ? letters + 1 : (character.isLetter ? 1 : 0)
        }
        return breaks.isEmpty ? text : String(characters.indices.flatMap {
            breaks.contains($0) ? [" ", characters[$0]] : [characters[$0]]
        })
    }

    /// The characters the frontend reads: of "[word](/phonemes/)" only the word,
    /// which it joins with its neighbours. Same pattern as `EnglishG2P.preprocess`.
    private static func visibleIndices(_ characters: [Character], in text: String) -> [Int] {
        let link = try! NSRegularExpression(pattern: #"\[([^\]]+)\]\(([^\)]*)\)"#)
        var visible: [Int] = []
        var end = 0
        for match in link.matches(in: text, range: NSRange(location: 0, length: text.utf16.count)) {
            visible += end..<match.range.location
            visible += Range(match.range(at: 1))!
            end = match.range.upperBound
        }
        return visible + (end..<characters.count)
    }

    /// Breaks that make a decimal, or a number with several points, be read digit by
    /// digit where a part is 2^63 or more: the frontend's integers end there.
    private static func overlongNumberBreaks(_ characters: [Character], _ visible: [Int]) -> Set<Int> {
        var breaks: Set<Int> = []
        let numbers = visible.split { !(characters[$0].isNumber || ",.".contains(characters[$0])) }
        for number in numbers {
            guard let last = number.lastIndex(where: { characters[$0].isNumber }) else { continue }
            let parts = number[...last].split(omittingEmptySubsequences: false, whereSeparator: { characters[$0] == "." })
            guard parts.count > 1 else { continue }
            // Digits after the only point are read one by one already.
            for part in parts.prefix(parts.count > 2 ? parts.count : 1) {
                let digits = part.filter { characters[$0] != "," }
                let value = Double(String(digits.map { characters[$0] })) ?? .infinity
                guard digits.count > 18, value >= 0x1p63 else { continue }
                breaks.formUnion(digits.dropFirst())
                // "8 .5", because the frontend skips a short decimal such as "8.5".
                if part.endIndex <= last { breaks.insert(number[part.endIndex]) }
            }
        }
        return breaks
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
