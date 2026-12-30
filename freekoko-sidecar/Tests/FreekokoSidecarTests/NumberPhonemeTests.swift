// Tests/FreekokoSidecarTests/NumberPhonemeTests.swift
//
// How the vendored frontend reads numbers and what looks like them. Needs
// FREEKOKO_TEST_RUN_ENGINE=1, because it brings a network for unknown words.

import MisakiSwift
import XCTest

@testable import FreekokoSidecar

final class NumberPhonemeTests: XCTestCase {

    private func check(_ expected: [(text: String, phonemes: String)], british: Bool = false) async throws {
        let status = await EngineState.shared.ensureLoaded()
        try XCTSkipUnless(status.loaded, "Kokoro engine not loaded; set FREEKOKO_TEST_RUN_ENGINE=1.")
        let frontend = EnglishG2P(british: british)
        for (text, phonemes) in expected {
            XCTAssertEqual(frontend.phonemize(text: text).0, phonemes, text)
            XCTAssertEqual(KokoroTTSEngine.speakable(text), text)
        }
    }

    /// These were dropped without a word, or read with a wrong sign and wrong digits.
    func testDecimalsCurrencyAndVersionsAreRead() async throws {
        try await check([
            ("3.14", "θɹˈi pYnt wˈʌn fˈɔɹ"),
            ("0.5", "zˈɪɹO pYnt fˈIv"),
            (".5", "pYnt fˈIv"),
            ("10.5", "tˈɛn pYnt fˈIv"),
            ("1.06", "wˈʌn pYnt zˈɪɹO sˈɪks"),
            ("0.05", "zˈɪɹO pYnt zˈɪɹO fˈIv"),
            ("7.0", "sˈɛvən"),
            ("123.456", "wˈʌn hˈʌndɹəd θɹˈi pYnt fˈɔɹ fˈIv sˈɪks"),
            ("1,234.56", "wˈʌn θˈWzᵊnd tˈu hˈʌndɹəd θˈɜɹTi fˈɔɹ pYnt fˈIv sˈɪks"),
            ("3.14159265358979323846", "θɹˈi pYnt wˈʌn fˈɔɹ wˈʌn fˈIv nˈIn tˈu sˈɪks fˈIv θɹˈi fˈIv ˈAt nˈIn sˈɛvən nˈIn θɹˈi tˈu θɹˈi ˈAt fˈɔɹ sˈɪks"),
            ("It is 1.5 million.", "ˌɪt ɪz wˈʌn pYnt fˈIv mˈɪljᵊn."),
            ("2.5 kg", "tˈu pYnt fˈIv kˈɛɡ"),
            ("99.9%", "nˈIndi nˈIn pYnt nˈIn"),
            ("Section 4.2.", "sˈɛkʃən fˈɔɹ pYnt tˈu."),
            ("$3.50", "θɹˈi pYnt fˈIv"),
            ("$19.95", "nˌIntˈin pYnt nˈIn fˈIv"),
            ("$1,234.56", "wˈʌn θˈWzᵊnd tˈu hˈʌndɹəd θˈɜɹTi fˈɔɹ pYnt fˈIv sˈɪks"),
            ("$1.5 billion", "wˈʌn pYnt fˈIv bˈɪljən"),
            ("£9.99", "nˈIn pYnt nˈIn nˈIn"),
            ("€2.50", "tˈu pYnt fˈIv"),
            ("v2.0", "vˈi tˈu zˈɪɹO"),
            ("version 1.2", "vˈɜɹʒən wˈʌn pYnt tˈu"),
            ("1.2.3", "wˈʌn tˈu θɹˈi"),
            ("v1.2.3", "vˈi wˈʌn tˈu θɹˈi"),
            ("192.168.0.1", "wˈʌn nˈIn tˈu wˈʌn sˈɪks ˈAt zˈɪɹO wˈʌn"),
            ("-1.5", "—wˈʌn pYnt fˈIv"),
            ("It was -10.5 degrees.", "ˌɪt wʌz —tˈɛn pYnt fˈIv dəɡɹˈiz."),
        ])
        try await check([
            ("3.14", "θɹˈiː pYnt wˈʌn fˈɔː"),
            ("1.06", "wˈʌn pYnt zˈɪəɹQ sˈɪks"),
            ("123.456", "wˈʌn hˈʌndɹəd θɹˈiː pYnt fˈɔː fˈIv sˈɪks"),
            ("$3.50", "θɹˈiː pYnt fˈIv"),
        ], british: true)
    }

    /// As they were before decimals were repaired.
    func testAbbreviationsAndWholeNumbersKeepTheirReading() async throws {
        try await check([
            ("-5", "—fˈIv"),
            ("$5", "fˈIv dˈɑləɹz"),
            ("1,000", "wˈʌn θˈWzᵊnd"),
            ("2024", "twˈɛnti fˈɔɹ"),
            ("42", "fˈɔɹTi tˈu"),
            ("Chapter 3.", "ʧˈæptəɹ θɹˈi."),
            ("The U.S. economy", "ðə jˌuˈɛs ikˈɑnəmi"),
            ("U.S.A.", "jˌuˌɛsˈA."),
            ("e.g. this", "ˌiʤˈi ðɪs"),
            ("i.e. that", "ˌIˈi ðæt"),
            ("at 5 p.m. today", "æt fˈIv pˌiˈɛm tədˈA"),
            ("Ph.D. thesis", "pˌiˌAʧdˈi θˈisɪs"),
            ("J.R.R. Tolkien", "ʤˌAˌɑɹˈɑɹ. tˈOkiən"),
            ("No. 5", "nˈO. fˈIv"),
        ])
    }
}
