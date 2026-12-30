// Tests/FreekokoSidecarTests/KartoffelEngineTests.swift
//
// Pure logic always runs. Tests that synthesise need models/kartoffel-nano/:
//
//   FREEKOKO_TEST_RUN_KARTOFFEL=1 swift test --build-system native --filter Kartoffel

import Dizione
import Foundation
import XCTest

@testable import FreekokoSidecar

final class KartoffelEngineTests: XCTestCase {

    // MARK: - Metadata

    func testVoicesFromConfig() throws {
        let config = Data(#"{"sample_rate": 24000, "speakers": ["s01", "f01", "m10", "f02"]}"#.utf8)
        let voices = try KartoffelEngine.speakers(config: config).map(KartoffelEngine.voice)

        XCTAssertEqual(voices.map(\.id), ["s01", "f01", "m10", "f02"])
        XCTAssertEqual(voices.map(\.name), ["Voice 01", "Female 01", "Male 10", "Female 02"])
        XCTAssertEqual(voices.map(\.gender), [nil, "Female", "Male", "Female"])
        XCTAssertEqual(
            voices.map(\.description), ["News anchor", "Clear female", "Deep male", nil])
        XCTAssertEqual(voices.map(\.recommended), [true, true, true, nil])
        XCTAssertTrue(voices.allSatisfy { $0.language == "de-DE" && $0.quality == nil })
        XCTAssertThrowsError(try KartoffelEngine.speakers(config: Data("{}".utf8)))
    }

    func testParameterDescriptors() async throws {
        let engine = KartoffelEngine()
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(engine.params))
        XCTAssertEqual(json as? NSArray, [
            ["id": "emotion", "label": "Emotion", "kind": "enum",
             "options": ["neutral", "angry", "happy", "sad"], "default": "neutral"],
            ["id": "strength", "label": "Emotion strength", "kind": "number",
             "min": 0, "max": 1, "step": 0.05, "default": 1],
        ] as NSArray)
        let loaded = await engine.isLoaded()
        let voices = await engine.voices()
        XCTAssertFalse(loaded)
        XCTAssertTrue(voices.isEmpty)
    }

    func testConditioning() throws {
        for (index, emotion) in ["neutral", "angry", "happy", "sad"].enumerated() {
            let conditioning = try KartoffelEngine.Conditioning(
                speaker: 33, speed: 1.5,
                params: ["emotion": .string(emotion), "strength": .number(0.25)])
            XCTAssertEqual(conditioning.speaker, 33)
            XCTAssertEqual(conditioning.emotion, Int64(index))
            XCTAssertEqual(conditioning.strength, 0.25)
            XCTAssertEqual(conditioning.speed, 1.5)
        }
        XCTAssertThrowsError(try KartoffelEngine.Conditioning(
            speaker: 0, speed: 1, params: ["emotion": .string("furious"), "strength": .number(1)]))
    }

    // MARK: - Splitting. 1 <bos>, 2 <eos>, 3 <sp>, 5 comma, 6 full stop, 17 and up phones.

    /// Stress is the position, so a stress mark that moves away from its id shows.
    private func tokens(_ body: [Int64]) -> Tokens {
        Tokens(([1] + body + [2], [0] + body.indices.map { Int64($0 + 1) } + [0]))
    }

    func testSplitsAtTheBoundaryNearestTheMiddle() throws {
        let (left, right) = try XCTUnwrap(tokens([20, 5, 21, 22, 3, 23, 24, 25]).halves())
        XCTAssertEqual(left.ids, [1, 20, 5, 21, 22, 2])  // the space is dropped
        XCTAssertEqual(left.stress, [0, 1, 2, 3, 4, 0])
        XCTAssertEqual(right.ids, [1, 23, 24, 25, 2])
        XCTAssertEqual(right.stress, [0, 6, 7, 8, 0])
    }

    func testPunctuationStaysWithTheLeftHalf() throws {
        let (left, right) = try XCTUnwrap(tokens([20, 21, 6, 11, 22, 23]).halves())
        XCTAssertEqual(left.ids, [1, 20, 21, 6, 11, 2])
        XCTAssertEqual(right.ids, [1, 22, 23, 2])
    }

    func testCutsBetweenPhonesWithoutABoundary() throws {
        let (left, right) = try XCTUnwrap(tokens([20, 21, 22, 23]).halves())
        XCTAssertEqual(left.ids, [1, 20, 21, 2])
        XCTAssertEqual(right.ids, [1, 22, 23, 2])
    }

    func testNoHalfIsEverUnpronounceable() throws {
        XCTAssertNil(tokens([]).halves())
        XCTAssertNil(tokens([6, 5, 6]).halves())
        XCTAssertNil(tokens([5, 5, 20, 6, 6, 6]).halves())

        let (left, right) = try XCTUnwrap(tokens([5, 5, 5, 5, 5, 20, 21, 6]).halves())
        XCTAssertEqual(left.ids, [1, 5, 5, 5, 5, 5, 20, 2])
        XCTAssertEqual(right.ids, [1, 21, 6, 2])
    }

    // MARK: - Fade and normalisation

    func testFinishFadesTheEndAndNormalisesThePeak() {
        var wave = [Float](repeating: 0.5, count: 1000)
        wave[10] = -0.8
        KartoffelEngine.finish(&wave)

        XCTAssertEqual(wave[10], -0.92, accuracy: 1e-6)
        let level: Float = 0.5 * 0.92 / 0.8
        XCTAssertEqual(wave[759], level, accuracy: 1e-6)
        XCTAssertEqual(wave[760], level, accuracy: 1e-6)  // gain 1 at the first faded sample
        XCTAssertEqual((wave[879] + wave[880]) / 2, level / 2, accuracy: 1e-4)
        XCTAssertEqual(wave[999], 0, accuracy: 1e-6)
        XCTAssertTrue(zip(wave[760...], wave[761...]).allSatisfy { $0 >= $1 })
    }

    func testFinishLeavesSilenceAndTinyBuffersAlone() {
        for count in [0, 1, 2, 500] {
            var wave = [Float](repeating: 0, count: count)
            KartoffelEngine.finish(&wave)
            XCTAssertEqual(wave, [Float](repeating: 0, count: count))
        }
    }

    // MARK: - Engine-backed

    private static let assets = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("models/kartoffel-nano")

    private static let loadedEngine = Task {
        let engine = KartoffelEngine()
        try await engine.load(assetsURL: assets)
        return engine
    }

    private func engine() async throws -> KartoffelEngine {
        guard ProcessInfo.processInfo.environment["FREEKOKO_TEST_RUN_KARTOFFEL"] == "1" else {
            throw XCTSkip("set FREEKOKO_TEST_RUN_KARTOFFEL=1 and stage models/kartoffel-nano")
        }
        guard FileManager.default.fileExists(atPath: Self.assets.path) else {
            throw ORTError(description: "Kartoffel model files are missing: \(Self.assets.path)")
        }
        return try await Self.loadedEngine.value
    }

    private func speak(
        _ text: String, voice: String = "m10", speed: Float = 1,
        emotion: String = "neutral", strength: Double = 1
    ) async throws -> [Float] {
        try await engine().synthesize(
            text: text, voice: voice, speed: speed,
            params: ["emotion": .string(emotion), "strength": .number(strength)])
    }

    /// Median fundamental frequency in Hz over the voiced 40 ms frames, from the
    /// strongest normalised autocorrelation between 60 and 400 Hz.
    private func medianPitch(_ wave: [Float]) -> Double {
        let size = 960
        var pitches: [Double] = []
        for start in stride(from: 0, to: wave.count - 2 * size, by: size) {
            let frame = Array(wave[start..<start + 2 * size])
            var best = (score: Float(0), lag: 0)
            for lag in 60...400 {
                var cross: Float = 0, a: Float = 0, b: Float = 0
                for i in 0..<size {
                    cross += frame[i] * frame[i + lag]
                    a += frame[i] * frame[i]
                    b += frame[i + lag] * frame[i + lag]
                }
                guard a > 1, b > 1 else { continue }  // quiet
                let score = cross / (a * b).squareRoot()
                // A clear gain only, or a multiple of the period could win.
                if score > best.score + 0.02 { best = (score, lag) }
            }
            if best.score > 0.7 { pitches.append(24_000 / Double(best.lag)) }
        }
        return pitches.isEmpty ? 0 : pitches.sorted()[pitches.count / 2]
    }

    private func assertSpeech(
        _ wave: [Float], _ label: String, line: UInt = #line
    ) {
        XCTAssertGreaterThan(wave.count, 12_000, label, line: line)
        XCTAssertEqual(wave.count % 256, 0, label, line: line)
        XCTAssertTrue(wave.allSatisfy(\.isFinite), label, line: line)
        XCTAssertEqual(wave.map(abs).max() ?? 0, 0.92, accuracy: 1e-4, label, line: line)
    }

    func testEveryVoiceSpeaks() async throws {
        let voices = await (try engine()).voices()
        XCTAssertEqual(voices.count, 74)
        XCTAssertEqual(voices.filter { $0.recommended == true }.count, 6)
        for voice in voices {
            assertSpeech(try await speak("Guten Morgen.", voice: voice.id), voice.id)
        }
    }

    func testEveryEmotionSpeaks() async throws {
        for emotion in ["neutral", "angry", "happy", "sad"] {
            assertSpeech(try await speak("Das ist ja unglaublich!", emotion: emotion), emotion)
        }
    }

    func testVoiceSelectsTheSpeaker() async throws {
        let text = "Heute scheint die Sonne, und wir gehen in den Garten."
        let male = medianPitch(try await speak(text, voice: "m10"))
        let female = medianPitch(try await speak(text, voice: "f01"))
        print("median pitch: m10 \(male) Hz, f01 \(female) Hz")
        XCTAssertTrue((70..<140).contains(male), "\(male)")
        XCTAssertTrue((170..<280).contains(female), "\(female)")
    }

    func testEmotionAndStrengthReachTheModel() async throws {
        let text = "Heute scheint die Sonne, und wir gehen in den Garten."
        let neutral = try await speak(text).count
        for emotion in ["angry", "happy", "sad"] {
            let off = try await speak(text, emotion: emotion, strength: 0).count
            let full = try await speak(text, emotion: emotion).count
            print("samples: neutral \(neutral), \(emotion) at 0: \(off), at 1: \(full)")
            XCTAssertEqual(off, neutral, emotion)
            XCTAssertNotEqual(full, neutral, emotion)
        }
    }

    func testMonthsWithUnusualLettersAreSpoken() async throws {
        for text in ["Am 3. Auguſt 2024 kam er.", "Am 3. Aprıl 2024 kam er.", "AM 3. APRİL 2024 KAM ER."] {
            assertSpeech(try await speak(text), text)
        }
    }

    func testSpeedChangesTheDuration() async throws {
        let text = "Heute scheint die Sonne, und wir gehen in den Garten."
        let normal = try await speak(text).count
        let slow = try await speak(text, speed: 0.5).count
        let fast = try await speak(text, speed: 2).count
        XCTAssertGreaterThan(Double(slow), Double(normal) * 1.5)
        XCTAssertLessThan(Double(fast), Double(normal) * 0.7)
    }

    /// 99 characters that need several passes: too many tokens at normal speed, and
    /// halves with too many frames at half speed.
    func testNumbersExpandingPastTheTokenLimit() async throws {
        _ = try await engine()
        let text = Array(repeating: "987654321", count: 10).joined(separator: " ")
        XCTAssertLessThanOrEqual(text.count, 200)
        let frontend = try Dizione(assetsURL: Self.assets.appendingPathComponent("dizione"))
        XCTAssertGreaterThan(try frontend.phonemize(text).ids.count, 480)

        let normal = try await speak(text)
        let slow = try await speak(text, speed: 0.5)
        assertSpeech(normal, "speed 1")
        assertSpeech(slow, "speed 0.5")
        XCTAssertGreaterThan(Double(slow.count), Double(normal.count) * 1.5)
        XCTAssertGreaterThan(normal.count, 3000 * 256)
    }

    func testUnpronounceableTextThrows() async throws {
        _ = try await engine()
        for text in ["", "***", "… ?!"] {
            do {
                _ = try await speak(text)
                XCTFail("no error for \(text)")
            } catch {
                XCTAssertTrue(error is NothingToPronounceError, "\(error)")
            }
        }
    }

    func testLongGermanTextStreamsCompletely() async throws {
        await EngineWrapper.shared.register(try await engine())
        let sentence = "Am Morgen lief der alte Fischer zum Hafen, und der Wind trug den Geruch "
            + "von Salz und Teer über die leeren Straßen. "
        let text = String(String(repeating: sentence, count: 20).prefix(2000))
        XCTAssertEqual(text.count, 2000)

        let data = try await TestServer.withServer { port in
            var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/tts/stream")!)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(
                ["model": "kartoffel-nano", "text": text])
            request.timeoutInterval = 300
            let (data, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return data
        }

        func u32(_ offset: Int) -> Int {
            data[offset..<offset + 4].reduce(0) { $0 << 8 | Int($1) }
        }
        XCTAssertEqual(data.prefix(4), Data("FKST".utf8))
        XCTAssertEqual(u32(4), 24_000)
        let announced = u32(8)
        XCTAssertGreaterThanOrEqual(announced, 10)
        var offset = 16
        var received = 0
        while offset < data.count {
            XCTAssertEqual(u32(offset), received)
            let length = u32(offset + 4)
            XCTAssertGreaterThan(length, 0)
            offset += 8 + length
            received += 1
        }
        XCTAssertEqual(offset, data.count)
        XCTAssertEqual(received, announced)
    }
}
