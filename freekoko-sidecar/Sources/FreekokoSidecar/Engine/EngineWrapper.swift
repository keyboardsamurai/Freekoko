// Engine/EngineWrapper.swift
//
// Registry of TTS engines, keyed by model id, plus their loaded state.

import Foundation

/// An engine and what it reported after loading. The snapshot lets /health,
/// /models and /voices answer without waiting on an engine actor that is busy
/// with inference; the app's supervisor treats a slow /health as a dead sidecar.
struct RegisteredModel: Sendable {
    let engine: any TTSEngine
    var loaded = false
    var voices: [EngineVoice] = []
}

actor EngineWrapper {

    static let shared = EngineWrapper()
    static let defaultModelID = "kokoro"

    /// In registration order, which is the order /models lists them in.
    private(set) var models: [RegisteredModel] = [
        RegisteredModel(engine: KokoroTTSEngine())
    ]
    private let startTimestamp = Date()

    private init() {}

    // MARK: - Registration and loading

    /// Add an engine, replacing any engine with the same id.
    func register(_ engine: any TTSEngine) async {
        let model = RegisteredModel(
            engine: engine,
            loaded: await engine.isLoaded(),
            voices: await engine.voices()
        )
        if let index = models.firstIndex(where: { $0.engine.id == engine.id }) {
            models[index] = model
        } else {
            models.append(model)
        }
    }

    /// Load the default model. Failure is fatal to the caller.
    func initialize(resourcesURL: URL) async throws {
        try await load(defaultModel.engine, from: resourcesURL)
    }

    /// Load every other registered engine from `<modelsURL>/<engine id>/`.
    /// A missing directory or a load error is logged and leaves that model
    /// unloaded.
    func loadAdditionalModels(from modelsURL: URL) async {
        for engine in models.map(\.engine) where engine.id != Self.defaultModelID {
            let assetsURL = modelsURL.appendingPathComponent(engine.id, isDirectory: true)
            do {
                guard FileManager.default.fileExists(atPath: assetsURL.path) else {
                    throw CocoaError(.fileNoSuchFile)
                }
                try await load(engine, from: assetsURL)
            } catch {
                JSONLogger.error("model_load_failed", [
                    "model": engine.id,
                    "error": String(describing: error),
                    "resources_dir": assetsURL.path,
                ])
            }
        }
    }

    private func load(_ engine: any TTSEngine, from assetsURL: URL) async throws {
        let startedAt = Date()
        JSONLogger.info("model_loading", [
            "model": engine.id,
            "resources_dir": assetsURL.path,
        ])
        try await engine.load(assetsURL: assetsURL)
        await register(engine)
        JSONLogger.info("model_loaded", [
            "model": engine.id,
            "duration_ms": Int(Date().timeIntervalSince(startedAt) * 1000),
            "voice_count": model(engine.id)?.voices.count ?? 0,
        ])
    }

    // MARK: - Queries

    func model(_ id: String) -> RegisteredModel? {
        models.first { $0.engine.id == id }
    }

    /// Always present: registered at init, and `register` only ever replaces.
    var defaultModel: RegisteredModel { model(Self.defaultModelID)! }

    /// Whether the default model is loaded.
    func isReady() -> Bool { defaultModel.loaded }

    func uptimeSeconds() -> Double {
        Date().timeIntervalSince(startTimestamp)
    }
}
