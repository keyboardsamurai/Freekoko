//
//  Kokoro-tts-lib
//
#if canImport(MisakiSwift)

import Foundation
import MisakiSwift
import MLXUtilsLibrary

/// A G2P processor that uses the MisakiSwift library for English phonemization.
/// Requires the MisakiSwift framework to be available at compile time.
final class MisakiG2PProcessor : G2PProcessor {
  /// The underlying MisakiSwift English G2P engine instance.
  /// This property is initialized when `setLanguage(_:)` is called and remains
  /// `nil` until the processor is properly configured.
  var misaki: EnglishG2P?
  /// freekoko patch: one engine per variant, so alternating voices do not reload dictionaries
  private var engines: [Bool: EnglishG2P] = [:]
  
  /// Configures the processor for the specified language.
  /// - Parameter language: The target language for phonemization. Only `.enUS` and `.enGB` are supported.
  /// - Throws: `G2PProcessorError.unsupportedLanguage` if the language is not English (US or GB).
  func setLanguage(_ language: Language) throws {
    guard language == .enUS || language == .enGB else {
      throw G2PProcessorError.unsupportedLanguage
    }
    let british = language == .enGB
    let engine = engines[british] ?? EnglishG2P(british: british)
    engines[british] = engine
    misaki = engine
  }
  
  /// Converts input text to phonetic representation.
  /// - Parameter input: The text string to be converted to phonemes.
  /// - Returns: A phonetic string representation of the input text and arrays of tokens.
  /// - Throws: `G2PProcessorError.processorNotInitialized` if `setLanguage(_:)` has not been called.
  func process(input: String) throws -> (String, [MToken]?) {
    guard let misaki else { throw G2PProcessorError.processorNotInitialized }
    return misaki.phonemize(text: input)
  }
}

#endif
