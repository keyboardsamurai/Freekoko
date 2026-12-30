import CoreGraphics
import Foundation
import Testing

@testable import DocExtract

private func extract(
    _ pages: [[String]], outline: [(title: String, page: Int)] = [], info: [CFString: Any] = [:],
    limits: Limits = Limits()
) throws -> ExtractedDocument {
    try withFile(makePDF(pages, outline: outline, info: info)) { try DocExtract.extract($0, limits: limits) }
}

@Suite struct PDFTests {
    @Test func hyphensAndLineWraps() throws {
        let document = try extract([[
            "Die Sprach-", "ausgabe liest Haupt-", "und Nebensätze vor, input-", "or output, die Nord-", "Süd-Achse",
            "und wort-", "weise Text.",
        ]], info: [kCGPDFContextTitle: "Titel", kCGPDFContextAuthor: "Autorin"])
        #expect(document.chapters == [.init(
            title: "Titel",
            text: "Die Sprachausgabe liest Haupt- und Nebensätze vor, input- or output, die Nord-Süd-Achse und wortweise Text.")])
        #expect(document.author == "Autorin")
        #expect(document.language == nil)
    }

    @Test func pageNumbersAndRunningLinesGoAndPagesJoin() throws {
        let document = try extract([
            ["Mein Buch", "Der Satz geht", "auf der nächsten wei-", "1"],
            ["Mein Buch", "ter und endet.", "- 2 -"],
            ["Mein Buch", "Neuer Absatz.", "3"],
            ["Im Jahr", "1984", "war es so.", "Page 4 of 4"],
        ], info: [kCGPDFContextTitle: "T"])
        #expect(document.chapters == [.init(
            title: "T", text: "Der Satz geht auf der nächsten weiter und endet.\n\nNeuer Absatz.\n\nIm Jahr 1984 war es so. Page 4 of 4")])
    }

    @Test func numberedRunningLinesGo() {
        var pages = [["Page 1 of 3", "A."], ["Page 2 of 3", "B."], ["Page 3 of 3", "C."]]
        PDFExtractor.removeRunningLines(&pages)
        #expect(pages == [["A."], ["B."], ["C."]])
        pages = [["Chapter 1", "A."], ["Chapter 2", "B."]]
        PDFExtractor.removeRunningLines(&pages)
        #expect(pages == [["Chapter 1", "A."], ["Chapter 2", "B."]])
    }

    @Test func outlineChapters() throws {
        let document = try extract(
            [
                ["Widmung."], ["Der Anfang", "Eins."], ["Der Anfang 3", "Mehr eins."],
                ["Rest von eins.", "Die Mitte", "Zwei.", "Das", "Ende", "Drei."],
            ],
            outline: [("Der Anfang", 1), ("Die Mitte", 3), ("Das Ende", 3)])
        // The text before the first entry is named after the file.
        #expect(document.chapters[0].title.hasPrefix("docextract-"))
        #expect(document.chapters.dropFirst().map(\.title) == ["Der Anfang", "Die Mitte", "Das Ende"])
        #expect(document.chapters.map(\.text) == [
            "Widmung.", "Der Anfang\n\nEins.\n\nMehr eins.\n\nRest von eins.", "Die Mitte\n\nZwei.", "Das Ende\n\nDrei.",
        ])
    }

    @Test func headingFallback() throws {
        let document = try extract([
            ["Kapitel 1", "Eins."], ["Weiter."], ["Weiter geht es."], ["KAPITEL II: Zwei", "Zwei."], ["Epilog", "Aus."],
        ])
        #expect(document.chapters == [
            .init(title: "Kapitel 1", text: "Kapitel 1\n\nEins.\n\nWeiter.\n\nWeiter geht es."),
            .init(title: "KAPITEL II: Zwei", text: "KAPITEL II: Zwei\n\nZwei."),
            .init(title: "Epilog", text: "Epilog\n\nAus."),
        ])
        #expect(!PDFExtractor.isHeading("Part two of the plan was"))
        #expect(!PDFExtractor.isHeading("Introduction of the euro"))
        #expect(PDFExtractor.isHeading("Chapter Three The Return"))
    }

    @Test func hyphenJoins() {
        #expect(PDFExtractor.reflow("Nordrhein-\nWestfalen, E-\nMail, 1990-\n1995, Vor-\nbzw. Haupt-\nsowie Ein-\nbis Two-\nto n-\nnor Zwei-\nbisse")
            == "Nordrhein-Westfalen, E-Mail, 1990-1995, Vor- bzw. Haupt- sowie Ein- bis Two- to n- nor Zweibisse")
    }

    private static let body = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"].map { "Text \($0)." }

    @Test func numberedRunningHeadingIsOneChapter() throws {
        for header in [{ "Chapter 3: The Storm \($0)" }, { $0 % 2 == 0 ? "\($0) Chapter 3: The Storm" : "Chapter 3: The Storm \($0)" }] {
            let document = try extract(Self.body.enumerated().map { [header(57 + $0), $1] })
            #expect(document.chapters == [.init(
                title: "Chapter 3: The Storm", text: "Chapter 3: The Storm\n\n" + Self.body.joined(separator: "\n\n"))])
        }
        let chapters = try extract([["Chapter 3 57", "A."], ["Chapter 3 58", "B."], ["Chapter 4 59", "C."], ["Chapter 4 60", "D."]]).chapters
        #expect(chapters.map(\.title) == ["Chapter 3", "Chapter 4"])
    }

    @Test func numberedHeadingsStay() {
        func kept(_ pages: [[String]]) -> Bool {
            var copy = pages
            PDFExtractor.removeRunningLines(&copy)
            return copy == pages
        }
        #expect(kept(Self.body.enumerated().map { ["Lektion \($0 + 1)", $1] }))
        #expect(kept(Self.body.enumerated().map { ["Lektion \($0 / 2 + 1), Teil \($0 % 2)", $1] }))
        #expect(kept([["Step 1", "A."], ["Step 2", "B."]]))
        #expect(!kept(Self.body.enumerated().map { ["Seite \($0 + 1)", $1] }))
        #expect(!kept(Self.body.enumerated().map { ["Faust \($0 + 57)", $1] }))
    }

    @Test func onlyPageNumbersLeaveTheEdges() {
        var pages = [["In the spring of the year", "1984"], ["Total", "1500", "2300", "42"], ["2001", "was good."]]
        let original = pages
        PDFExtractor.removeRunningLines(&pages)
        #expect(pages == original)
        // One number per edge, also below a header and with an offset.
        pages = [["Buch", "57", "A.", "12"], ["Buch", "58", "B."], ["Buch", "59", "60", "C."]]
        PDFExtractor.removeRunningLines(&pages)
        #expect(pages == [["A.", "12"], ["B."], ["60", "C."]])
    }

    @Test func wrappedProseIsNoChapter() throws {
        #expect(try extract([["A.", "as we describe in"], ["Chapter 4. There we show the", "rest."]]).chapters.count == 1)
        #expect(try extract([["Part I"], ["Chapter 1: Start", "A"], ["Chapter 2", "B."]]).chapters.map(\.title)
            == ["Part I", "Chapter 1: Start", "Chapter 2"])
    }

    @Test func headingInsideAPageKeepsItsParagraph() throws {
        func text(_ lines: [String]) throws -> String { try extract([lines]).chapters.map(\.text).joined(separator: "|") }
        #expect(try text(["Chapter 1", "It was", "late.", "Chapter 2", "It was", "early."])
            == "Chapter 1\n\nIt was late.\n\nChapter 2\n\nIt was early.")
        #expect(try text(["No full stop", "Kapitel 2", "Text."]) == "No full stop\n\nKapitel 2\n\nText.")
        #expect(try text(["Part I", "Chapter 1: Start", "Text."]) == "Part I\n\nChapter 1: Start\n\nText.")
        // Wrapped prose stays joined.
        for lines in [["As shown in", "Chapter 4.", "It is so."], ["As shown in", "Chapter 4. There we", "go on."], ["The Sub-", "Chapter 4", "is so."]] {
            #expect(try !text(lines).contains("\n"), "\(lines)")
        }
    }

    @Test func millionsOfLinesTakeLinearTime() throws {
        for line in ["a", "Part I", "Chapter"] {
            let page = Array(repeating: line, count: 2_000_000 / (line.count + 1))
            let clock = ContinuousClock.now
            _ = PDFExtractor.chapters([page], starts: [], offsets: [], fallbackTitle: "T")
            #expect(ContinuousClock.now - clock < .seconds(10), "\(line)")
        }
    }

    @Test func hostileLinesTakeLinearTime() {
        // Runs of what each expression repeats over.
        for run in [" ", "1", "-", "-\n", "\u{AD}\n", "Chapter 1 ", ".1", "A-\nB", "²"] {
            let line = String(repeating: run, count: 200_000 / run.utf16.count)
            let clock = ContinuousClock.now
            var pages = [["x" + line + "x", "1"], ["x" + line + "x", "2"]]
            PDFExtractor.removeRunningLines(&pages)
            _ = PDFExtractor.isHeading(line)
            _ = PDFExtractor.reflow("abcd" + line + "x")
            _ = dropSuperscriptMarkers("abcd" + line)
            #expect(ContinuousClock.now - clock < .seconds(5), "\(run)")
        }
    }

    @Test func footnoteNumbers() {
        #expect(PDFExtractor.reflow("Das ist belegt.12 Weiter mit Version2 und 3.14") == "Das ist belegt. Weiter mit Version2 und 3.14")
        #expect(dropSuperscriptMarkers("Wort¹² und 5 m² Satz.³ (a+b)² 10²") == "Wort und 5 m² Satz. (a+b)² 10²")
    }

    @Test func errors() throws {
        #expect(failureCode { _ = try extract([[], []]) } == "no_text")
        #expect(failureCode { _ = try extract([["x"]], info: [kCGPDFContextUserPassword: "u", kCGPDFContextOwnerPassword: "o"]) } == "encrypted")
        #expect(failureCode { _ = try extract([["a"], ["b"]], limits: Limits(pages: 1)) } == "too_large")
        #expect(failureCode { _ = try extract([["abcdef"]], limits: Limits(textLength: 3)) } == "too_large")
        let junk = temporaryFile("pdf")
        try Data("junk".utf8).write(to: junk)
        #expect(failureCode { _ = try withFile(junk) { try DocExtract.extract($0) } } == "parse_failed")
    }
}

@Suite struct CommandTests {
    private func run(_ arguments: [String]) throws -> (json: [String: Any], code: Int32) {
        let (data, code) = DocExtract.run(arguments: arguments)
        #expect(!data.contains(UInt8(ascii: "\n")))
        return (try #require(JSONSerialization.jsonObject(with: data) as? [String: Any]), code)
    }

    @Test func exitCodesAndErrorJSON() throws {
        for (arguments, error, code) in [
            ([], "usage", 2), (["a.pdf", "b.pdf"], "usage", 2), (["/x/a.txt"], "unsupported_format", 1),
            (["/nowhere/a.pdf"], "file_not_found", 1), (["/nowhere/a.EPUB"], "file_not_found", 1),
        ] as [([String], String, Int32)] {
            let result = try run(arguments)
            #expect(result.code == code)
            #expect(result.json["error"] as? String == error)
            #expect(result.json["message"] is String)
        }
    }

    @Test func successJSONHasNullMetadata() throws {
        try withFile(makePDF([["Hallo Welt."]])) { url in
            let result = try run([url.path])
            #expect(result.code == 0)
            #expect(Set(result.json.keys) == ["format", "title", "author", "language", "chapters"])
            #expect(result.json["language"] is NSNull)
            #expect(result.json["format"] as? String == "pdf")
            #expect((result.json["chapters"] as? [[String: String]])?.first?["text"] == "Hallo Welt.")
        }
    }
}
