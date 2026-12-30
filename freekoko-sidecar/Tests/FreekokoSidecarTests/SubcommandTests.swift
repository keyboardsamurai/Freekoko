// Tests/FreekokoSidecarTests/SubcommandTests.swift
//
// `encode` and `extract`, run through the built binary.

import AVFoundation
import CoreText
import XCTest

@testable import FreekokoSidecar

final class SubcommandTests: XCTestCase {

    private struct Output {
        let status: Int32
        let lines: [[String: Any]]
        let stderr: String
    }

    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("freekoko-subcommand-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: directory)
    }

    /// Fails unless every line on stdout is a JSON object.
    private func run(_ arguments: [String], stdin: Data = Data()) throws -> Output {
        // SwiftPM puts the products next to the test bundle.
        let binary = Bundle(for: Self.self).bundleURL
            .deletingLastPathComponent().appendingPathComponent("freekoko-sidecar")
        // Files, not pipes: nothing to drain while the process runs.
        let files = try ["stdin", "stdout", "stderr"].map { name in
            let url = directory.appendingPathComponent(name)
            try (name == "stdin" ? stdin : Data()).write(to: url)
            return url
        }
        let process = Process()
        process.executableURL = binary
        process.arguments = arguments
        process.standardInput = try FileHandle(forReadingFrom: files[0])
        process.standardOutput = try FileHandle(forWritingTo: files[1])
        process.standardError = try FileHandle(forWritingTo: files[2])
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationReason, .exit)

        let stdout = try String(contentsOf: files[1], encoding: .utf8)
        let stderr = try String(contentsOf: files[2], encoding: .utf8)
        XCTAssertFalse((stdout + stderr).contains("sidecar_starting"))
        XCTAssertTrue(stdout.hasSuffix("\n"))
        let lines = try stdout.split(separator: "\n").map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
        }
        return Output(status: process.terminationStatus, lines: lines, stderr: stderr)
    }

    func testUsageErrorsExitWith2AndOneLine() throws {
        for (arguments, code) in [(["extract"], "usage"), (["encode"], "invalid_manifest")] {
            let output = try run(arguments)
            XCTAssertEqual(output.status, 2)
            XCTAssertEqual(output.lines.count, 1)
            XCTAssertEqual(output.lines.first?["error"] as? String, code)
            XCTAssertNotNil(output.lines.first?["message"] as? String)
        }
    }

    func testAMissingFileExitsWith1() throws {
        let output = try run(["extract", directory.appendingPathComponent("none.pdf").path])
        XCTAssertEqual(output.status, 1)
        XCTAssertEqual(output.lines.count, 1)
        XCTAssertEqual(output.lines.first?["error"] as? String, "file_not_found")
    }

    func testServerArgumentsStillReachTheParser() throws {
        let process = Process()
        process.executableURL = Bundle(for: Self.self).bundleURL
            .deletingLastPathComponent().appendingPathComponent("freekoko-sidecar")
        process.arguments = ["--port", "5039"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        // EX_USAGE: the parser misses --resources-dir.
        XCTAssertEqual(process.terminationStatus, 64)
    }

    func testEncodeWritesAnM4A() async throws {
        let wav = directory.appendingPathComponent("in.wav")
        let m4a = directory.appendingPathComponent("out.m4a")
        let samples = (0..<24000).map { sin(Float($0) * 0.1) * 0.5 }
        try WAVEncoder.encode(samples: samples, sampleRate: 24000).write(to: wav)
        let manifest = try JSONSerialization.data(withJSONObject: [
            "output": m4a.path, "format": "m4a", "inputs": [["path": wav.path]],
        ] as [String: Any])

        let output = try run(["encode"], stdin: manifest)
        XCTAssertEqual(output.status, 0, output.stderr)
        XCTAssertEqual(output.lines.first?["event"] as? String, "progress")
        XCTAssertEqual(output.lines.last?["ok"] as? Bool, true)
        XCTAssertEqual(output.lines.last?["durationMs"] as? Int, 1000)
        let seconds = try await AVURLAsset(url: m4a).load(.duration).seconds
        XCTAssertEqual(seconds, 1, accuracy: 0.1)
    }

    func testExtractReadsAPDF() throws {
        let pdf = directory.appendingPathComponent("in.pdf")
        var page = CGRect(x: 0, y: 0, width: 595, height: 842)
        let context = try XCTUnwrap(CGContext(pdf as CFURL, mediaBox: &page, nil))
        context.beginPDFPage(nil)
        context.textPosition = CGPoint(x: 60, y: 780)
        let font = CTFontCreateWithName("Helvetica" as CFString, 12, nil)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(
            string: "Hello from a page.", attributes: [.init(kCTFontAttributeName as String): font]
        )), context)
        context.endPDFPage()
        context.closePDF()

        let output = try run(["extract", pdf.path])
        XCTAssertEqual(output.status, 0, output.stderr)
        XCTAssertEqual(output.lines.count, 1)
        XCTAssertEqual(output.lines.first?["format"] as? String, "pdf")
        let chapters = output.lines.first?["chapters"] as? [[String: String]]
        XCTAssertEqual(chapters?.map { $0["text"] }, ["Hello from a page."])
    }
}
