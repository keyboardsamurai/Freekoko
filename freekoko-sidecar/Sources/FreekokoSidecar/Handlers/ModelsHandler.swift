// Handlers/ModelsHandler.swift
//
// GET /models — every registered model with its parameters and loaded state.

import Foundation
import Hummingbird

enum ModelsHandler {

    private struct ModelInfo: Encodable {
        let id: String
        let name: String
        let sampleRate: Int
        let defaultVoice: String
        let params: [ModelParam]
        let loaded: Bool
    }

    static func handle(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let models = await EngineWrapper.shared.models.map {
            ModelInfo(
                id: $0.engine.id,
                name: $0.engine.name,
                sampleRate: $0.engine.sampleRate,
                defaultVoice: $0.engine.defaultVoice,
                params: $0.engine.params,
                loaded: $0.loaded
            )
        }
        return try JSONResponse.make(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(models))
        )
    }
}
