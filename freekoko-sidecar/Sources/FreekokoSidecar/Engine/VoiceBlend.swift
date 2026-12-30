// Engine/VoiceBlend.swift
//
// Voice expressions such as "af_heart*0.6 + am_adam*0.4".

import Foundation

/// A parsed voice expression: `id(*w)?(+id(*w)?)*` with optional spaces.
///
/// `canonical` is what gets synthesised and reported: ids in request order,
/// weights as shares of 1 with up to six decimals and no trailing zeros
/// ("af_heart*0.6+am_adam*0.4"). A single term is just its id. Parsing a
/// canonical form gives the same canonical form.
struct VoiceBlend: Equatable, Sendable {

    struct Term: Equatable, Sendable {
        let id: String
        /// Share of the blend in millionths, at least 1. All terms add up to exactly 1,000,000.
        fileprivate(set) var millionths: Int

        var weight: Float { Float(millionths) / 1_000_000 }
    }

    struct SyntaxError: LocalizedError, Equatable {
        let message: String
        var errorDescription: String? { message }
    }

    static let maxTerms = 4
    static let maxLength = 200

    /// The first term decides the language.
    let terms: [Term]

    static func isExpression(_ voice: String) -> Bool {
        voice.contains { $0 == "+" || $0 == "*" }
    }

    init(_ expression: String) throws(SyntaxError) {
        let parts = expression.split(separator: "+", omittingEmptySubsequences: false)
        guard parts.count <= Self.maxTerms else {
            throw SyntaxError(message: "A voice blend has at most \(Self.maxTerms) voices.")
        }

        var parsed: [(id: String, weight: Double)] = []
        for part in parts {
            let factors = part.split(separator: "*", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }
            guard factors.count <= 2, !factors[0].isEmpty else {
                throw SyntaxError(message: "A voice blend looks like 'af_heart*0.6+am_adam*0.4'.")
            }
            var weight = 1.0
            if factors.count == 2 {
                // The pattern keeps out signs, exponents, "nan" and "inf", which Double accepts.
                guard factors[1].wholeMatch(of: /[0-9]+(\.[0-9]+)?/) != nil,
                      let value = Double(factors[1]), value > 0, value <= 100
                else {
                    throw SyntaxError(
                        message: "The weight of '\(factors[0])' must be a decimal above 0 and at most 100."
                    )
                }
                weight = value
            }
            guard !parsed.contains(where: { $0.id == factors[0] }) else {
                throw SyntaxError(message: "Voice '\(factors[0])' appears twice in the blend.")
            }
            parsed.append((factors[0], weight))
        }

        let sum = parsed.reduce(0) { $0 + $1.weight }
        var terms = parsed.map {
            Term(id: $0.id, millionths: max(1, Int(($0.weight / sum * 1_000_000).rounded())))
        }
        // The heaviest term absorbs the rounding, so the shares add up exactly.
        let excess = terms.reduce(-1_000_000) { $0 + $1.millionths }
        let heaviest = terms.indices.max { terms[$0].millionths < terms[$1].millionths }!
        terms[heaviest].millionths -= excess
        self.terms = terms
    }

    var canonical: String {
        guard terms.count > 1 else { return terms[0].id }
        return terms.map { term in
            // More than one term, so every share is below 1.
            var decimals = String(String(1_000_000 + term.millionths).dropFirst())
            while decimals.last == "0" { decimals.removeLast() }
            return "\(term.id)*0.\(decimals)"
        }.joined(separator: "+")
    }

    /// The voice check of an engine that can blend. An exact id wins over parsing.
    static func check(_ voice: String, loaded: [EngineVoice]) -> VoiceCheck {
        if loaded.contains(where: { $0.id == voice }) { return .accepted(voice) }
        guard isExpression(voice) else { return .unknown(voice) }
        guard voice.utf16.count <= maxLength else {
            return .invalid("A voice blend has at most \(maxLength) characters.")
        }
        do {
            let blend = try VoiceBlend(voice)
            for term in blend.terms {
                guard let match = loaded.first(where: { $0.id == term.id }) else {
                    return .unknown(term.id)
                }
                if blend.terms.count > 1, !match.blendable {
                    return .invalid("Voice '\(term.id)' cannot be blended.")
                }
            }
            return .accepted(blend.canonical)
        } catch {
            return .invalid(error.message)
        }
    }
}
