import AudioToolbox
import Foundation
import Synchronization

/// Set by SIGTERM, SIGINT and SIGHUP, and by SIGPIPE when the parent process is gone.
private let interrupted = Atomic<Bool>(false)

public enum AudioExport {
    public enum StreamFormat: Sendable { case aacADTS, flac }

    /// `freekoko-sidecar encode`: manifest JSON on stdin, ndjson on stdout.
    /// Returns the exit code; the caller flushes and exits.
    public static func runEncodeCommand() -> Int32 {
        run(manifest: FileHandle.standardInput.readDataToEndOfFile()) { line in
            // Not FileHandle.write, which raises when the pipe is closed.
            fputs(line + "\n", stdout)
            fflush(stdout)
        }
    }

    /// Mono Float32 PCM → encoded file bytes, for HTTP `response_format`.
    public static func encode(samples: [Float], sampleRate: Int, format: StreamFormat) throws -> Data {
        let directory = try privateTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("audio")
        let file = try PCMFile(
            creating: url, as: format == .flac ? .flac : .adts,
            sampleRate: Double(sampleRate), client: .float32, frames: Int64(samples.count))
        try samples.withUnsafeBytes { try file.write($0) }
        try file.close()
        try PCMFile.checkReadable(url)
        return try Data(contentsOf: url)
    }

    /// For the owner only, wherever TMPDIR points: the file is what was spoken.
    static func privateTemporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("freekoko-\(UUID().uuidString)")
        try FileManager.default.createDirectory(
            at: url, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        return url
    }

    // MARK: - Command core

    /// The command without stdin and stdout. Installs its signal handlers for
    /// the duration of the call.
    static func run(manifest: Data, emit: (String) -> Void) -> Int32 {
        // Also initialises the global, which a signal handler must not do.
        interrupted.store(false, ordering: .relaxed)
        let onSignal: @convention(c) (Int32) -> Void = { _ in
            interrupted.store(true, ordering: .relaxed)
        }
        let previous = [SIGTERM, SIGINT, SIGHUP, SIGPIPE].map { ($0, signal($0, onSignal)) }
        defer { for (number, handler) in previous { signal(number, handler) } }

        func emitJSON(_ value: some Encodable) {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            emit(String(decoding: try! encoder.encode(value), as: UTF8.self))
        }
        do {
            let job = try Manifest(json: manifest)
            emitJSON(try export(job) { emitJSON($0) })
            return 0
        } catch {
            let failure = error as? ExportError
                ?? ExportError(.encodeFailed, error.localizedDescription)
            emitJSON(failure)
            return failure.error == .invalidManifest ? 2 : 1
        }
    }

    private static func export(_ job: Manifest, progress: (Progress) -> Void) throws -> Summary {
        let timeline = try Timeline(inputs: job.inputs, gapMs: job.gapMs ?? 0)
        let output = URL(fileURLWithPath: job.output)
        // Not the output's name plus a suffix, which can exceed 255 bytes.
        let partial = output.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).partial")
        var renamed = false
        defer { if !renamed { unlink(partial.path) } }

        var chapters: [Chapter] = []
        let writer: PCMWriter
        switch job.format {
        case .m4a, .m4b:
            if job.format == .m4b { chapters = timeline.chapters }
            // Readers ignore a gap at the start of the chapter track and would
            // shift every chapter, so untitled opening audio gets one too.
            if let first = chapters.first, first.start > 0 {
                chapters.insert(Chapter(title: job.title ?? "", start: 0), at: 0)
            }
            writer = try MP4Writer(job: job, url: partial, timeline: timeline, chapters: chapters)
        case .wav, .flac:
            // RIFF sizes are 32-bit: about 24.8 hours at 24 kHz.
            if job.format == .wav, timeline.frames * 2 > Int64(UInt32.max) - 4096 {
                throw ExportError(.encodeFailed, "Too long for a WAV file")
            }
            writer = try PCMFile(
                creating: partial, as: job.format == .flac ? .flac : .wav,
                sampleRate: timeline.sampleRate, client: .int16, frames: timeline.frames)
        }
        try timeline.read(into: writer) { progress(Progress(done: $0, total: job.inputs.count)) }
        try writer.close()
        try checkInterrupted()
        try PCMFile.checkReadable(partial)

        let bytes = try FileManager.default.attributesOfItem(atPath: partial.path)[.size] as? Int
        guard rename(partial.path, output.path) == 0 else {
            throw ExportError(.encodeFailed, "Cannot write \(job.output): \(String(cString: strerror(errno)))")
        }
        renamed = true
        return Summary(
            output: job.output, durationMs: timeline.milliseconds(timeline.frames), bytes: bytes ?? 0,
            chapters: chapters.map { .init(title: $0.title, startMs: timeline.milliseconds($0.start)) })
    }

    static func checkInterrupted() throws {
        if interrupted.load(ordering: .relaxed) { throw ExportError(.encodeFailed, "Interrupted") }
    }
}

// MARK: - Protocol types

struct ExportError: Error, Encodable {
    enum Code: String, Encodable {
        case invalidManifest = "invalid_manifest"
        case inputNotFound = "input_not_found"
        case inputUnreadable = "input_unreadable"
        case coverUnreadable = "cover_unreadable"
        case mixedSampleRates = "mixed_sample_rates"
        case encodeFailed = "encode_failed"
    }
    let error: Code
    let message: String

    init(_ error: Code, _ message: String) {
        self.error = error
        self.message = message
    }
}

private struct Progress: Encodable {
    var event = "progress"
    let done: Int
    let total: Int
}

private struct Summary: Encodable {
    struct Entry: Encodable {
        let title: String
        let startMs: Int
    }
    var ok = true
    let output: String
    let durationMs: Int
    let bytes: Int
    let chapters: [Entry]
}

struct Manifest: Decodable {
    enum Format: String, Decodable { case m4b, m4a, flac, wav }
    struct Input: Decodable {
        let path: String
        let title: String?
    }
    let output: String
    let format: Format
    let bitrate: Int?
    let gapMs: Int?
    let title: String?
    let author: String?
    let cover: String?
    /// BCP 47, of the audio and the chapter titles.
    let language: String?
    let inputs: [Input]

    init(json: Data) throws {
        do {
            self = try JSONDecoder().decode(Manifest.self, from: json)
        } catch {
            throw ExportError(.invalidManifest, "Manifest is not valid: \(error)")
        }
        func require(_ condition: Bool, _ message: String) throws {
            if !condition { throw ExportError(.invalidManifest, message) }
        }
        try require(!inputs.isEmpty, "inputs is empty")
        try require((0...5000).contains(gapMs ?? 0), "gapMs must be 0–5000")
        try require((bitrate ?? 1) > 0, "bitrate must be positive")
        let paths = [output] + inputs.map(\.path) + [cover].compactMap { $0 }
        try require(paths.allSatisfy { $0.hasPrefix("/") }, "Paths must be absolute")
        // rename and unlink would stop at it and act on another file.
        try require(!paths.contains { $0.utf8.contains(0) }, "A path contains a NUL character")
        if let language {
            // AVAssetWriterInput raises an Objective-C exception on a malformed tag.
            try require(
                language.wholeMatch(of: /[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*/) != nil
                    && Locale.Language(identifier: language).languageCode?.identifier(.alpha3) != nil,
                "language is not a BCP 47 tag")
        }
        let target = URL(fileURLWithPath: output)
        let targetID = Self.fileID(target)
        try require(
            !inputs.contains {
                let input = URL(fileURLWithPath: $0.path)
                return input.standardizedFileURL == target.standardizedFileURL
                    || targetID.map { $0.isEqual(Self.fileID(input)) } ?? false
            },
            "output is also an input")
    }

    /// Equal for two spellings of one file, such as `Song.wav` and `song.wav`.
    private static func fileID(_ url: URL) -> (any NSObjectProtocol)? {
        try? url.resolvingSymlinksInPath().resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier
    }
}
