// Tests/FreekokoSidecarTests/KartoffelSpikeTests.swift
//
// Runs the two Kartoffel graphs through ORTSession and reports the real-time
// factor. Needs models/kartoffel-nano/, so it is opt-in:
//
//   FREEKOKO_TEST_RUN_KARTOFFEL=1 swift test --build-system native \
//     --filter KartoffelSpikeTests

import XCTest
@testable import FreekokoSidecar

final class KartoffelSpikeTests: XCTestCase {

    private static let assets = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("models/kartoffel-nano")

    /// The model's fixed symbol table; a phone's id is its index.
    private static let symbols = """
        <pad> <bos> <eos> <sp> <unk> , . ? ! ; : " ' ( ) — … \
        p b t d k ɡ f v s z ʃ ʒ ç x h pf ts tʃ dʒ m n ŋ l ʁ j w \
        a ɛ ɪ ɔ ʊ ʏ œ aː eː ɛː iː oː uː yː øː e i o u y ø ə ɐ aɪ aʊ ɔɪ ɑ̃ ɛ̃ ɔ̃ œ̃
        """.split(separator: " ").map(String.init)

    /// "Guten Morgen, heute scheint die Sonne, und wir gehen in den Garten."
    private static let sentence = """
        ɡ uː t ə n <sp> m ɔ ʁ ɡ ə n , <sp> h ɔɪ t ə <sp> ʃ aɪ n t <sp> d iː <sp> \
        z ɔ n ə , <sp> ʊ n t <sp> v iː ɐ <sp> ɡ eː ə n <sp> ɪ n <sp> d eː n <sp> \
        ɡ a ʁ t ə n .
        """.split(separator: " ").map(String.init)

    func testLoadFailureSurfacesORTMessage() {
        let missing = URL(fileURLWithPath: "/nonexistent/acoustic.onnx")
        XCTAssertThrowsError(try ORTSession(modelURL: missing, intraOpThreads: 1)) { error in
            XCTAssertTrue("\(error)".contains("/nonexistent/acoustic.onnx"), "\(error)")
        }
    }

    func testSynthesisAndRealTimeFactor() throws {
        let acousticURL = Self.assets.appendingPathComponent("acoustic.onnx")
        let vocoderURL = Self.assets.appendingPathComponent("vocoder.onnx")
        guard ProcessInfo.processInfo.environment["FREEKOKO_TEST_RUN_KARTOFFEL"] == "1",
            FileManager.default.fileExists(atPath: acousticURL.path),
            FileManager.default.fileExists(atPath: vocoderURL.path)
        else {
            throw XCTSkip("set FREEKOKO_TEST_RUN_KARTOFFEL=1 and stage models/kartoffel-nano")
        }

        struct Config: Decodable { let speakers: [String] }
        let config = try JSONDecoder().decode(
            Config.self, from: Data(contentsOf: Self.assets.appendingPathComponent("config.json")))
        let speaker = Int64(try XCTUnwrap(config.speakers.firstIndex(of: "m10")))

        XCTAssertEqual(Self.symbols.count, 73)
        let body = Array(repeating: Self.sentence, count: 4).joined(separator: ["<sp>"])
        let tokens = try (["<bos>"] + body + ["<eos>"]).map { symbol in
            Int64(try XCTUnwrap(Self.symbols.firstIndex(of: symbol), symbol))
        }
        XCTAssertLessThanOrEqual(tokens.count, 480)

        let inputs: [String: ORTTensor] = [
            "tokens": .int64(tokens, shape: [1, tokens.count]),
            "stress": .int64(Array(repeating: 0, count: tokens.count), shape: [1, tokens.count]),
            "speaker": .int64([speaker], shape: [1]),
            "emotion": .int64([0], shape: [1]),
            "strength": .float32([1], shape: [1]),
            "speed": .float32([1], shape: [1]),
            "noise_scale": .float32([1], shape: [1]),
        ]

        for threads in [1, 2, 4] {
            let acoustic = try ORTSession(modelURL: acousticURL, intraOpThreads: threads)
            let vocoder = try ORTSession(modelURL: vocoderURL, intraOpThreads: threads)
            XCTAssertEqual(Set(acoustic.inputNames), Set(inputs.keys))
            XCTAssertEqual(acoustic.outputNames, ["mel", "f0", "uv", "durations"])
            XCTAssertEqual(vocoder.inputNames, ["mel", "f0", "uv"])
            XCTAssertEqual(vocoder.outputNames, ["wave"])

            var factors: [Double] = []
            for pass in 0..<4 {
                let start = ContinuousClock.now
                let features = try acoustic.run(inputs)
                let output = try vocoder.run(features.filter { $0.key != "durations" })
                let elapsed = (ContinuousClock.now - start) / .seconds(1)

                let mel = try XCTUnwrap(features["mel"])
                let frames = mel.shape[1]
                XCTAssertEqual(mel.shape, [1, frames, 80])
                let durations = try XCTUnwrap(features["durations"]?.int64s)
                XCTAssertEqual(durations.count, tokens.count)
                XCTAssertEqual(Int(durations.reduce(0, +)), frames)

                let wave = try XCTUnwrap(output["wave"]?.floats)
                XCTAssertEqual(output["wave"]?.shape, [1, frames * 256])
                XCTAssertEqual(wave.count, frames * 256)
                XCTAssertTrue(wave.allSatisfy(\.isFinite))
                XCTAssertGreaterThan(wave.map(abs).max() ?? 0, 0.01, "output is silent")

                let seconds = Double(wave.count) / 24_000
                XCTAssertGreaterThanOrEqual(seconds, 10)
                // Pass 0 is warm-up: it pays for arena growth.
                if pass > 0 { factors.append(seconds / elapsed) }
                if pass == 3 {
                    let sorted = factors.sorted()
                    print(String(
                        format: "KARTOFFEL threads=%d tokens=%d audio=%.2fs rtf median=%.1fx min=%.1fx max=%.1fx",
                        threads, tokens.count, seconds, sorted[1], sorted[0], sorted[2]))
                    try WAVEncoder.encode(samples: wave)
                        .write(to: URL(fileURLWithPath: "/tmp/kartoffel-spike.wav"))
                }
            }

            // A short buffer must be rejected before it reaches ORT.
            var broken = inputs
            broken["stress"] = .int64([0], shape: [1, tokens.count])
            XCTAssertThrowsError(try acoustic.run(broken))
            broken["stress"] = nil
            XCTAssertThrowsError(try acoustic.run(broken)) { XCTAssertTrue($0 is ORTError) }
        }
    }
}
