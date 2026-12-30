import Foundation

struct Chapter {
    let title: String
    /// In frames.
    let start: Int64
}

/// The inputs laid end to end. Built from the file headers, so every input is
/// checked before anything is written.
struct Timeline {
    let sampleRate: Double
    let frames: Int64
    let chapters: [Chapter]
    private let parts: [(path: String, frames: Int64)]
    private let gap: Int

    init(inputs: [Manifest.Input], gapMs: Int) throws {
        var parts: [(path: String, frames: Int64)] = []
        var chapters: [Chapter] = []
        var rate = 0.0
        var gap = 0
        var position: Int64 = 0
        for input in inputs {
            let file = try PCMFile(reading: input.path)
            if parts.isEmpty {
                rate = file.sampleRate
                gap = Int(rate) * gapMs / 1000
            } else {
                position += Int64(gap)
            }
            guard file.sampleRate == rate else {
                throw ExportError(
                    .mixedSampleRates, "\(input.path) has \(Int(file.sampleRate)) Hz, expected \(Int(rate)) Hz")
            }
            if let title = input.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
                chapters.append(Chapter(title: title, start: position))
            }
            let frames = try file.frameCount()
            parts.append((input.path, frames))
            position += frames
        }
        self.parts = parts
        self.chapters = chapters
        self.gap = gap
        sampleRate = rate
        frames = position
    }

    func milliseconds(_ frames: Int64) -> Int {
        Int((Double(frames) * 1000 / sampleRate).rounded())
    }

    func read(into writer: PCMWriter, inputDone: (Int) -> Void) throws {
        let silence = [Int16](repeating: 0, count: gap)
        var buffer = [Int16](repeating: 0, count: 32768)
        for (index, part) in parts.enumerated() {
            if index > 0, gap > 0 { try silence.withUnsafeBytes { try writer.write($0) } }
            let file = try PCMFile(reading: part.path)
            var remaining = part.frames
            while remaining > 0 {
                try AudioExport.checkInterrupted()
                let count = try buffer.withUnsafeMutableBytes { try file.read(into: $0) }
                // Chapter starts are already fixed, so a short file is an error.
                guard count > 0, count <= remaining else {
                    throw ExportError(.inputUnreadable, "\(part.path) is truncated")
                }
                try autoreleasepool {
                    try buffer.withUnsafeBytes { try writer.write(UnsafeRawBufferPointer(rebasing: $0[..<(count * 2)])) }
                }
                remaining -= Int64(count)
            }
            inputDone(index + 1)
        }
    }
}
