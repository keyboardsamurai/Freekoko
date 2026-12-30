import Foundation
import PDFKit

enum PDFExtractor {
    static func extract(_ url: URL, limits: Limits) throws -> ExtractedDocument {
        guard let pdf = PDFDocument(url: url) else {
            throw ExtractError(.parseFailed, "not a readable PDF")
        }
        guard !pdf.isLocked else {
            throw ExtractError(.encrypted, "the PDF is password-protected")
        }
        guard pdf.pageCount <= limits.pages else {
            throw ExtractError(.tooLarge, "the PDF has more than \(limits.pages) pages")
        }

        var pages: [[String]] = []
        var length = 0
        for index in 0..<pdf.pageCount {
            let string = autoreleasepool { pdf.page(at: index)?.string ?? "" }
            length += string.utf16.count
            try limits.checkText(length)
            pages.append(string.components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespaces) })
        }
        guard pages.contains(where: { $0.contains { !$0.isEmpty } }) else {
            if pdf.isEncrypted && !pdf.allowsCopying {
                throw ExtractError(.encrypted, "the PDF does not allow text extraction")
            }
            throw ExtractError(.noText, "the PDF has no text layer")
        }
        let offsets = removeRunningLines(&pages)

        let info = pdf.documentAttributes ?? [:]
        let title = (info[PDFDocumentAttribute.titleAttribute] as? String)?.singleLine
        var starts = outlineStarts(pdf, pages: pages)
        if starts.isEmpty { starts = headingStarts(pages) }
        return ExtractedDocument(
            format: "pdf", title: title,
            author: (info[PDFDocumentAttribute.authorAttribute] as? String)?.singleLine,
            language: language(pdf),
            chapters: chapters(
                pages, starts: starts, offsets: offsets,
                fallbackTitle: title ?? url.deletingPathExtension().lastPathComponent))
    }

    // MARK: Page numbers and running headers

    /// Returns the offsets between printed and physical page numbers.
    @discardableResult
    static func removeRunningLines(_ pages: inout [[String]]) -> Set<Int> {
        for index in pages.indices { trimBlank(&pages[index]) }
        let offsets = pageNumberOffsets(pages)
        var numberedTop: Set<Int> = []
        var numberedBottom: Set<Int> = []
        // Two rounds: a header may sit above a second one.
        for _ in 0..<2 {
            // One number per edge: the next one is content.
            for index in pages.indices {
                if !numberedTop.contains(index), isPageNumber(pages[index].first, page: index, offsets) {
                    pages[index].removeFirst()
                    numberedTop.insert(index)
                }
                if !numberedBottom.contains(index), isPageNumber(pages[index].last, page: index, offsets) {
                    pages[index].removeLast()
                    numberedBottom.insert(index)
                }
                trimBlank(&pages[index])
            }
            let filled = pages.count { !$0.isEmpty }
            var repeated: [String: Int] = [:]
            var numbered: [String: [(page: Int, line: String)]] = [:]
            for (index, page) in pages.enumerated() {
                for line in Set([page.first, page.last].compactMap { $0 }) {
                    repeated[line, default: 0] += 1
                    if !isHeading(line), !isHeading(withoutPageNumber(line)), line.contains(where: \.isNumber) {
                        numbered[line.replacing(regex: #"\d+"#, with: "#"), default: []].append((index, line))
                    }
                }
            }
            var running = Set(repeated.filter { $0.value >= 2 && $0.value * 2 >= filled }.keys)
            for lines in numbered.values where lines.count >= 3 && lines.count * 2 >= filled {
                running.formUnion(followingPages(lines))
            }
            for index in pages.indices {
                if let line = pages[index].first, running.contains(line) { pages[index].removeFirst() }
                if let line = pages[index].last, running.contains(line) { pages[index].removeLast() }
                trimBlank(&pages[index])
            }
        }
        return offsets
    }

    /// Of lines that differ only in their numbers, those that count the pages:
    /// "Page 3 of 9", not "Step 3".
    private static func followingPages(_ lines: [(page: Int, line: String)]) -> [String] {
        // One lesson per page counts pages too. A series "Word 1", "Word 2" is
        // headings unless the word says otherwise.
        if lines[0].line.matches(regex: #"^(?!(?i:page|seite|pg|p|s|blatt|folio)\b)\p{L}+\s+0*1[.:]?$"#) { return [] }
        var byOffset: [[Int]: Set<String>] = [:]
        var counts: [[Int]: Int] = [:]
        for (page, line) in lines {
            for (position, number) in line.split(whereSeparator: { !$0.isNumber }).prefix(4).enumerated() {
                guard number.count <= 9, let number = Int(number) else { continue }
                byOffset[[position, number - page], default: []].insert(line)
                counts[[position, number - page], default: 0] += 1
            }
        }
        guard let best = counts.max(by: { $0.value < $1.value }), best.value >= 3, best.value * 2 >= lines.count
        else { return [] }
        return Array(byOffset[best.key] ?? [])
    }

    /// The number in "12" or "- 12 -".
    private static func bareNumber(_ line: String) -> Int? {
        // The length bound keeps the regex from backtracking over a hostile line.
        guard line.utf16.count <= 40,
            line.matches(regex: #"^[\s\p{Pd}|·•\[\]()]*[0-9]{1,9}[\s\p{Pd}|·•\[\]()]*$"#)
        else { return nil }
        return Int(line.filter(\.isNumber))
    }

    /// Bare numbers near an edge that advance with the pages. A header may still
    /// cover the number, hence two lines per edge.
    private static func pageNumberOffsets(_ pages: [[String]]) -> Set<Int> {
        var counts: [Int: Int] = [:]
        for (index, page) in pages.enumerated() {
            let edges = Set([0, 1, page.count - 2, page.count - 1].filter(page.indices.contains))
            for offset in Set(edges.compactMap { bareNumber(page[$0]) }.map({ $0 - index })) {
                counts[offset, default: 0] += 1
            }
        }
        // Offset 1 is the page's own number and needs no second witness.
        return Set(counts.filter { $0.value >= min(3, max(2, pages.count)) }.keys).union([1])
    }

    private static func isPageNumber(_ line: String?, page: Int, _ offsets: Set<Int>) -> Bool {
        line.flatMap(bareNumber).map { offsets.contains($0 - page) } ?? false
    }

    /// Drops blank and ornamental lines ("---") at both ends.
    private static func trimBlank(_ lines: inout [String]) {
        func isBlank(_ line: String?) -> Bool {
            guard let line, line.utf16.count <= 40 else { return false }
            return line.matches(regex: #"^[\s\p{Pd}|·•\[\]()]*$"#)
        }
        lines = Array(lines.drop(while: isBlank))
        while isBlank(lines.last) { lines.removeLast() }
    }

    // MARK: Chapters

    struct Start {
        var page: Int
        var line: Int
        var title: String
        /// Lines of the page that are the title itself.
        var headingLines: Int
    }

    private static func outlineStarts(_ pdf: PDFDocument, pages: [[String]]) -> [Start] {
        guard let root = pdf.outlineRoot else { return [] }
        var entries: [(page: Int, title: String)] = []
        for index in 0..<min(root.numberOfChildren, pages.count * 10) {
            guard let item = root.child(at: index), let title = item.label?.singleLine,
                let page = (item.destination ?? (item.action as? PDFActionGoTo)?.destination)?.page
            else { continue }
            let number = pdf.index(for: page)
            if pages.indices.contains(number) { entries.append((number, title)) }
        }
        var starts: [Start] = []
        // Swift's sort is stable, so entries on one page keep their order.
        for entry in entries.sorted(by: { $0.page < $1.page }) {
            let lines = pages[entry.page]
            let previous = starts.last.flatMap { $0.page == entry.page ? $0 : nil }
            var start = Start(page: entry.page, line: previous?.line ?? 0, title: entry.title, headingLines: 0)
            // A title may start mid-page and may wrap onto a second line.
            let wanted = titleKey(entry.title)
            search: for line in lines.indices.dropFirst(previous.map { $0.line + $0.headingLines } ?? 0) {
                for count in 1...2 where line + count <= lines.count {
                    if titleKey(lines[line..<line + count].joined()) == wanted {
                        start.line = line
                        start.headingLines = count
                        break search
                    }
                }
            }
            starts.append(start)
        }
        return starts
    }

    private static func headingStarts(_ pages: [[String]]) -> [Start] {
        var starts: [Start] = []
        var previousLine: String?
        for (index, page) in pages.enumerated() {
            defer { previousLine = page.last ?? previousLine }
            guard let line = page.first?.singleLine else { continue }
            let bare = withoutPageNumber(line)
            // "Chapter 3" ends in its own number.
            let title = isHeading(line) ? line : bare
            guard isHeading(title) else { continue }
            if let last = starts.last {
                // The same heading again is that chapter's running header.
                if titleKey(last.title) == titleKey(line) || titleKey(last.title) == titleKey(bare) { continue }
                let lastBare = withoutPageNumber(last.title)
                if isHeading(lastBare), titleKey(lastBare) == titleKey(bare) {
                    starts[starts.count - 1].title = lastBare
                    continue
                }
            }
            // "…as shown in / Chapter 4. There we": the sentence goes on. A bare
            // "Chapter 4" and a chapter below its part's title are headings.
            if let previousLine, !endsSentence(previousLine), !isHeading(previousLine),
                title.matches(regex: #"^\S+\s+\S+\s+\S"#) { continue }
            starts.append(Start(page: index, line: 0, title: title, headingLines: 1))
        }
        return starts
    }

    /// "57 The Storm", "The Storm 57" → "The Storm".
    private static func withoutPageNumber(_ line: String) -> String {
        // Longer lines are no headers, and a long run of spaces would backtrack.
        line.utf16.count > 300 ? line : line.replacing(regex: #"^\d+\s+|\s+\d+$"#, with: "")
    }

    private static func endsSentence(_ text: String) -> Bool {
        String(text.suffix(4)).matches(regex: #"[.!?…]["'”“»«’‘)\]]*$"#)
    }

    /// "Chapter 3", "KAPITEL IV: Titel", "Prolog". After the number only
    /// punctuation or a capital may follow, so "Part two of the plan" is prose.
    static func isHeading(_ line: String) -> Bool {
        line.count <= 80 && line.matches(regex: #"^(?=\p{Lu})(?:(?i:chapter|kapitel|part|teil|book|buch)\s+"#
            + #"(?i:\d{1,3}|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve"#
            + #"|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)"#
            + #"|(?i:prologue|prolog|epilogue|epilog|preface|foreword|introduction|afterword"#
            + #"|vorwort|einleitung|nachwort))(?=\s*$|\s*[.:\p{Pd}]|\s+\p{Lu})"#)
    }

    /// Whether a line inside a page is a heading rather than wrapped prose:
    /// "as shown in / Chapter 4." goes on.
    private static func standsAlone(_ line: String, after previous: String) -> Bool {
        // The length first: a hostile page has millions of tiny lines.
        guard (6...300).contains(line.utf16.count), isHeading(line) else { return false }
        return previous.isEmpty || endsSentence(previous) || isHeading(previous)
            || !(line.matches(regex: #"^\S+\s+\S+\s+\S|[.,;]$"#) || previous.matches(regex: #"[-\x{2010}\x{AD},]$"#))
    }

    private static func titleKey(_ title: String) -> String {
        String(title.precomposedStringWithCompatibilityMapping.lowercased().filter { $0.isLetter || $0.isNumber })
    }

    static func chapters(
        _ pages: [[String]], starts: [Start], offsets: Set<Int>, fallbackTitle: String
    ) -> [ExtractedDocument.Chapter] {
        var starts = starts
        if starts.first.map({ $0.page > 0 || $0.line > 0 }) ?? true {
            // Whatever precedes the first chapter; dropped later when empty.
            starts.insert(Start(page: 0, line: 0, title: fallbackTitle, headingLines: 0), at: 0)
        }
        return starts.indices.map { index in
            let start = starts[index]
            let end = index + 1 < starts.count ? (starts[index + 1].page, starts[index + 1].line) : (pages.count, 0)
            let key = titleKey(start.title)
            var raw = ""
            var previous = ""
            var afterHeading = false
            for page in start.page...max(start.page, min(end.0, pages.count - 1)) {
                var lines = page == end.0 ? Array(pages[page].prefix(end.1)) : pages[page]
                if page == start.page {
                    lines.removeFirst(min(start.line, lines.count))
                    if start.headingLines > 0 {
                        raw = start.title + "\n\n"
                        lines.removeFirst(min(start.headingLines, lines.count))
                    }
                } else {
                    // The chapter title as running header, with or without a page number.
                    func isHeader(_ line: String?) -> Bool {
                        guard let line else { return false }
                        return titleKey(line) == key || titleKey(withoutPageNumber(line)) == key
                    }
                    if isHeader(lines.first) {
                        lines.removeFirst()
                        if isPageNumber(lines.first, page: page, offsets) { lines.removeFirst() }
                    }
                    if page != end.0, isHeader(lines.last) {
                        lines.removeLast()
                        if isPageNumber(lines.last, page: page, offsets) { lines.removeLast() }
                    }
                    trimBlank(&lines)
                }
                guard !lines.isEmpty else { continue }
                for (index, line) in lines.enumerated() {
                    // A heading keeps a paragraph of its own; the app splits there.
                    let heading = standsAlone(line, after: previous)
                    if !raw.isEmpty, !raw.hasSuffix("\n\n") {
                        raw += heading || afterHeading || (index == 0 && endsSentence(raw)) ? "\n\n" : "\n"
                    }
                    raw += line
                    previous = line
                    afterHeading = heading
                }
            }
            return .init(title: start.title, text: reflow(raw))
        }
    }

    /// Undoes line wrapping.
    static func reflow(_ raw: String) -> String {
        let joined = raw
            .replacing(regex: #"\x{AD}\n"#, with: "")
            .replacing(regex: #"(?<=\p{L})[-\x{2010}]\n(?!(?:und|oder|and|or|bzw|sowie|bis|to|nor)\b)(?=\p{Ll})"#, with: "")
            // "Nordrhein-/Westfalen", "1990-/1995": the hyphen is part of the word.
            .replacing(regex: #"(?<=[\p{L}\d])([-\x{2010}])\n(?=[\p{Lu}\d])"#, with: "$1")
            // "sentence.12 Next": a footnote number glued to the full stop.
            .replacing(regex: #"(?<=\p{Ll}{4}[.!?]["”“»]?)\d{1,3}(?=\s|$)"#, with: "")
        var buffer = TextBuffer()
        for paragraph in joined.components(separatedBy: "\n\n") {
            buffer.add(paragraph)
            buffer.paragraphBreak()
        }
        return buffer.result
    }

    private static func language(_ pdf: PDFDocument) -> String? {
        // The catalog and the string are borrowed from it.
        defer { withExtendedLifetime(pdf) {} }
        var value: CGPDFStringRef?
        guard let catalog = pdf.documentRef?.catalog,
            CGPDFDictionaryGetString(catalog, "Lang", &value), let value
        else { return nil }
        return (CGPDFStringCopyTextString(value) as String?)?.singleLine
    }
}
