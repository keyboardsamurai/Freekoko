import Foundation

/// Reads the little-endian float32 arrays of an uncompressed `.npz` file.
struct NumpyArchive {
    private let data: Data
    private var offsets: [String: Range<Int>] = [:]

    init(contentsOf url: URL) throws {
        data = try Data(contentsOf: url, options: .mappedIfSafe)
        // Sizes come from the central directory: numpy's local headers move them to a zip64 field.
        // numpy writes no archive comment, so the end record is the last 22 bytes.
        let end = data.count - 22
        guard try integer(at: end, bytes: 4) == 0x0605_4b50 else { throw DataError("npz: no end record") }
        var entry = try integer(at: end + 16, bytes: 4)
        for _ in 0..<(try integer(at: end + 10, bytes: 2)) {
            guard try integer(at: entry, bytes: 4) == 0x0201_4b50 else { throw DataError("npz: bad directory") }
            let nameLength = try integer(at: entry + 28, bytes: 2)
            let name = String(decoding: try slice(entry + 46, nameLength), as: UTF8.self)
            guard try integer(at: entry + 10, bytes: 2) == 0 else { throw DataError("npz: \(name) is compressed") }
            let local = try integer(at: entry + 42, bytes: 4)
            let start = try local + 30 + integer(at: local + 26, bytes: 2) + integer(at: local + 28, bytes: 2)
            offsets[name] = start..<(start + (try integer(at: entry + 24, bytes: 4)))
            entry += try 46 + nameLength + integer(at: entry + 30, bytes: 2) + integer(at: entry + 32, bytes: 2)
        }
    }

    /// The array in C order. Throws unless it has exactly this shape.
    func array(_ name: String, shape: [Int]) throws -> [Float] {
        guard let file = offsets[name + ".npy"] else { throw DataError("npz: no array \(name)") }
        guard try slice(file.lowerBound, 8).elementsEqual([0x93] + Array("NUMPY".utf8) + [1, 0]) else {
            throw DataError("npz: \(name) is not npy version 1.0")
        }
        let headerLength = try integer(at: file.lowerBound + 8, bytes: 2)
        let header = String(decoding: try slice(file.lowerBound + 10, headerLength), as: UTF8.self)
        let dimensions = shape.count == 1 ? "\(shape[0])," : shape.map(String.init).joined(separator: ", ")
        let start = file.lowerBound + 10 + headerLength
        let count = shape.reduce(1, *)
        guard header.contains("'descr': '<f4'"), header.contains("'fortran_order': False"),
            header.contains("'shape': (\(dimensions))"), start + count * 4 == file.upperBound
        else { throw DataError("npz: \(name) is not a float32 array of shape \(shape)") }
        let bytes = try slice(start, count * 4)
        return [Float](unsafeUninitializedCapacity: count) { buffer, initialized in
            bytes.copyBytes(to: UnsafeMutableRawBufferPointer(buffer))
            initialized = count
        }
    }

    private func slice(_ start: Int, _ count: Int) throws -> Data {
        guard start >= 0, count >= 0, start + count <= data.count else { throw DataError("npz: truncated") }
        return data[start..<(start + count)]
    }

    private func integer(at offset: Int, bytes: Int) throws -> Int {
        try slice(offset, bytes).reversed().reduce(0) { $0 << 8 | Int($1) }
    }
}
