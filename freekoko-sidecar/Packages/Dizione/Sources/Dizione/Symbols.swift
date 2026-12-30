/// The model's fixed symbol inventory. An id is an index into `all`; the order must never change.
///
/// Symbols are keyed by their Unicode scalars: the nasal vowels carry a combining tilde
/// (U+0303), and `String` equality would also accept canonically equivalent spellings.
public enum Symbols {
    public static let pad = 0
    public static let bos = 1
    public static let eos = 2
    public static let space = 3
    public static let unknown = 4

    static let punctuation = [",", ".", "?", "!", ";", ":", "\"", "'", "(", ")", "—", "…"]
    static let consonants = [
        "p", "b", "t", "d", "k", "\u{261}",
        "f", "v", "s", "z", "ʃ", "ʒ", "\u{E7}", "x", "h",
        "pf", "ts", "tʃ", "dʒ",
        "m", "n", "ŋ",
        "l", "ʁ", "j", "w",
    ]
    static let vowels = [
        "a", "ɛ", "ɪ", "ɔ", "ʊ", "ʏ", "œ",
        "aː", "eː", "ɛː", "iː", "oː", "uː", "yː", "øː",
        "e", "i", "o", "u", "y", "ø",
        "ə", "ɐ",
        "aɪ", "aʊ", "ɔɪ",
        "ɑ\u{303}", "ɛ\u{303}", "ɔ\u{303}", "œ\u{303}",
    ]

    public static let all = ["<pad>", "<bos>", "<eos>", "<sp>", "<unk>"] + punctuation + consonants + vowels

    /// Ids of the marks that end a clause: the places to split a sequence that is too long for the model.
    public static let punctuationIDs = 5..<17
    static let phoneIDs = 17..<73
    static let vowelIDs = 43..<73

    private static let ids = Dictionary(
        uniqueKeysWithValues: all.enumerated().map { (Array($1.unicodeScalars), $0) })

    public static func id(of symbol: some StringProtocol) -> Int? {
        ids[Array(symbol.unicodeScalars)]
    }
}
