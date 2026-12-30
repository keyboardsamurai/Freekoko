import Foundation
import Synchronization

public enum DocExtract {
    /// `freekoko-sidecar extract <file>`: one line of JSON on stdout. `arguments`
    /// are those after the subcommand name. Returns the exit code, never exits.
    public static func runExtractCommand(arguments: [String]) -> Int32 {
        let (json, code) = run(arguments: arguments)
        do {
            try FileHandle.standardOutput.write(contentsOf: json + Data("\n".utf8))
        } catch {
            return 1
        }
        return code
    }

    static func run(arguments: [String], limits: Limits = Limits()) -> (json: Data, code: Int32) {
        @Sendable func encode(_ value: some Encodable & Sendable) throws -> Data {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            return try encoder.encode(value)
        }
        func failure(_ error: String, _ message: String, _ code: Int32) -> (Data, Int32) {
            // Encoding a [String: String] cannot fail.
            ((try? encode(["error": error, "message": message])) ?? Data(), code)
        }
        guard arguments.count == 1, !arguments[0].isEmpty else {
            return failure("usage", "usage: extract <file.pdf|file.epub>", 2)
        }
        do {
            let url = URL(fileURLWithPath: arguments[0])
            return (try bounded(limits) { try encode(read(url, limits: limits)) }, 0)
        } catch let error as ExtractError {
            return failure(error.code.rawValue, error.message, 1)
        } catch {
            return failure(ExtractError.Code.parseFailed.rawValue, error.localizedDescription, 1)
        }
    }

    static func extract(_ url: URL, limits: Limits = Limits()) throws -> ExtractedDocument {
        try bounded(limits) { try read(url, limits: limits) }
    }

    private static func read(_ url: URL, limits: Limits) throws -> ExtractedDocument {
        let format = url.pathExtension.lowercased()
        guard format == "pdf" || format == "epub" else {
            throw ExtractError(.unsupportedFormat, "only .pdf and .epub files are supported")
        }
        // Follows symlinks; anything but a regular file (a FIFO, say) could block.
        let attributes = try? FileManager.default.attributesOfItem(
            atPath: url.resolvingSymlinksInPath().path)
        guard attributes?[.type] as? FileAttributeType == .typeRegular else {
            throw ExtractError(.fileNotFound, "no such file: \(url.lastPathComponent)")
        }
        var document = try format == "pdf"
            ? PDFExtractor.extract(url, limits: limits) : EPUBExtractor.extract(url, limits: limits)
        document.chapters = document.chapters.compactMap { chapter in
            let text = dropSuperscriptMarkers(chapter.text)
            return text.isEmpty ? nil : .init(title: chapter.title, text: text)
        }
        guard !document.chapters.isEmpty else {
            throw ExtractError(.noText, "the document contains no text")
        }
        return document
    }

    /// Runs `work` on a thread of its own: nothing inside PDFKit, tidy or libxml2
    /// can be cancelled, and all three recurse as deep as the file nests. Past a
    /// limit the thread is abandoned; the process is about to exit.
    private static func bounded<T: Sendable>(
        _ limits: Limits, _ work: @escaping @Sendable () throws -> T
    ) throws -> T {
        let box = Box<T>()
        let done = DispatchSemaphore(value: 0)
        let thread = Thread {
            let value = autoreleasepool { Result { try work() } }
            box.value.withLock { $0 = value }
            done.signal()
        }
        // Address space, not memory: only touched pages count.
        thread.stackSize = 1 << 30
        thread.start()
        let deadline = ContinuousClock.now + .seconds(limits.seconds)
        let baseline = peakMemory()
        while done.wait(timeout: .now() + 0.02) == .timedOut {
            guard ContinuousClock.now < deadline else {
                throw ExtractError(.tooLarge, "the document takes too long to read")
            }
            guard peakMemory() - baseline < limits.memory else {
                throw ExtractError(.tooLarge, "the document needs too much memory")
            }
        }
        guard let value = box.value.withLock({ $0 }) else {
            throw ExtractError(.parseFailed, "the document could not be read")
        }
        return try value.get()
    }

    /// The footprint, not the resident size: that one leaves out what macOS has
    /// compressed or swapped, which on a full Mac is most of it.
    static func peakMemory() -> Int {
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
                proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0)
            }
        }
        return status == 0 ? Int(clamping: usage.ri_lifetime_max_phys_footprint) : 0
    }
}

private final class Box<T: Sendable>: Sendable {
    let value = Mutex<Result<T, any Error>?>(nil)
}

struct ExtractedDocument: Encodable, Sendable {
    struct Chapter: Encodable, Equatable {
        var title: String
        var text: String
    }
    var format: String
    var title: String?
    var author: String?
    var language: String?
    var chapters: [Chapter]
    /// Sections of the reading order that the file does not contain.
    var missingSections: [String] = []

    private enum CodingKeys: CodingKey { case format, title, author, language, chapters, missingSections }

    // Written out because the synthesised version omits nil keys instead of writing null.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(format, forKey: .format)
        try container.encode(title, forKey: .title)
        try container.encode(author, forKey: .author)
        try container.encode(language, forKey: .language)
        try container.encode(chapters, forKey: .chapters)
        if !missingSections.isEmpty { try container.encode(missingSections, forKey: .missingSections) }
    }
}

struct ExtractError: Error {
    enum Code: String {
        case unsupportedFormat = "unsupported_format"
        case fileNotFound = "file_not_found"
        case encrypted
        case noText = "no_text"
        case parseFailed = "parse_failed"
        case tooLarge = "too_large"
    }
    var code: Code
    var message: String
    init(_ code: Code, _ message: String) {
        self.code = code
        self.message = message
    }
}

/// Bounds against hostile files. Exceeding one fails with `too_large`: a
/// silently shortened book would be worse.
struct Limits {
    var pages = 10_000
    var spineItems = 10_000
    var zipEntries = 50_000
    var entryBytes = 10_000_000
    var totalBytes = 200_000_000
    /// UTF-16 units, as the app counts them.
    var textLength = 5_000_000
    /// For the whole extraction; the app kills the process after 60.
    var seconds = 30.0
    /// Tidy can take gigabytes for a small file. For a one-shot process: what
    /// others allocate meanwhile counts too.
    var memory = 3_000_000_000

    func checkText(_ length: Int) throws {
        guard length <= textLength else {
            throw ExtractError(.tooLarge, "the document has more than \(textLength) characters of text")
        }
    }
}
