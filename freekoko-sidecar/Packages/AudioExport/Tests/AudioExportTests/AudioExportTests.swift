import AVFoundation
import ImageIO
import XCTest

@testable import AudioExport

final class AudioExportTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("AudioExportTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    // MARK: M4B

    func testM4BHasChaptersMetadataAndDuration() async throws {
        let cover = try writeImage("cover.png", type: "public.png")
        let (code, lines) = run([
            "output": path("book.m4b"), "format": "m4b", "gapMs": 500,
            "title": "Bücher & \"Zitate\"", "author": "Jemand", "cover": cover,
            "inputs": [
                ["path": try sine("1.wav", seconds: 2), "title": "Kapitel 1 — Ä"],
                ["path": try sine("2.wav", seconds: 1)],
                ["path": try sine("3.wav", seconds: 3, float: true), "title": "第三章 🎧"],
            ],
        ])
        XCTAssertEqual(code, 0)
        XCTAssertEqual(lines.count, 4)
        XCTAssertEqual(lines[0] as NSDictionary, ["event": "progress", "done": 1, "total": 3])
        XCTAssertEqual(lines[3]["ok"] as? Bool, true)
        XCTAssertEqual(lines[3]["output"] as? String, path("book.m4b"))
        XCTAssertEqual(lines[3]["durationMs"] as? Int, 7000)
        XCTAssertEqual(lines[3]["bytes"] as? Int, try Data(contentsOf: url("book.m4b")).count)
        XCTAssertEqual(
            lines[3]["chapters"] as? NSArray,
            [["title": "Kapitel 1 — Ä", "startMs": 0], ["title": "第三章 🎧", "startMs": 4000]] as NSArray)

        let asset = AVURLAsset(url: url("book.m4b"))
        let duration = try await asset.load(.duration).seconds
        XCTAssertEqual(duration, 7, accuracy: 0.05)
        let chapters = try await readChapters(asset)
        XCTAssertEqual(chapters.map(\.title), ["Kapitel 1 — Ä", "第三章 🎧"])
        XCTAssertEqual(chapters[0].start, 0, accuracy: 0.001)
        XCTAssertEqual(chapters[1].start, 4, accuracy: 0.001)

        let metadata = try await asset.load(.metadata)
        func value(_ id: AVMetadataIdentifier) -> AVMetadataItem? {
            AVMetadataItem.metadataItems(from: metadata, filteredByIdentifier: id).first
        }
        let title = try await value(.iTunesMetadataSongName)?.load(.stringValue)
        let author = try await value(.iTunesMetadataArtist)?.load(.stringValue)
        let artwork = try await value(.iTunesMetadataCoverArt)?.load(.dataValue)
        XCTAssertEqual(title, "Bücher & \"Zitate\"")
        XCTAssertEqual(author, "Jemand")
        XCTAssertEqual(artwork, try Data(contentsOf: URL(fileURLWithPath: cover)))
        try assertNoPartial()
    }

    func testUntitledOpeningKeepsLaterChapterStarts() async throws {
        for title in ["Buch", nil] {
            var manifest: [String: Any] = [
                "output": path("late.m4b"), "format": "m4b",
                "inputs": [
                    ["path": try sine("1.wav", seconds: 2)],
                    ["path": try sine("2.wav", seconds: 1), "title": "Eins"],
                    ["path": try sine("3.wav", seconds: 1), "title": "Zwei"],
                ],
            ]
            manifest["title"] = title
            let (code, lines) = run(manifest)
            XCTAssertEqual(code, 0)
            XCTAssertEqual((lines.last?["chapters"] as? [[String: Any]])?.map { $0["startMs"] as? Int }, [0, 2000, 3000])
            let chapters = try await readChapters(AVURLAsset(url: url("late.m4b")))
            XCTAssertEqual(chapters.map { $0.title ?? "" }, [title ?? "", "Eins", "Zwei"])
            XCTAssertEqual(chapters.map(\.start), [0, 2, 3])
        }
    }

    func testSummaryMatchesFile() async throws {
        let (code, lines) = run([
            "output": path("sum.m4b"), "format": "m4b", "gapMs": 333,
            "inputs": try [1.2345, 0.777, 2.0101].enumerated().map {
                ["path": try sine("\($0).wav", seconds: $1), "title": "C\($0)"]
            },
        ])
        XCTAssertEqual(code, 0)
        let summary = try XCTUnwrap(lines.last)
        let asset = AVURLAsset(url: url("sum.m4b"))
        let duration = try await asset.load(.duration).seconds * 1000
        XCTAssertEqual(duration, Double(try XCTUnwrap(summary["durationMs"] as? Int)), accuracy: 3)
        let starts = try XCTUnwrap(summary["chapters"] as? [[String: Any]]).compactMap { $0["startMs"] as? Int }
        let chapters = try await readChapters(asset)
        XCTAssertEqual(chapters.count, 3)
        XCTAssertEqual(starts.count, 3)
        for (chapter, start) in zip(chapters, starts) {
            XCTAssertEqual(chapter.start * 1000, Double(start), accuracy: 1)
        }
    }

    func testChaptersAreFoundByLanguage() async throws {
        let wav = try sine("1.wav", seconds: 1)
        let cases: [(String?, [String])] = [
            (nil, Locale.preferredLanguages), ("de", ["de"]), ("de", ["en-US", "de-DE"]), ("de-AT", ["de-AT"]),
            ("zh-Hans", ["zh-Hans-CN"]),
        ]
        for (language, preferred) in cases {
            var manifest: [String: Any] = [
                "output": path("l.m4b"), "format": "m4b", "inputs": [["path": wav, "title": "A"], ["path": wav, "title": "B"]],
            ]
            manifest["language"] = language
            XCTAssertEqual(run(manifest).0, 0)
            let asset = AVURLAsset(url: url("l.m4b"))
            let groups = try await asset.loadChapterMetadataGroups(bestMatchingPreferredLanguages: preferred)
            XCTAssertEqual(groups.count, 2, "\(language ?? "nil") \(preferred)")
            let track = try await asset.loadTracks(withMediaType: .audio).first
            let tag = try await track?.load(.extendedLanguageTag)
            XCTAssertEqual(tag, language)
        }
    }

    func testManyChapters() async throws {
        let wav = try sine("1.wav", seconds: 0.5)
        let titles = (1...200).map { "Chapter \($0)" }
        let (code, _) = run([
            "output": path("many.m4b"), "format": "m4b",
            "inputs": titles.map { ["path": wav, "title": $0] },
        ])
        XCTAssertEqual(code, 0)
        let chapters = try await readChapters(AVURLAsset(url: url("many.m4b")))
        XCTAssertEqual(chapters.map(\.title), titles)
        XCTAssertEqual(try XCTUnwrap(chapters.last).start, 99.5, accuracy: 0.001)
    }

    func testM4AHasNoChaptersAndConvertsCover() async throws {
        let (code, lines) = run([
            "output": path("a.m4a"), "format": "m4a", "bitrate": 999_999, "title": "T",
            "cover": try writeImage("cover.tiff", type: "public.tiff"),
            "inputs": [["path": try sine("1.wav", seconds: 1), "title": "ignored"]],
        ])
        XCTAssertEqual(code, 0)
        XCTAssertEqual(lines.last?["chapters"] as? NSArray, [])
        let asset = AVURLAsset(url: url("a.m4a"))
        let locales = try await asset.load(.availableChapterLocales)
        XCTAssertEqual(locales, [])
        let metadata = try await asset.load(.metadata)
        let artwork = try await AVMetadataItem.metadataItems(
            from: metadata, filteredByIdentifier: .iTunesMetadataCoverArt).first?.load(.dataValue)
        XCTAssertEqual(artwork?.prefix(3), Data([0xFF, 0xD8, 0xFF]))
    }

    // MARK: Lossless

    func testWAVAndFLACAreLosslessWithGap() throws {
        let inputs = [["path": try sine("1.wav", seconds: 1)], ["path": try sine("2.wav", seconds: 0.5)]]
        let first = try samples(url("1.wav")), second = try samples(url("2.wav"))
        for format in ["wav", "flac"] {
            let (code, lines) = run([
                "output": path("out.\(format)"), "format": format, "gapMs": 250, "cover": "/ignored", "inputs": inputs,
            ])
            XCTAssertEqual(code, 0)
            XCTAssertEqual(lines.last?["durationMs"] as? Int, 1750)
            XCTAssertEqual(
                try samples(url("out.\(format)")), first + [Int16](repeating: 0, count: 6000) + second, format)
        }
        XCTAssertEqual(try Data(contentsOf: url("out.flac")).prefix(4), Data("fLaC".utf8))
        XCTAssertEqual(try Data(contentsOf: url("out.wav")).prefix(4), Data("RIFF".utf8))
        try assertNoPartial()
    }

    func testShortFilesAreReadable() throws {
        let counts = [1, 255, 256, 257, 1000, 4607, 4608, 4609, 100_000]
        for count in counts {
            let wav = try sine("in.wav", seconds: Double(count) / 24000)
            let pcm = try samples(url("in.wav"))
            XCTAssertEqual(pcm.count, count)
            let padded = pcm + [Int16](repeating: 0, count: max(0, 256 - count))

            for format in ["flac", "wav", "m4a", "m4b"] {
                let (code, _) = run(["output": path("out.\(format)"), "format": format, "inputs": [["path": wav]]])
                XCTAssertEqual(code, 0, "\(format) \(count)")
                let decoded = try samples(url("out.\(format)"))
                switch format {
                case "flac": XCTAssertEqual(decoded, padded, "\(count)")
                case "wav": XCTAssertEqual(decoded, pcm, "\(count)")
                default: XCTAssertGreaterThan(decoded.count, 0, "\(format) \(count)")
                }
            }

            let floats = pcm.map { Float($0) / 32768 }
            try AudioExport.encode(samples: floats, sampleRate: 24000, format: .flac).write(to: url("mem.flac"))
            XCTAssertEqual(try samples(url("mem.flac")), padded, "\(count)")
            try AudioExport.encode(samples: floats, sampleRate: 24000, format: .aacADTS).write(to: url("mem.aac"))
            XCTAssertGreaterThan(try samples(url("mem.aac")).count, 0, "\(count)")
        }
    }

    // MARK: Failures

    func testFileWithoutAudioIsAnError() throws {
        for format in [AudioExport.StreamFormat.flac, .aacADTS] {
            XCTAssertThrowsError(try AudioExport.encode(samples: [], sampleRate: 24000, format: format)) {
                XCTAssertEqual(($0 as? ExportError)?.error, .encodeFailed)
            }
        }
    }

    func testFailuresReportTheirCodeAndLeaveNoFiles() throws {
        let good = try sine("good.wav", seconds: 1)
        let junk = path("junk.wav")
        try Data("not audio".utf8).write(to: url("junk.wav"))
        let cut = path("cut.wav")
        try Data(contentsOf: url("good.wav")).prefix(44).write(to: url("cut.wav"))
        let cases: [(String, Int32, [String: Any])] = [
            ("input_not_found", 1, ["inputs": [["path": good], ["path": path("missing.wav")]]]),
            ("input_unreadable", 1, ["inputs": [["path": good], ["path": junk]]]),
            ("input_unreadable", 1, ["inputs": [["path": cut]]]),
            ("input_unreadable", 1, ["inputs": [["path": try sine("st.wav", seconds: 1, channels: 2)]]]),
            ("mixed_sample_rates", 1, ["inputs": [["path": good], ["path": try sine("48.wav", seconds: 1, rate: 48000)]]]),
            ("cover_unreadable", 1, ["cover": junk]),
            ("cover_unreadable", 1, ["cover": path("missing.jpg")]),
            ("encode_failed", 1, ["output": path("no/such/dir/out.m4b")]),
            ("encode_failed", 1, ["inputs": [["path": try sine("odd.wav", seconds: 1, rate: 12345)]]]),
            ("invalid_manifest", 2, ["inputs": [] as [Any]]),
            ("invalid_manifest", 2, ["format": "mp3"]),
            ("invalid_manifest", 2, ["gapMs": 5001]),
            ("invalid_manifest", 2, ["gapMs": -1]),
            ("invalid_manifest", 2, ["bitrate": 0]),
            ("invalid_manifest", 2, ["output": "relative.m4b"]),
            ("invalid_manifest", 2, ["output": good]),
            ("invalid_manifest", 2, ["output": path("out\0.m4b")]),
            ("invalid_manifest", 2, ["inputs": [["path": good + "\0"]]]),
            ("invalid_manifest", 2, ["language": ""]),
            ("invalid_manifest", 2, ["language": "de_DE"]),
            ("invalid_manifest", 2, ["language": "not a language"]),
        ]
        let before = try files()
        for (error, exit, change) in cases {
            let base: [String: Any] = ["output": path("out.m4b"), "format": "m4b", "inputs": [["path": good]]]
            let (code, lines) = run(base.merging(change) { $1 })
            XCTAssertEqual(code, exit, "\(change)")
            XCTAssertEqual(lines.last?["error"] as? String, error, "\(change)")
            XCTAssertNotNil(lines.last?["message"] as? String)
            XCTAssertEqual(try files(), before, "\(change)")
        }
        var lines: [String] = []
        XCTAssertEqual(AudioExport.run(manifest: Data("{".utf8)) { lines.append($0) }, 2)
        XCTAssertEqual(lines.count, 1)
        XCTAssertFalse(lines[0].contains("\n"))
    }

    /// A header can claim any rate; the conversions to integers trap.
    func testImpossibleHeadersAreErrors() throws {
        let wav = try sine("rate.wav", seconds: 0.1)
        var data = try Data(contentsOf: url("rate.wav"))
        withUnsafeBytes(of: UInt32(3_000_000_000)) { data.replaceSubrange(24..<28, with: $0) }
        try data.write(to: url("rate.wav"))
        var inputs = [wav]
        for (index, rate) in [Double.nan, .infinity, 1e300, -24000, 0, 0.5].enumerated() {
            inputs.append(try caf("rate\(index).caf", rate: rate))
        }
        for input in inputs {
            for format in ["m4b", "wav"] {
                let (code, lines) = run([
                    "output": path("out.\(format)"), "format": format, "gapMs": 5, "inputs": [["path": input]],
                ])
                XCTAssertEqual(code, 1, input)
                XCTAssertEqual(lines.last?["error"] as? String, "input_unreadable", input)
            }
        }
        XCTAssertEqual(run(["output": path("ok.wav"), "format": "wav", "inputs": [["path": try caf("ok.caf", rate: 24000)]]]).0, 0)
    }

    /// 4 GiB of address space, never touched. The file is open for reading, so
    /// the first block fails; converting the whole size would trap before that.
    func testOneHugeBufferIsAnErrorNotATrap() throws {
        let file = try PCMFile(reading: try sine("read.wav", seconds: 0.1))
        let count = 1 << 32
        let memory = try XCTUnwrap(mmap(nil, count, PROT_READ, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0))
        XCTAssertNotEqual(memory, MAP_FAILED)
        defer { munmap(memory, count) }
        XCTAssertThrowsError(try file.write(UnsafeRawBufferPointer(start: memory, count: count))) {
            XCTAssertEqual(($0 as? ExportError)?.error, .encodeFailed)
        }
    }

    func testTemporaryDirectoryIsPrivate() throws {
        let previous = umask(0)
        defer { umask(previous) }
        let directory = try AudioExport.privateTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let mode = try FileManager.default.attributesOfItem(atPath: directory.path)[.posixPermissions] as? Int
        XCTAssertEqual(mode, 0o700)
    }

    func testHugeCoverIsRefusedBeforeDecoding() throws {
        func le(_ value: Int, _ bytes: Int) -> Data { withUnsafeBytes(of: UInt32(value)) { Data($0.prefix(bytes)) } }
        // One strip of two PackBits bytes; ImageIO believes the size in the tags.
        let tags = [
            (256, 4, 60000), (257, 4, 60000), (258, 3, 8), (259, 3, 32773), (262, 3, 1),
            (273, 4, 8), (277, 3, 1), (278, 4, 60000), (279, 4, 2),
        ]
        var tiff = Data("II".utf8) + le(42, 2) + le(10, 4) + Data([129, 0]) + le(tags.count, 2)
        for (tag, type, value) in tags { tiff += le(tag, 2) + le(type, 2) + le(1, 4) + le(value, 4) }
        try (tiff + le(0, 4)).write(to: url("cover.tiff"))
        let (code, lines) = run([
            "output": path("out.m4b"), "format": "m4b", "cover": path("cover.tiff"),
            "inputs": [["path": try sine("1.wav", seconds: 0.1)]],
        ])
        XCTAssertEqual(code, 1)
        XCTAssertEqual(lines.last?["error"] as? String, "cover_unreadable")
        XCTAssertTrue((lines.last?["message"] as? String ?? "").contains("too large"), "\(lines)")
    }

    func testTerminationRemovesPartialAndKeepsPreviousOutput() throws {
        let wav = try sine("1.wav", seconds: 5)
        for (format, number) in ["m4b", "flac"].flatMap({ f in [SIGTERM, SIGINT, SIGHUP].map { (f, $0) } }) {
            let output = url("out.\(format)")
            try Data("previous".utf8).write(to: output)
            let before = try files()
            var sawPartial = false
            let manifest = try JSONSerialization.data(withJSONObject: [
                "output": output.path, "format": format, "inputs": [["path": wav, "title": "a"], ["path": wav]],
            ])
            var last = ""
            let code = AudioExport.run(manifest: manifest) { line in
                last = line
                if line.contains("\"done\":1") {
                    sawPartial = (try? self.files().contains { $0.hasSuffix(".partial") }) ?? false
                    kill(getpid(), number)
                }
            }
            XCTAssertEqual(code, 1)
            XCTAssertTrue(last.contains("encode_failed"), last)
            XCTAssertTrue(sawPartial)
            XCTAssertEqual(try files(), before)
            XCTAssertEqual(try Data(contentsOf: output), Data("previous".utf8))
        }
    }

    func testReplacesOutputAndNothingElse() throws {
        try Data("old".utf8).write(to: url("out.m4a"))
        try FileManager.default.createDirectory(at: url("out.m4a.partial"), withIntermediateDirectories: false)
        try Data("mine".utf8).write(to: url("out.m4a.partial/file"))
        let (code, _) = run([
            "output": path("out.m4a"), "format": "m4a", "inputs": [["path": try sine("1.wav", seconds: 1)]],
        ])
        XCTAssertEqual(code, 0)
        XCTAssertGreaterThan(try Data(contentsOf: url("out.m4a")).count, 1000)
        XCTAssertEqual(try Data(contentsOf: url("out.m4a.partial/file")), Data("mine".utf8))
        XCTAssertEqual(try files(), ["1.wav", "out.m4a", "out.m4a.partial"])
    }

    func testOutputThatIsAnInputUnderAnotherNameIsRejected() throws {
        let song = try sine("Song.wav", seconds: 1)
        let original = try Data(contentsOf: url("Song.wav"))
        try FileManager.default.createSymbolicLink(at: url("link.wav"), withDestinationURL: url("Song.wav"))
        var cases = [(song, path("link.wav"))]
        // Only on a case-insensitive volume is this the same file.
        if FileManager.default.fileExists(atPath: path("song.wav")) { cases.append((path("song.wav"), song)) }
        for (output, input) in cases {
            let (code, lines) = run(["output": output, "format": "wav", "inputs": [["path": input], ["path": input]]])
            XCTAssertEqual(code, 2)
            XCTAssertEqual(lines.last?["error"] as? String, "invalid_manifest")
            XCTAssertEqual(try Data(contentsOf: url("Song.wav")), original)
        }
    }

    func testLongestFileName() throws {
        let wav = try sine("1.wav", seconds: 1)
        for format in ["m4b", "flac"] {
            let name = String(repeating: "n", count: 254 - format.count) + "." + format
            let (code, _) = run(["output": path(name), "format": format, "inputs": [["path": wav]]])
            XCTAssertEqual(code, 0)
            XCTAssertTrue(try files().contains(name))
        }
        try assertNoPartial()
    }

    // MARK: In-memory

    func testEncodeInMemory() throws {
        let pcm = (0..<48000).map { Float(sin(Double($0) * 0.1)) * 0.5 }
        let aac = try AudioExport.encode(samples: pcm, sampleRate: 24000, format: .aacADTS)
        // Noise uses the full bitrate, a sine does not.
        let noise = (0..<240_000).map { _ in Float.random(in: -0.5...0.5) }
        let bytes = try AudioExport.encode(samples: noise, sampleRate: 24000, format: .aacADTS).count
        XCTAssertEqual(Double(bytes) * 8 / 10, 64000, accuracy: 8000)
        XCTAssertEqual(aac[0], 0xFF)
        XCTAssertEqual(aac[1] & 0xF6, 0xF0)
        try aac.write(to: url("a.aac"))
        XCTAssertEqual(Double(try samples(url("a.aac")).count), 48000, accuracy: 4096)

        let flac = try AudioExport.encode(samples: pcm, sampleRate: 24000, format: .flac)
        try flac.write(to: url("a.flac"))
        let decoded = try samples(url("a.flac"))
        XCTAssertEqual(decoded.count, 48000)
        XCTAssertTrue(zip(decoded, pcm).allSatisfy { abs(Float($0) / 32768 - $1) < 0.0001 })
        XCTAssertThrowsError(try AudioExport.encode(samples: pcm, sampleRate: 0, format: .flac))
    }

    /// `AUDIOEXPORT_BENCH=1 swift test --filter testOneHour`
    func testOneHourM4B() throws { try benchOneHour("m4b") }
    func testOneHourFLAC() throws { try benchOneHour("flac") }

    private func benchOneHour(_ format: String) throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["AUDIOEXPORT_BENCH"] != nil)
        let wav = try sine("1.wav", seconds: 360)
        let start = ContinuousClock.now
        let (code, lines) = run([
            "output": path("hour.\(format)"), "format": format,
            "inputs": (1...10).map { ["path": wav, "title": "Chapter \($0)"] },
        ])
        print("BENCH \(format) one hour:", ContinuousClock.now - start, lines.last?["bytes"] ?? 0, "bytes")
        XCTAssertEqual(code, 0)
    }

    // MARK: Helpers

    private func url(_ name: String) -> URL { dir.appendingPathComponent(name) }
    private func path(_ name: String) -> String { url(name).path }
    private func files() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted()
    }
    private func assertNoPartial() throws {
        XCTAssertEqual(try files().filter { $0.contains("partial") }, [])
    }

    private func run(_ manifest: [String: Any]) -> (Int32, [[String: Any]]) {
        var lines: [[String: Any]] = []
        let code = AudioExport.run(manifest: try! JSONSerialization.data(withJSONObject: manifest)) {
            lines.append(try! JSONSerialization.jsonObject(with: Data($0.utf8)) as! [String: Any])
        }
        return (code, lines)
    }

    private func readChapters(_ asset: AVURLAsset) async throws -> [(title: String?, start: Double)] {
        let groups = try await asset.loadChapterMetadataGroups(
            bestMatchingPreferredLanguages: Locale.preferredLanguages)
        var chapters: [(String?, Double)] = []
        for group in groups {
            chapters.append((try await group.items.first?.load(.stringValue), group.timeRange.start.seconds))
        }
        return chapters
    }

    /// Mono Int16, 0.2 seconds of silence at 24 kHz. CAF stores the rate as a Double.
    private func caf(_ name: String, rate: Double) throws -> String {
        var caf = Data("caff".utf8) + [0, 1, 0, 0]
        func big<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.bigEndian) { caf.append(contentsOf: $0) } }
        caf.append(contentsOf: "desc".utf8); big(Int64(32)); big(rate.bitPattern)
        caf.append(contentsOf: "lpcm".utf8); big(UInt32(2)); big(UInt32(2)); big(UInt32(1)); big(UInt32(1)); big(UInt32(16))
        caf.append(contentsOf: "data".utf8); big(Int64(9604)); big(UInt32(0))
        try (caf + Data(count: 9600)).write(to: url(name))
        return path(name)
    }

    /// Same 44-byte header as the sidecar's `WAVEncoder`.
    private func sine(
        _ name: String, seconds: Double, rate: Int = 24000, channels: Int = 1, float: Bool = false
    ) throws -> String {
        let width = float ? 4 : 2
        var body = Data()
        for i in 0..<Int(seconds * Double(rate)) {
            let value = sin(Double(i) * 0.1) * 0.5
            for _ in 0..<channels {
                if float {
                    withUnsafeBytes(of: Float(value)) { body.append(contentsOf: $0) }
                } else {
                    withUnsafeBytes(of: Int16(value * 32767)) { body.append(contentsOf: $0) }
                }
            }
        }
        var wav = Data()
        func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v)) { wav.append(contentsOf: $0) } }
        func u16(_ v: Int) { withUnsafeBytes(of: UInt16(v)) { wav.append(contentsOf: $0) } }
        wav.append(contentsOf: "RIFF".utf8); u32(36 + body.count); wav.append(contentsOf: "WAVEfmt ".utf8)
        u32(16); u16(float ? 3 : 1); u16(channels); u32(rate); u32(rate * channels * width)
        u16(channels * width); u16(width * 8); wav.append(contentsOf: "data".utf8); u32(body.count)
        try (wav + body).write(to: url(name))
        return path(name)
    }

    private func samples(_ url: URL) throws -> [Int16] {
        let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatInt16, interleaved: true)
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 65536)!
        var result: [Int16] = []
        while file.framePosition < file.length {
            try file.read(into: buffer)
            if buffer.frameLength == 0 { break }
            result += UnsafeBufferPointer(start: buffer.int16ChannelData![0], count: Int(buffer.frameLength))
        }
        return result
    }

    private func writeImage(_ name: String, type: String) throws -> String {
        let context = CGContext(
            data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        let destination = CGImageDestinationCreateWithURL(url(name) as CFURL, type as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return path(name)
    }
}
