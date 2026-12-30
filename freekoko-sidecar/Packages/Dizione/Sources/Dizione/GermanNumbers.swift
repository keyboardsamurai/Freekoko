/// German number words, built from decimal digits. Port of `normalize.py:114-195`.
enum GermanNumbers {
    static let ones = [
        "null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun",
        "zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn",
    ]
    private static let tens = [
        "", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig",
    ]
    private static let ordinals = [
        "", "erst", "zweit", "dritt", "viert", "fünft", "sechst", "siebt", "acht", "neunt", "zehnt", "elft", "zwölft",
        "dreizehnt", "vierzehnt", "fünfzehnt", "sechzehnt", "siebzehnt", "achtzehnt", "neunzehnt",
    ]

    /// Values of the decimal digits of any script; everything else, such as thousands dots, is skipped.
    static func digits(_ text: String) -> [Int] {
        text.unicodeScalars.compactMap {
            $0.properties.numericType == .decimal ? $0.properties.numericValue.map { Int($0) } : nil
        }
    }

    /// For matches of at most 18 digits.
    static func integer(_ text: String) -> Int { digits(text).reduce(0) { $0 * 10 + $1 } }

    /// A number of any length. From 10^12 upwards the digits are read one by one.
    static func cardinal(_ text: String, feminine: Bool = false, beforeNoun: Bool = false) -> String {
        let digits = digits(text).drop { $0 == 0 }
        guard digits.count <= 12 else { return digits.map { ones[$0] }.joined(separator: " ") }
        return cardinal(digits.reduce(0) { $0 * 10 + $1 }, feminine: feminine, beforeNoun: beforeNoun)
    }

    /// `n` must be in 0 ..< 10^12.
    static func cardinal(_ n: Int, feminine: Bool = false, beforeNoun: Bool = false) -> String {
        func joined(_ head: String, _ rest: Int, separator: String = "") -> String {
            rest == 0 ? head : head + separator + cardinal(rest, feminine: feminine, beforeNoun: beforeNoun)
        }
        switch n {
        case 1:
            return feminine ? "eine" : beforeNoun ? "ein" : "eins"
        case ..<20:
            return ones[n]
        case ..<100:
            let (ten, one) = (tens[n / 10], n % 10)
            return one == 0 ? ten : (one == 1 ? "ein" : ones[one]) + "und" + ten
        case ..<1000:
            return joined((n < 200 ? "ein" : ones[n / 100]) + "hundert", n % 100)
        case ..<1_000_000:
            return joined(cardinal(n / 1000, beforeNoun: true) + "tausend", n % 1000)
        case ..<1_000_000_000:
            let count = n / 1_000_000
            let head = count == 1 ? "eine Million" : cardinal(count, beforeNoun: true) + " Millionen"
            return joined(head, n % 1_000_000, separator: " ")
        default:
            let count = n / 1_000_000_000
            let head = count == 1 ? "eine Milliarde" : cardinal(count, beforeNoun: true) + " Milliarden"
            return joined(head, n % 1_000_000_000, separator: " ")
        }
    }

    /// 1984 is "neunzehnhundertvierundachtzig", 2024 is "zweitausendvierundzwanzig".
    static func year(_ n: Int) -> String {
        guard 1100...1999 ~= n else { return cardinal(n) }
        return cardinal(n / 100) + "hundert" + (n % 100 == 0 ? "" : cardinal(n % 100))
    }

    /// `n` must be in 1 ..< 10^12.
    static func ordinal(_ n: Int, ending: String) -> String {
        let rest = n % 100
        if 1..<20 ~= rest { return (n == rest ? "" : cardinal(n - rest)) + ordinals[rest] + ending }
        return cardinal(n) + "st" + ending
    }

    static func decimal(_ integer: String, _ fraction: String) -> String {
        // Only an ASCII zero counts as a leading zero in the reference.
        let asNumber = fraction.unicodeScalars.count <= 2 && fraction.unicodeScalars.first != "0"
        let tail = asNumber ? cardinal(fraction) : digits(fraction).map { ones[$0] }.joined(separator: " ")
        return "\(cardinal(integer)) Komma \(tail)"
    }
}
