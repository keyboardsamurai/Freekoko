// Handlers/HealthHandler.swift
//
// GET /health — returns process + model status. Electron polls this at
// 2-second intervals to decide when the sidecar is ready to serve TTS.

import Foundation
import Hummingbird

enum HealthHandler {

    static func handle(
        request: Request,
        context: some RequestContext
    ) async throws -> Response {
        let registry = EngineWrapper.shared
        let defaultModel = await registry.defaultModel
        let ready = defaultModel.loaded
        let models = await registry.models
        let uptime = await registry.uptimeSeconds()

        let status: String = ready ? "ok" : "loading"
        let httpStatus: HTTPResponse.Status = ready ? .ok : .serviceUnavailable

        let body: [String: Any] = [
            "status": status,
            "model_loaded": ready,
            "voice_count": defaultModel.voices.count,
            "uptime_seconds": Double(round(uptime * 100) / 100),
            "models": models.map {
                [
                    "id": $0.engine.id,
                    "loaded": $0.loaded,
                    "voice_count": $0.voices.count,
                ] as [String: Any]
            },
        ]

        return try JSONResponse.make(body, status: httpStatus)
    }
}
