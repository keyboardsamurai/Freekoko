import Foundation

/// German text to the token ids and stress marks of the acoustic model.
///
/// Create one and keep it: `init` loads the tables and compiles the patterns. It is immutable, so any
/// number of tasks can use it at the same time.
public final class Dizione: Sendable {
    public enum PhonemizeError: Error, Equatable {
        /// The text is empty or only white space.
        case emptyText
        /// The text holds nothing but punctuation and characters that have no sound in German.
        case nothingToPronounce
        /// A date with a month spelled in letters like `ſ` or `ı`, on which the reference fails too.
        case unknownMonth(String)
    }

    private let phonemizer: Phonemizer

    /// `assetsURL` is the directory that holds `built/` and `data/`.
    public init(assetsURL: URL) throws {
        phonemizer = try Phonemizer(directory: assetsURL)
        _ = try phonemizer.normalizer.normalize("1")  // compiles the static patterns
    }

    /// `ids` index `Symbols.all` and are framed by `Symbols.bos` and `Symbols.eos`. `stress` runs parallel:
    /// 0 none, 1 primary, 2 secondary. The length is not limited; see `Symbols.punctuationIDs` for splitting.
    public func phonemize(_ text: String) throws(PhonemizeError) -> (ids: [Int64], stress: [Int64]) {
        guard !text.unicodeScalars.allSatisfy(Normalizer.isSpace) else { throw .emptyText }
        let clauses: [Normalizer.Clause]
        do {
            clauses = try phonemizer.normalizer.clauses(text)
        } catch {
            throw .unknownMonth(error.name)
        }

        var tokens = [Phone(id: Symbols.bos)]
        for clause in clauses {
            switch clause {
            case .punctuation(let mark):
                let id = Symbols.id(of: mark)!
                if tokens.last?.id != id { tokens.append(Phone(id: id)) }
            case .tokens(let run):
                for word in phonemizer.words(run) {
                    if Symbols.phoneIDs.contains(tokens.last!.id) { tokens.append(Phone(id: Symbols.space)) }
                    tokens += word
                }
            }
        }
        guard tokens.contains(where: { Symbols.phoneIDs.contains($0.id) }) else { throw .nothingToPronounce }
        tokens.append(Phone(id: Symbols.eos))
        return (tokens.map { Int64($0.id) }, tokens.map { Int64($0.stress) })
    }
}
