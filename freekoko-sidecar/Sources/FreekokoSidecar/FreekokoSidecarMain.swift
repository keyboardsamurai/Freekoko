// main.swift
//
// Entry point for freekoko-sidecar.
//
// Usage:
//   freekoko-sidecar \
//     --resources-dir /abs/path/to/kokoro \
//     [--models-dir /abs/path/to/models] \
//     [--port 5002] \
//     [--host 127.0.0.1] \
//     [--log-json] \
//     [--exit-with-parent]
//   freekoko-sidecar encode            (manifest JSON on stdin)
//   freekoko-sidecar extract <file>
//
// The binary loads the Kokoro model at startup, then serves HTTP on
// host:port and loads any other model in the background. SIGTERM/SIGINT trigger graceful shutdown.

import ArgumentParser
import AudioExport
import Dispatch
import DocExtract
import Foundation

@main
struct FreekokoSidecar: AsyncParsableCommand {

    static let configuration = CommandConfiguration(
        commandName: "freekoko-sidecar",
        abstract: "HTTP sidecar wrapping the Kokoro TTS engine for Electron."
    )

    @Option(name: .long, help: "HTTP listen port.")
    var port: Int = 5002

    @Option(name: .long, help: "Loopback address to bind to.")
    var host: String = "127.0.0.1"

    @Option(
        name: .long,
        help: "Absolute path to directory containing kokoro-v1_0.safetensors and voices/."
    )
    var resourcesDir: String

    @Option(
        name: .long,
        help: "Directory holding additional models, one subdirectory per model id."
    )
    var modelsDir: String?

    @Flag(
        inversion: .prefixedNo,
        exclusivity: .chooseLast,
        help: "Emit newline-delimited JSON log lines to stdout. Pass --no-log-json for human-readable output (default: on)."
    )
    var logJson: Bool = true

    @Flag(help: "Exit as soon as the process that started the sidecar dies.")
    var exitWithParent = false

    /// The subcommands are not ArgumentParser's: those would fail on the
    /// required `--resources-dir`. They load no model and never log to stdout,
    /// which carries their result.
    static func main() async {
        let arguments = CommandLine.arguments
        let code: Int32
        switch arguments.dropFirst().first {
        case "encode": code = AudioExport.runEncodeCommand()
        case "extract": code = DocExtract.runExtractCommand(arguments: Array(arguments.dropFirst(2)))
        default: return await Self.main(nil)
        }
        fflush(stdout)
        // Not `exit`, as in the signal handlers below.
        _exit(code)
    }

    func validate() throws {
        guard Loopback.isHost(host) else {
            throw ValidationError(
                "--host must be a loopback address such as 127.0.0.1: the server has no password."
            )
        }
    }

    func run() async throws {
        installSignalHandlers()
        if exitWithParent { Self.exitWhenParentDies() }

        let resourcesURL = URL(fileURLWithPath: resourcesDir, isDirectory: true)

        JSONLogger.info("sidecar_starting", [
            "port": port,
            "host": host,
            "resources_dir": resourcesURL.path,
        ])

        Self.removeStaleAudioFiles(in: FileManager.default.temporaryDirectory)

        // Load the model up front so the HTTP server only binds once the
        // actor is ready to serve.
        do {
            try await EngineWrapper.shared.initialize(resourcesURL: resourcesURL)
        } catch {
            JSONLogger.error("model_load_failed", [
                "error": String(describing: error),
                "resources_dir": resourcesURL.path,
            ])
            throw ExitCode.failure
        }

        await EngineWrapper.shared.register(KartoffelEngine())

        let server = Server(
            host: host,
            port: port,
            modelsURL: modelsDir.map { URL(fileURLWithPath: $0, isDirectory: true) }
        )
        try await server.run()

        JSONLogger.info("shutdown_complete")
    }

    /// `_exit` during an AAC or FLAC reply leaves its temporary file behind, with
    /// what was spoken. Younger ones may belong to another running server.
    static func removeStaleAudioFiles(in directory: URL) {
        let files = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.contentModificationDateKey]
        )
        for file in files ?? [] {
            let name = file.lastPathComponent
            guard name.hasPrefix("freekoko-"), UUID(uuidString: String(name.dropFirst(9))) != nil,
                  let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey])
                      .contentModificationDate,
                  modified.timeIntervalSinceNow < -3600
            else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }

    // MARK: - Parent watching

    private static func exitWhenParentDies() {
        // The parent usually held the other end of stdout: neither the last log
        // line nor any other may kill the process by signal.
        signal(SIGPIPE, SIG_IGN)

        let parent = getppid()
        let onExit: @Sendable () -> Void = {
            JSONLogger.info("parent_exited", ["parent_pid": Int(parent)])
            // Not `exit`: it destroys MLX and ONNX Runtime state that other
            // threads may still be using, which crashes.
            _exit(0)
        }
        // Already orphaned, so there is no parent left to watch.
        if parent == 1 { onExit() }

        let source = DispatchSource.makeProcessSource(
            identifier: parent, eventMask: .exit, queue: .main
        )
        source.setEventHandler(handler: onExit)
        source.resume()
        SourceRetainer.shared.add(source)

        // It may have died before the source was registered.
        if getppid() != parent { onExit() }
    }

    // MARK: - Signal handling

    /// Install handlers for SIGTERM and SIGINT. Hummingbird's runService
    /// listens for task cancellation to trigger graceful shutdown, so we
    /// cancel the top-level task when a signal arrives.
    private func installSignalHandlers() {
        let handledSignals: [Int32] = [SIGTERM, SIGINT]
        for sig in handledSignals {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(
                signal: sig,
                queue: .main
            )
            source.setEventHandler {
                JSONLogger.info("signal_received", [
                    "signal": Int(sig)
                ])
                // Exit 0 — best we can do in a plain DispatchSource
                // handler. Hummingbird's ServiceGroup integration would
                // allow a cleaner drain, but for P1 a direct exit after
                // logging is within spec (see ARCHITECTURE.md §2.8).
                JSONLogger.info("shutdown_complete")
                // Not `exit`: its atexit teardown of MLX and ONNX Runtime
                // crashes when a synthesis thread is still running.
                _exit(0)
            }
            source.resume()
            // Keep the source alive for the life of the process.
            SourceRetainer.shared.add(source)
        }
    }
}

/// Retains dispatch source instances so they don't deinit and
/// immediately cancel themselves. Access is serialized by an internal lock.
private final class SourceRetainer: @unchecked Sendable {
    static let shared = SourceRetainer()
    private let lock = NSLock()
    private var sources: [any DispatchSourceProtocol] = []

    func add(_ source: any DispatchSourceProtocol) {
        lock.lock()
        defer { lock.unlock() }
        sources.append(source)
    }
}
