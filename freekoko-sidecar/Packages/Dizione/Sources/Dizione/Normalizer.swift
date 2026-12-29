import Foundation

/// German text to spoken words and punctuation. Port of `normalize.py`.
///
/// The output is what the model was trained on, including the mistakes of the reference. Do not correct them.
struct Normalizer: Sendable {
    /// The reference fails with a `KeyError` on month names spelled with `ſ`, `ı` or `İ`.
    struct UnknownMonth: Error, Equatable {
        var name: String
    }

    struct Token: Hashable, Sendable {
        /// Lower case if `isSpelled`; otherwise the case is significant for `Tables.caseLexicon`.
        var text: String
        /// Read letter by letter.
        var isSpelled = false
    }

    enum Clause: Hashable, Sendable {
        /// One of `Symbols.punctuation`.
        case punctuation(String)
        case tokens([Token])
    }

    /// Limits far above any real text, so that hostile input takes linear time. See "Input limits" in the README.
    static let maxCombiningMarks = 30
    static let maxNumberDigits = 1000
    static let maxWordLetters = 250

    private let tables: Tables
    private let isWord: @Sendable (String) -> Bool
    private let domain: PythonRegex
    private let unit: PythonRegex

    /// `isWord` gets a lower-case word and tells whether exceptions, lexicon or function words contain it.
    init(tables: Tables, isWord: @escaping @Sendable (String) -> Bool) {
        self.tables = tables
        self.isWord = isWord
        domain = PythonRegex(
            // The second alternative skips a hyphenated run without an ending, which could not match further right
            // either. Without it every part of the run would be a new start.
            #"\b(?:([A-Za-zÄÖÜäöüß0-9_-]+)\.("# + Self.alternatives(tables.endings.keys)
                + #")\b|[A-Za-zÄÖÜäöüß0-9_]*-[A-Za-zÄÖÜäöüß0-9_-]*)"#,
            ignoreCase: true)
        unit = PythonRegex(
            "(-)?" + Self.numberStart + Self.number + #"(?:,(\d++))?\s*("#
                + Self.alternatives(Set(tables.units.keys).union(tables.exactUnits.keys))
                + ")(?![A-Za-zÄÖÜäöüß0-9/])",
            ignoreCase: true)
    }

    // MARK: Text

    /// The passes run in the order of the reference; each one sees the output of those before it.
    func normalize(_ input: String) throws(UnknownMonth) -> String {
        var scalars = String.UnicodeScalarView()
        for scalar in Self.limitingMarks(input).precomposedStringWithCanonicalMapping.unicodeScalars
        where scalar != "\u{AD}" {
            scalars.append(Self.characters[scalar] ?? scalar)
        }
        var text = String(Self.spellingLongNumbers(scalars)) as NSString

        for (pattern, replacement) in Self.cleanup { pattern.replace(in: &text) { _ in replacement } }
        domain.replace(in: &text, with: replaceDomain)
        // Every remaining pass but the abbreviations needs a digit.
        let hasDigit = text.rangeOfCharacter(from: .decimalDigits).location != NSNotFound
        if hasDigit {
            Self.numericDate.replace(in: &text, with: replaceNumericDate)
            do {
                try Self.namedDate.replace(in: &text, with: replaceNamedDate)
            } catch {
                throw error as! UnknownMonth
            }
            Self.timeWithUhr.replace(in: &text, with: replaceTime)
            Self.time.replace(in: &text, with: replaceTime)
            Self.amountCurrency.replace(in: &text) { currency($0[3]!, amount: $0[1]!, cents: $0[2]) }
            Self.currencyAmount.replace(in: &text) { currency($0[1]!, amount: $0[2]!, cents: $0[3]) }
            for (pattern, replacement) in Self.fractions { pattern.replace(in: &text) { _ in replacement } }
            Self.percentage.replace(in: &text) { match in
                let number = match[3].map { GermanNumbers.decimal(match[2]!, $0) }
                    ?? GermanNumbers.cardinal(match[2]!, beforeNoun: true)
                return minus(match[1]) + number + " Prozent"
            }
            unit.replace(in: &text, with: replaceUnit)
        }
        Self.abbreviation.replace(in: &text) { tables.abbreviations[$0[1]!.lowercased()] }
        if hasDigit {
            Self.range.replace(in: &text) { match in
                [match[1]!, match[2]!].map { year($0, in: 1900...2099) }.joined(separator: " bis ")
            }
            Self.ordinal.replace(in: &text, with: replaceOrdinal)
            Self.yearAfterWord.replace(in: &text) { "\($0[1]!) \(GermanNumbers.year(GermanNumbers.integer($0[2]!)))" }
            Self.thousands.replace(in: &text) { GermanNumbers.cardinal($0[0]!) }
            Self.decimal.replace(in: &text) { minus($0[1]) + GermanNumbers.decimal($0[2]!, $0[3]!) }
            Self.integer.replace(in: &text) { minus($0[1]) + year($0[2]!, in: 1900...1999) }
        }

        scalars = String.UnicodeScalarView()
        for scalar in (text as String).unicodeScalars {
            if let word = Self.symbolWords[scalar] {
                // One by one: `append(contentsOf:)` copies the whole string each time.
                for scalar in " \(word) ".unicodeScalars { scalars.append(scalar) }
            } else {
                scalars.append(scalar)
            }
        }
        return scalars.split(whereSeparator: Self.isSpace).map { String($0) }.joined(separator: " ")
    }

    /// Drops the combining marks after the 30th in a row: composing them takes quadratic time.
    private static func limitingMarks(_ text: String) -> String {
        var marks = 0
        var scalars = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            marks = scalar.properties.canonicalCombiningClass == .notReordered ? 0 : marks + 1
            if marks <= maxCombiningMarks { scalars.append(scalar) }
        }
        return String(scalars)
    }

    /// Replaces each number of more than 1,000 digits, with or without dots between them, by the names of its digits.
    private static func spellingLongNumbers(_ text: String.UnicodeScalarView) -> String.UnicodeScalarView {
        func isDigit(_ scalar: Unicode.Scalar) -> Bool { scalar.properties.numericType == .decimal }
        var output = String.UnicodeScalarView()
        var index = text.startIndex
        while index < text.endIndex {
            let start = index
            var digits = 0
            var end = index  // after the last digit
            while index < text.endIndex, isDigit(text[index]) || (text[index] == "." && end == index && digits > 0) {
                let isDot = text[index] == "."
                index = text.index(after: index)
                if !isDot { (digits, end) = (digits + 1, index) }
            }
            if digits > maxNumberDigits {
                for digit in GermanNumbers.digits(String(text[start..<end])) {
                    for scalar in " \(GermanNumbers.ones[digit])".unicodeScalars { output.append(scalar) }
                }
                output.append(" ")
            } else {
                for scalar in text[start..<end] { output.append(scalar) }
            }
            index = end
            if digits == 0 {
                output.append(text[index])
                index = text.index(after: index)
            }
        }
        return output
    }

    private func replaceDomain(_ match: PythonRegex.Match) -> String? {
        guard let ending = match[2]?.lowercased() else { return nil }
        let spoken = tables.endings[ending] == "word"
            ? ending : ending.uppercased().unicodeScalars.map { String($0) }.joined(separator: " ")
        return "\(match[1]!) punkt \(spoken)"
    }

    private func replaceNumericDate(_ match: PythonRegex.Match) -> String? {
        let day = GermanNumbers.integer(match[2]!)
        let month = GermanNumbers.integer(match[3]!)
        guard 1...31 ~= day, 1...12 ~= month else { return nil }
        let before = match[1] ?? ""
        // Unlike in the other two passes, an article does not change the ending.
        let ending = ordinalEnding(after: before) == "en" ? "en" : "er"
        let year = GermanNumbers.year(GermanNumbers.integer(match[4]!))
        return "\(before)\(GermanNumbers.ordinal(day, ending: ending)) \(Self.months[month - 1]) \(year)"
    }

    private func replaceNamedDate(_ match: PythonRegex.Match) throws -> String? {
        let day = GermanNumbers.integer(match[2]!)
        guard 1...31 ~= day else { return nil }
        guard let month = Self.monthNames[match[3]!.lowercased()] else { throw UnknownMonth(name: match[3]!) }
        let before = match[1] ?? ""
        let year = match[4].map { " " + GermanNumbers.year(GermanNumbers.integer($0)) } ?? ""
        return "\(before)\(GermanNumbers.ordinal(day, ending: ordinalEnding(after: before))) \(month)\(year)"
    }

    private func replaceTime(_ match: PythonRegex.Match) -> String? {
        let hour = GermanNumbers.integer(match[1]!)
        let minute = GermanNumbers.integer(match[2]!)
        guard hour <= 24 else { return nil }
        return GermanNumbers.cardinal(hour, beforeNoun: true) + " Uhr"
            + (minute == 0 ? "" : " " + GermanNumbers.cardinal(minute))
    }

    private func currency(_ symbol: String, amount: String, cents: String?) -> String {
        let main = GermanNumbers.cardinal(amount, beforeNoun: true) + " " + Self.currencies[symbol]!
        var hundredths = GermanNumbers.digits(cents ?? "")
        if hundredths.count == 1 { hundredths.append(0) }
        let value = hundredths.reduce(0) { $0 * 10 + $1 }
        return value == 0 ? main : main + " " + GermanNumbers.cardinal(value)
    }

    private func replaceUnit(_ match: PythonRegex.Match) -> String? {
        guard let unit = tables.exactUnits[match[4]!] ?? tables.units[match[4]!.lowercased()] else { return nil }
        if let fraction = match[3] {
            return minus(match[1]) + GermanNumbers.decimal(match[2]!, fraction) + " " + unit.plural
        }
        let feminine = ["Minute", "Stunde", "Sekunde", "Millisekunde", "Kilowattstunde"].contains(unit.singular)
        let number = GermanNumbers.cardinal(match[2]!, feminine: feminine, beforeNoun: true)
        let isOne = GermanNumbers.digits(match[2]!).drop { $0 == 0 } == [1]
        return minus(match[1]) + number + " " + (isOne ? unit.singular : unit.plural)
    }

    private func replaceOrdinal(_ match: PythonRegex.Match) -> String? {
        let number = GermanNumbers.integer(match[2]!)
        guard number > 0 else { return nil }
        let before = match[1] ?? ""
        return before + GermanNumbers.ordinal(number, ending: ordinalEnding(after: before))
    }

    private func ordinalEnding(after word: String) -> String {
        switch String(word.unicodeScalars.prefix { !Self.isSpace($0) }).lowercased() {
        case "am", "zum", "vom", "im", "seit", "ab", "den", "dem", "des", "einem", "einen": "en"
        case "der", "die", "das", "eine": "e"
        default: "er"
        }
    }

    private func minus(_ sign: String?) -> String { sign == nil ? "" : "minus " }

    private func year(_ digits: String, in years: ClosedRange<Int>) -> String {
        // Longer numbers may have leading zeros or not fit into an Int.
        let value = GermanNumbers.digits(digits).drop { $0 == 0 }
        if value.count == 4 {
            let number = value.reduce(0) { $0 * 10 + $1 }
            if years ~= number { return GermanNumbers.year(number) }
        }
        return GermanNumbers.cardinal(digits)
    }

    // MARK: Clauses

    func clauses(_ text: String) throws(UnknownMonth) -> [Clause] {
        let text = Array(try normalize(text).unicodeScalars)
        var clauses: [Clause] = []
        var tokens: [Token] = []
        func isLetter(_ index: Int) -> Bool { text.indices.contains(index) && Self.isGermanLetter(text[index]) }
        func isAlphabetic(_ index: Int) -> Bool {
            text.indices.contains(index) && Self.isAlphabetic(text[index])
        }

        var index = 0
        while index < text.count {
            let start = index
            index += 1
            if Self.punctuation.contains(text[start]) {
                // An apostrophe between letters is not punctuation. It is dropped if no word contains it.
                if text[start] == "'", isAlphabetic(start - 1), isAlphabetic(start + 1) { continue }
                if !tokens.isEmpty { clauses.append(.tokens(tokens)) }
                tokens = []
                clauses.append(.punctuation(String(text[start])))
            } else if isLetter(start) {
                while isLetter(index) || (index < text.count && "'-".unicodeScalars.contains(text[index]) && isLetter(index + 1)) {
                    index += 1
                }
                tokens += classify(text[start..<index])
            }
        }
        if !tokens.isEmpty { clauses.append(.tokens(tokens)) }
        return clauses
    }

    private func classify(_ scalars: ArraySlice<Unicode.Scalar>) -> [Token] {
        if scalars.count > Self.maxWordLetters, !scalars.contains("-") {
            return stride(from: scalars.startIndex, to: scalars.endIndex, by: Self.maxWordLetters).flatMap {
                classify(scalars[$0..<min($0 + Self.maxWordLetters, scalars.endIndex)])
            }
        }
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        let word = String(view)
        let low = word.lowercased()
        if scalars.contains("-") {
            return isWord(low) ? [Token(text: low)] : scalars.split(separator: "-").flatMap(classify)
        }
        if let replacement = tables.chat[low] {
            if replacement.hasPrefix("*") {
                return [Token(text: replacement.dropFirst().lowercased(), isSpelled: true)]
            }
            return replacement.split(separator: " ").map { Token(text: $0.lowercased()) }
        }
        let spelled = [Token(text: low, isSpelled: true)]
        if scalars.count == 1 { return spelled }
        let isUpper = !scalars.contains { $0.properties.isLowercase }
        if isUpper, Self.initialisms.contains(word) || (scalars.count <= 5 && !isWord(low)) { return spelled }
        let hasVowel = low.unicodeScalars.contains { "aeiouyäöü".unicodeScalars.contains($0) }
        if scalars.count <= 4, !hasVowel, !isWord(low) { return spelled }
        return [Token(text: word)]
    }

    // MARK: Character classes

    /// Python `str.isspace`: `White_Space` plus the four separators U+001C to U+001F.
    static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isWhitespace || 0x1C...0x1F ~= scalar.value
    }

    /// Python `str.isalpha`: general category L.
    private static func isAlphabetic(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: true
        default: false
        }
    }

    private static func isGermanLetter(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar {
        case "A"..."Z", "a"..."z", "Ä", "Ö", "Ü", "ä", "ö", "ü", "ß": true
        default: false
        }
    }

    // MARK: Patterns

    private static let number = #"(\d{1,3}(?:\.\d{3})+|\d++)"#

    /// Before `number` where the pattern can start anywhere: skips the starts inside a number that can only fail
    /// like an earlier one, because they reach the same end. These are all later digits of a run, except the third
    /// from last if thousands follow ("1234.567"), and all later groups of thousands.
    private static let numberStart = #"(?!(?<=\d)(?!\d{3}\.\d{3}))(?!(?<=\d\.)\d{3}(?!\d))"#

    /// Longest first, because the first alternative that matches wins.
    private static func alternatives(_ words: some Sequence<String>) -> String {
        words.sorted { $0.unicodeScalars.count > $1.unicodeScalars.count }
            .map { NSRegularExpression.escapedPattern(for: $0) }.joined(separator: "|")
    }

    private static let cleanup: [(PythonRegex, String)] =
        [
            ("<[^>]{1,40}>", " "),
            // No later pass counts white space, and with at most two in a row none can backtrack over it.
            (#"\s\s+"#, "  "),
            (#"\.\.\.+"#, "…"),
            (#"\s*[-—][-—]+\s*"#, " — "),
            (#"\s+-\s+"#, " — "),
        ].map { (PythonRegex($0), $1) }
        + [
            (#"\bz\.\s*B\."#, "zum Beispiel"),
            (#"\bd\.\s*h\."#, "das heißt"),
            (#"\bu\.\s*a\."#, "unter anderem"),
            (#"\bu\.\s*U\."#, "unter Umständen"),
            (#"\bu\.\s*v\.\s*m\."#, "und vieles mehr"),
            (#"\bi\.\s*d\.\s*R\."#, "in der Regel"),
            (#"\bm\.\s*E\."#, "meines Erachtens"),
            (#"\bo\.\s*ä\."#, "oder ähnlich"),
            (#"\bv\.\s*Chr\."#, "vor Christus"),
            (#"\bn\.\s*Chr\."#, "nach Christus"),
            (#"\bChr\."#, "Christus"),
            (#"\bCo\."#, "Co"),
            (#"https?://(?:www\.)?"#, ""),
            (#"\bwww\."#, "w w w punkt "),
        ].map { (PythonRegex($0, ignoreCase: true), $1) }

    private static let numericDate = PythonRegex(
        #"(\b(?:am|zum|vom|im|seit|ab|den|dem)\s+)?([1-3]?\d)\.([01]?\d)\.(\d{4})\b"#, ignoreCase: true)
    private static let namedDate = PythonRegex(
        #"(\b(?:am|zum|vom|im|seit|ab|den|dem|der|die|das)\s+)?([1-3]?\d)\.\s*("# + alternatives(monthNames.keys)
            + #")\.?(?:\s+((?:1\d|20)\d{2}))?\b"#,
        ignoreCase: true)
    // "[.:]" and not "[:.]" as in the reference, because "[:" can open a POSIX class here.
    private static let timeWithUhr = PythonRegex(#"\b([0-2]?\d)[.:]([0-5]\d)\s*Uhr\b"#)
    private static let time = PythonRegex(#"\b([0-2]?\d):([0-5]\d)\b"#)
    private static let amountCurrency = PythonRegex(
        numberStart + number + #"(?:,(\d{1,2}))?\s*(€|\$|£|¥|\b(?:EUR|USD|GBP|CHF|JPY)\b)"#)
    private static let currencyAmount = PythonRegex(#"(€|\$|£|¥)\s*"# + number + #"(?:,(\d{1,2}))?\b"#)
    private static let fractions = [
        ("1/2", "ein halb"), ("1/3", "ein drittel"), ("2/3", "zwei drittel"),
        ("1/4", "ein viertel"), ("3/4", "drei viertel"),
    ].map { (PythonRegex(#"(?<!\d)\#($0)(?!\d)"#), $1) }
    private static let percentage = PythonRegex(
        "(-)?" + numberStart + number + #"(?:,(\d++))?\s*%"#)
    private static let abbreviation = PythonRegex(
        #"\b([A-Za-zÄÖÜäöüß]{2,5})\.(?=\s+[A-Za-zÄÖÜäöüß0-9]|\s*[,;:!?\)]|$)"#)
    private static let range = PythonRegex(#"\b(\d{1,4})\s*[-—]\s*(\d{1,4})\b"#)
    private static let ordinal = PythonRegex(
        #"(\b(?:am|zum|vom|im|seit|ab|den|dem|des|der|die|das|einem|einen|eine|ein)\s+)?(\d{1,3})\.(?=\s+[A-Za-zÄÖÜäöüß])"#,
        ignoreCase: true)
    private static let yearAfterWord = PythonRegex(
        #"\b(Jahr|Jahre|Jahren|seit|bis|ab|um|zwischen|nach|vor|Ende|Anfang|Mitte)\s+((?:1[1-9]|20)\d{2})\b"#,
        ignoreCase: true)
    private static let thousands = PythonRegex(#"\b\d{1,3}(?:\.\d{3})+\b"#)
    private static let decimal = PythonRegex(#"(-)?(?<!\d)(\d++),(\d++)\b"#)
    private static let integer = PythonRegex(#"(?<!\w)(-)?(\d++)\b"#)

    // MARK: Word lists

    private static let punctuation = Set(Symbols.punctuation.flatMap(\.unicodeScalars))

    private static let characters: [Unicode.Scalar: Unicode.Scalar] = [
        "‘": "'", "’": "'", "‚": "'", "‛": "'", "`": "'", "´": "'",
        "“": "\"", "”": "\"", "„": "\"", "‟": "\"", "«": "\"", "»": "\"",
        "–": "—", "―": "—", "[": "(", "{": "(", "]": ")", "}": ")",
        "\u{A0}": " ", "\u{202F}": " ", "\u{2009}": " ",
    ]

    private static let months = [
        "Januar", "Februar", "März", "April", "Mai", "Juni",
        "Juli", "August", "September", "Oktober", "November", "Dezember",
    ]
    private static let monthNames = Dictionary(
        uniqueKeysWithValues: months.map { ($0.lowercased(), $0) } + [
            ("jan", "Januar"), ("feb", "Februar"), ("mär", "März"), ("apr", "April"), ("jun", "Juni"),
            ("jul", "Juli"), ("aug", "August"), ("sep", "September"), ("sept", "September"), ("okt", "Oktober"),
            ("nov", "November"), ("dez", "Dezember"),
        ])

    private static let currencies = [
        "€": "Euro", "EUR": "Euro", "$": "Dollar", "USD": "Dollar", "£": "Pfund", "GBP": "Pfund",
        "CHF": "Schweizer Franken", "¥": "Yen", "JPY": "Yen",
    ]

    private static let symbolWords: [Unicode.Scalar: String] = [
        "&": "und", "+": "plus", "=": "gleich", "%": "Prozent", "×": "mal", "÷": "geteilt durch",
        "±": "plus minus", "©": "Copyright", "§": "Paragraph", "°": "Grad", "≥": "größer gleich",
        "≤": "kleiner gleich", "≠": "ungleich", "≈": "ungefähr", "∞": "unendlich", "€": "Euro",
        "$": "Dollar", "£": "Pfund", "@": "ät",
    ]

    private static let initialisms = Set(
        """
        ARD ZDF NDR WDR SWR MDR BR HR RBB SR ORF SRF SPD CDU CSU FDP AFD BSW EU USA UN UNO WHO EZB IWF \
        BKA BND LKA BGH BGB STGB DSGVO GMBH AG KG OHG UG PKW LKW ICE DB ADAC TÜV DEKRA IHK DAX BIP MWST \
        KI AI IT PC CPU GPU RAM SSD HDD USB HDMI PDF URL HTTP HTTPS HTML CSS API SDK CLI LLM NLP TTS ASR \
        GPS SMS MMS PIN TAN IBAN BIC NFC QR LED LCD OLED TV HD UHD DVD CD LP DJ VIP FAQ DIY DNA RNA HIV \
        SCP RPG FPS NPC PVP CEO CTO CFO COO PR NRW DDR BRD NS SS SA RAF CIA FBI NSA NASA ESA
        """.split(separator: " ").map { String($0) })
}
