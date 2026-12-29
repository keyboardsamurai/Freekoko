// Engine/Kartoffel/ORTSession.swift
//
// Minimal wrapper over the ONNX Runtime C API (CPU provider only).

import Foundation
import onnxruntime

struct ORTError: LocalizedError, CustomStringConvertible {
    let description: String
    var errorDescription: String? { description }
}

struct ORTTensor: Sendable {
    enum Values: Sendable {
        case int64([Int64])
        case float32([Float])
    }

    let values: Values
    let shape: [Int]

    static func int64(_ values: [Int64], shape: [Int]) -> ORTTensor {
        ORTTensor(values: .int64(values), shape: shape)
    }

    static func float32(_ values: [Float], shape: [Int]) -> ORTTensor {
        ORTTensor(values: .float32(values), shape: shape)
    }

    var int64s: [Int64]? {
        if case .int64(let values) = values { values } else { nil }
    }

    var floats: [Float]? {
        if case .float32(let values) = values { values } else { nil }
    }
}

/// One loaded ONNX graph. Not `Sendable`: the owning actor isolates it.
final class ORTSession {
    let inputNames: [String]
    let outputNames: [String]
    private let session: OpaquePointer

    init(modelURL: URL, intraOpThreads: Int) throws {
        let ort = try ORTRuntime.shared.get()

        var options: OpaquePointer?
        try ort.check(ort.api.CreateSessionOptions(&options))
        defer { ort.api.ReleaseSessionOptions(options) }
        try ort.check(ort.api.SetIntraOpNumThreads(options, Int32(intraOpThreads)))

        // The arena never gives memory back, see NOTES.md §8.
        try ort.check(ort.api.DisableCpuMemArena(options))

        // Without an explicitly appended provider ORT uses the CPU provider.
        var created: OpaquePointer?
        try ort.check(ort.api.CreateSession(ort.env, modelURL.path, options, &created))
        let session = try ort.unwrap(created)

        // `deinit` does not run when `init` throws, so release by hand.
        do {
            inputNames = try ort.names(
                session, count: ort.api.SessionGetInputCount, name: ort.api.SessionGetInputName)
            outputNames = try ort.names(
                session, count: ort.api.SessionGetOutputCount, name: ort.api.SessionGetOutputName)
        } catch {
            ort.api.ReleaseSession(session)
            throw error
        }
        self.session = session
    }

    deinit {
        if case .success(let ort) = ORTRuntime.shared {
            ort.api.ReleaseSession(session)
        }
    }

    /// Runs the graph synchronously and returns every graph output by name.
    func run(_ inputs: [String: ORTTensor]) throws -> [String: ORTTensor] {
        let ort = try ORTRuntime.shared.get()
        let names = Array(inputs.keys)

        var inputValues: [OpaquePointer?] = []
        var outputValues = [OpaquePointer?](repeating: nil, count: outputNames.count)
        defer { (inputValues + outputValues).forEach { ort.api.ReleaseValue($0) } }

        for name in names {
            inputValues.append(try ort.makeValue(inputs[name]!, name: name))
        }

        let cInputs = names.map { UnsafePointer(strdup($0)) }
        let cOutputs = outputNames.map { UnsafePointer(strdup($0)) }
        defer { (cInputs + cOutputs).forEach { free(UnsafeMutablePointer(mutating: $0)) } }

        try ort.check(ort.api.Run(
            session, nil,
            cInputs, inputValues, inputValues.count,
            cOutputs, outputValues.count, &outputValues))

        var outputs: [String: ORTTensor] = [:]
        for (name, value) in zip(outputNames, outputValues) {
            outputs[name] = try ort.readValue(ort.unwrap(value), name: name)
        }
        return outputs
    }
}

/// The API table plus the process-wide environment, which lives until exit.
/// `@unchecked Sendable`: both are immutable, and ORT documents the
/// environment as usable from any thread.
private struct ORTRuntime: @unchecked Sendable {
    static let shared = Result { try ORTRuntime() }

    let api: OrtApi
    let env: OpaquePointer
    private let allocator: UnsafeMutablePointer<OrtAllocator>

    private init() throws {
        guard let api = OrtGetApiBase()?.pointee.GetApi(UInt32(ORT_API_VERSION))?.pointee else {
            throw ORTError(description: "ONNX Runtime does not provide API version \(ORT_API_VERSION)")
        }
        self.api = api

        var env: OpaquePointer?
        try Self.check(api, api.CreateEnv(ORT_LOGGING_LEVEL_WARNING, "freekoko", &env))
        self.env = try Self.unwrap(env)

        // Owned by ORT; must not be released.
        var allocator: UnsafeMutablePointer<OrtAllocator>?
        try Self.check(api, api.GetAllocatorWithDefaultOptions(&allocator))
        self.allocator = try Self.unwrap(allocator)
    }

    func check(_ status: OpaquePointer?) throws { try Self.check(api, status) }
    func unwrap<T>(_ pointer: T?) throws -> T { try Self.unwrap(pointer) }

    private static func check(_ api: OrtApi, _ status: OpaquePointer?) throws {
        guard let status else { return }
        defer { api.ReleaseStatus(status) }
        throw ORTError(description: api.GetErrorMessage(status).map { String(cString: $0) } ?? "unknown error")
    }

    private static func unwrap<T>(_ pointer: T?) throws -> T {
        guard let pointer else { throw ORTError(description: "ONNX Runtime returned a null object") }
        return pointer
    }

    func names(
        _ session: OpaquePointer,
        count: (OpaquePointer?, UnsafeMutablePointer<Int>?) -> OpaquePointer?,
        name: (
            OpaquePointer?, Int, UnsafeMutablePointer<OrtAllocator>?,
            UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
        ) -> OpaquePointer?
    ) throws -> [String] {
        var total = 0
        try check(count(session, &total))
        return try (0..<total).map { index in
            var raw: UnsafeMutablePointer<CChar>?
            try check(name(session, index, allocator, &raw))
            let cString = try unwrap(raw)
            defer { _ = api.AllocatorFree(allocator, cString) }
            return String(cString: cString)
        }
    }

    /// Copies `tensor` into an ORT-owned value; the caller releases it.
    func makeValue(_ tensor: ORTTensor, name: String) throws -> OpaquePointer {
        switch tensor.values {
        case .int64(let values):
            try makeValue(values, tensor.shape, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, name)
        case .float32(let values):
            try makeValue(values, tensor.shape, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, name)
        }
    }

    private func makeValue<T>(
        _ values: [T], _ shape: [Int], _ type: ONNXTensorElementDataType, _ name: String
    ) throws -> OpaquePointer {
        guard shape.allSatisfy({ $0 >= 0 }), shape.reduce(1, *) == values.count else {
            throw ORTError(
                description: "Input \(name): \(values.count) values do not fill shape \(shape)")
        }
        var created: OpaquePointer?
        try check(api.CreateTensorAsOrtValue(
            allocator, shape.map(Int64.init), shape.count, type, &created))
        let value = try unwrap(created)
        do {
            var data: UnsafeMutableRawPointer?
            try check(api.GetTensorMutableData(value, &data))
            values.withUnsafeBytes { source in
                if let data, let base = source.baseAddress {
                    data.copyMemory(from: base, byteCount: source.count)
                }
            }
        } catch {
            api.ReleaseValue(value)
            throw error
        }
        return value
    }

    func readValue(_ value: OpaquePointer, name: String) throws -> ORTTensor {
        var info: OpaquePointer?
        try check(api.GetTensorTypeAndShape(value, &info))
        defer { api.ReleaseTensorTypeAndShapeInfo(info) }

        var type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED
        try check(api.GetTensorElementType(info, &type))
        var rank = 0
        try check(api.GetDimensionsCount(info, &rank))
        var dimensions = [Int64](repeating: 0, count: rank)
        try check(api.GetDimensions(info, &dimensions, rank))
        let shape = dimensions.map(Int.init)
        let count = shape.reduce(1, *)

        var data: UnsafeMutableRawPointer?
        try check(api.GetTensorMutableData(value, &data))

        func copy<T>(as _: T.Type) throws -> [T] {
            if count == 0 { return [] }
            let base = try unwrap(data).assumingMemoryBound(to: T.self)
            return Array(UnsafeBufferPointer(start: base, count: count))
        }
        switch type {
        case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64:
            return .int64(try copy(as: Int64.self), shape: shape)
        case ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT:
            return .float32(try copy(as: Float.self), shape: shape)
        default:
            throw ORTError(description: "Output \(name): unsupported element type \(type.rawValue)")
        }
    }
}
