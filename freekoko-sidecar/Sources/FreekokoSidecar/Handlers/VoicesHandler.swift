// Handlers/VoicesHandler.swift
//
// GET /voices             — Kokoro's full static catalogue, with an `available`
//                           flag for voices whose embedding was loaded.
// GET /voices?model=<id>  — only the voices that model can synthesise.

import Foundation
import Hummingbird
import KokoroVoiceShared

enum VoicesHandler {

    static func handle(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        guard let modelID = request.uri.queryParameters["model"].map(String.init) else {
            return try await catalogue()
        }
        guard let model = await EngineWrapper.shared.model(modelID) else {
            return TTSHandler.modelNotFound(modelID)
        }

        let voices = model.voices.map { v in
            var entry: [String: Any] = [
                "id": v.id,
                "name": v.name,
                "language": v.language,
                "gender": v.gender ?? NSNull(),
                "quality": v.quality ?? NSNull(),
                "available": true,
                "model": modelID,
            ]
            entry["description"] = v.description
            entry["recommended"] = v.recommended
            return entry
        }
        return try JSONResponse.make(voices)
    }

    private static func catalogue() async throws -> Response {
        let loadedIDs = Set(await EngineWrapper.shared.defaultModel.voices.map(\.id))

        let voices: [[String: Any]] = Constants.availableVoices.map { v in
            [
                "id": v.id,
                "name": v.name,
                "language": v.language,
                "gender": v.gender.rawValue,
                "quality": v.quality.rawValue,
                "available": loadedIDs.contains(v.id),
                "model": EngineWrapper.defaultModelID,
            ]
        }
        return try JSONResponse.make(voices)
    }
}
