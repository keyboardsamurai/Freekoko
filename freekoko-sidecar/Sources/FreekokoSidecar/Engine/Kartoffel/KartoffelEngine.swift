// Engine/Kartoffel/KartoffelEngine.swift
//
// Kartoffel-TinyVoca-Nano: German text → Dizione (token ids) → acoustic.onnx →
// vocoder.onnx, all on the CPU. See NOTES.md §8.

import Dizione
import Foundation

actor KartoffelEngine: TTSEngine {

    nonisolated let id = "kartoffel-nano"
    nonisolated let name = "Kartoffel TinyVoca Nano"
    nonisolated let sampleRate = 24_000
    nonisolated let defaultVoice = "m10"
    /// About 12 s of speech: well under the model's 32 s limit, and short enough
    /// to bound the vocoder's phase drift.
    nonisolated let maxChunkChars = 200
    nonisolated let params = [
        ModelParam(
            id: "emotion", label: "Emotion", kind: "enum",
            options: emotions, defaultValue: .string("neutral")
        ),
        ModelParam(
            id: "strength", label: "Emotion strength", kind: "number",
            min: 0, max: 1, step: 0.05, defaultValue: .number(1)
        ),
    ]

    /// The index is the id the acoustic graph expects.
    private static let emotions = ["neutral", "angry", "happy", "sad"]
    /// The graphs do not check their limits of 512 tokens and 3000 frames.
    private static let maxTokens = 480
    private static let maxFrames: Int64 = 3000

    private struct Model {
        let frontend: Dizione
        let acoustic: ORTSession
        let vocoder: ORTSession
        let speakers: [String]
    }
    private var model: Model?

    // MARK: - Loading

    func load(assetsURL: URL) throws {
        let config = try Data(contentsOf: assetsURL.appendingPathComponent("config.json"))
        let threads = ProcessInfo.processInfo.environment["FREEKOKO_ORT_THREADS"]
            .flatMap(Int.init).flatMap { (1...64).contains($0) ? $0 : nil } ?? 2
        func session(_ file: String) throws -> ORTSession {
            try ORTSession(
                modelURL: assetsURL.appendingPathComponent(file), intraOpThreads: threads)
        }
        model = Model(
            frontend: try Dizione(
                assetsURL: assetsURL.appendingPathComponent("dizione", isDirectory: true)),
            acoustic: try session("acoustic.onnx"),
            vocoder: try session("vocoder.onnx"),
            speakers: try Self.speakers(config: config)
        )
    }

    func isLoaded() -> Bool { model != nil }

    func voices() -> [EngineVoice] { (model?.speakers ?? []).map(Self.voice) }

    /// A voice's position in this list is its id in the acoustic graph.
    static func speakers(config: Data) throws -> [String] {
        struct Config: Decodable { let speakers: [String] }
        return try JSONDecoder().decode(Config.self, from: config).speakers
    }

    static func voice(id: String) -> EngineVoice {
        let (label, gender): (String, String?) =
            switch id.first {
            case "f": ("Female", "Female")
            case "m": ("Male", "Male")
            default: ("Voice", nil)
            }
        let description: String? =
            switch id {
            case "m10": "Deep male"
            case "f01": "Clear female"
            case "m22": "Casual male"
            case "f29": "Warm storyteller"
            case "m07": "Male narrator"
            case "s01": "News anchor"
            default: nil
            }
        return EngineVoice(
            id: id, name: "\(label) \(id.dropFirst())", language: "de-DE", gender: gender,
            description: description, recommended: description == nil ? nil : true
        )
    }

    // MARK: - Synthesis

    /// The acoustic graph's inputs that stay the same for a whole chunk.
    struct Conditioning: Equatable {
        let speaker: Int64
        let emotion: Int64
        let strength: Float
        let speed: Float

        init(speaker: Int, speed: Float, params: [String: ParamValue]) throws {
            guard case .string(let name) = params["emotion"],
                let emotion = KartoffelEngine.emotions.firstIndex(of: name),
                case .number(let strength) = params["strength"]
            else {
                throw ORTError(description: "Invalid parameters: \(params)")
            }
            self.speaker = Int64(speaker)
            self.emotion = Int64(emotion)
            self.strength = Float(strength)
            self.speed = speed
        }
    }

    func synthesize(
        text: String,
        voice: String,
        speed: Float,
        params: [String: ParamValue]
    ) throws -> [Float] {
        try Task.checkCancellation()
        guard let model, let speaker = model.speakers.firstIndex(of: voice) else {
            throw ORTError(description: "Model not loaded or unknown voice '\(voice)'")
        }
        let conditioning = try Conditioning(speaker: speaker, speed: speed, params: params)
        return try Self.render(Self.tokens(text, model.frontend), conditioning, model)
    }

    /// Only ever throws `NothingToPronounceError`, which cannot break off a stream.
    private static func tokens(_ text: String, _ frontend: Dizione) throws -> Tokens {
        do {
            return Tokens(try frontend.phonemize(text))
        } catch .emptyText, .nothingToPronounce {
            throw NothingToPronounceError()
        } catch .unknownMonth {
            // A month spelled with one of these letters, such as "Auguſt".
            let plain = text
                .replacingOccurrences(of: "ſ", with: "s")
                .replacingOccurrences(of: "ı", with: "i")
                .replacingOccurrences(of: "İ", with: "I")
            guard let framed = try? frontend.phonemize(plain) else {
                throw NothingToPronounceError()
            }
            return Tokens(framed)
        }
    }

    private static func render(
        _ tokens: Tokens, _ conditioning: Conditioning, _ model: Model
    ) throws -> [Float] {
        try Task.checkCancellation()
        func renderHalves() throws -> [Float] {
            guard let (left, right) = tokens.halves() else {
                throw ORTError(description: "Text is too long for the model and cannot be split")
            }
            return try render(left, conditioning, model) + render(right, conditioning, model)
        }
        if tokens.ids.count > maxTokens { return try renderHalves() }

        var features = try model.acoustic.run([
            "tokens": .int64(tokens.ids, shape: [1, tokens.ids.count]),
            "stress": .int64(tokens.stress, shape: [1, tokens.ids.count]),
            "speaker": .int64([conditioning.speaker], shape: [1]),
            "emotion": .int64([conditioning.emotion], shape: [1]),
            "strength": .float32([conditioning.strength], shape: [1]),
            "speed": .float32([conditioning.speed], shape: [1]),
            "noise_scale": .float32([1], shape: [1]),
        ])
        guard let durations = features.removeValue(forKey: "durations")?.int64s else {
            throw ORTError(description: "acoustic.onnx returned no durations")
        }
        if durations.reduce(0, +) > maxFrames { return try renderHalves() }

        guard var wave = try model.vocoder.run(features)["wave"]?.floats else {
            throw ORTError(description: "vocoder.onnx returned no wave")
        }
        finish(&wave)
        return wave
    }

    /// A 10 ms half-cosine fade-out against the vocoder's edge click, then peak
    /// normalisation to 0.92, as in the reference implementation.
    static func finish(_ wave: inout [Float]) {
        let fade = min(wave.count, 240)
        if fade > 1 {
            for i in 0..<fade {
                wave[wave.count - fade + i] *= 0.5 * (1 + cos(.pi * Float(i) / Float(fade - 1)))
            }
        }
        let peak = wave.reduce(0) { max($0, abs($1)) }
        if peak > 1e-6 {
            let gain = 0.92 / peak
            for i in wave.indices { wave[i] *= gain }
        }
    }
}

/// Token ids framed by `<bos>` and `<eos>`, with their parallel stress marks.
struct Tokens: Equatable {
    let ids: [Int64]
    let stress: [Int64]

    init(_ framed: (ids: [Int64], stress: [Int64])) {
        (ids, stress) = framed
    }

    /// Two framed halves, cut after the punctuation mark or at the space nearest
    /// the middle, or between two phones if there is neither. `nil` if a half
    /// would have nothing to pronounce.
    func halves() -> (Tokens, Tokens)? {
        func isPhone(_ id: Int64) -> Bool { id >= Symbols.punctuationIDs.upperBound }
        guard let firstPhone = ids.firstIndex(where: isPhone) else { return nil }
        let cuts = ids.indices.filter { $0 > firstPhone && isPhone(ids[$0]) }
        func nearest(_ cuts: [Int]) -> Int? {
            cuts.min { abs($0 * 2 - ids.count) < abs($1 * 2 - ids.count) }
        }
        guard let cut = nearest(cuts.filter { !isPhone(ids[$0 - 1]) }) ?? nearest(cuts) else {
            return nil
        }

        let leftEnd = ids[cut - 1] == Int64(Symbols.space) ? cut - 1 : cut
        func framed(_ range: Range<Int>) -> Tokens {
            Tokens((
                [Int64(Symbols.bos)] + ids[range] + [Int64(Symbols.eos)],
                [0] + stress[range] + [0]
            ))
        }
        return (framed(1..<leftEnd), framed(cut..<ids.count - 1))
    }
}
