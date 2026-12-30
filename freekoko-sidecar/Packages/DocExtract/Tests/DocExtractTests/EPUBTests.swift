import Foundation
import Testing

@testable import DocExtract

private func text(_ body: String) throws -> String {
    try Book(files: [("a.xhtml", xhtml(body))], spine: ["a.xhtml"]).extract().chapters[0].text
}

@Suite struct EPUBTests {
    @Test func spineOrderNavTitlesAndMetadata() throws {
        let book = Book(
            files: [
                ("text/zwei ä.xhtml", xhtml("<h1>II</h1><p>Zweiter Text.</p>")),
                ("notes.xhtml", xhtml("<p>Ohne Eintrag.</p>")),
                ("text/eins.xhtml", xhtml("<p>Erster Text.</p>")),
                ("cover.xhtml", xhtml("<h1>Das Buch</h1>")),
            ],
            spine: ["cover.xhtml", "nav", "text/eins.xhtml", "notes.xhtml", "text/zwei ä.xhtml"],
            nav: #"<li><a href="cover.xhtml">Cover</a></li><li><a href="./text/eins.xhtml">Kapitel <b>Eins</b></a><ol><li><a href="text/eins.xhtml#x">Sub</a></li></ol></li><li><a href="text/../text/zwei%20%C3%A4.xhtml#top">Kapitel Zwei</a></li>"#)
        let document = try book.extract()
        #expect(document.title == "Das Buch & mehr")
        #expect(document.author == "A. Autor")
        #expect(document.language == "de")
        #expect(document.chapters == [
            .init(title: "Kapitel Eins", text: "Erster Text.\n\nOhne Eintrag."),
            .init(title: "Kapitel Zwei", text: "II\n\nZweiter Text."),
        ])
    }

    @Test func ncxTitlesAndFragmentsSplitOneFile() throws {
        func point(_ title: String, _ src: String) -> String {
            #"<navPoint><navLabel><text>\#(title)</text></navLabel><content src="\#(src)"/></navPoint>"#
        }
        let book = Book(
            files: [
                ("a.html", xhtml(#"<p>Vorab.</p><p>CHAPTER</p><h2 id="c1">One</h2><p>First.</p><h2><a id="c2"/>Two</h2><p>Second.</p>"#)),
                ("b.html", xhtml("<p>Still two.</p>")),
            ],
            spine: ["a.html", "b.html"],
            ncx: point("One &amp; only", "a.html#c1") + point("Two", "a.html#c2"))
        #expect(try book.extract().chapters == [
            .init(title: "One & only", text: "Vorab.\n\nCHAPTER\n\nOne\n\nFirst."),
            .init(title: "Two", text: "Two\n\nSecond.\n\nStill two."),
        ])
    }

    @Test func withoutTOCHeadingsStartChapters() throws {
        let book = Book(
            files: [("a.html", xhtml("<h1>Eins</h1><p>A.</p>")), ("b.html", xhtml("<p>B.</p>")), ("c.html", xhtml("<h1>Zwei<br/>Teile</h1><p>C.</p>"))],
            spine: ["a.html", "b.html", "c.html"])
        #expect(try book.extract().chapters.map(\.title) == ["Eins", "Zwei Teile"])
    }

    @Test func navPageWithProseIsKept() throws {
        let prose = String(repeating: "Dieses Vorwort steht auf derselben Seite. ", count: 4)
        let book = Book(files: [("toc.html", xhtml("<p>\(prose)</p>"))], spine: ["toc.html"])
        #expect(try book.extract().chapters.count == 1)
    }

    @Test func entitiesAndInvisibleCharacters() throws {
        #expect(try text("<p>a&nbsp;&nbsp;b &mdash; &Auml;&hellip; &#8222;x&#x201C; &lt;tag&gt; &amp; Wort&shy;teil &bogus; raw ä \u{200B}ﬁn</p>")
            == "a b — Ä… „x“ <tag> & Wortteil &bogus; raw ä fin")
    }

    @Test func blockElementsBreakAndInlineDoesNot() throws {
        let result = try text("""
            <h1>T</h1><div>one<p>two <b>bold</b> <i>it</i>al</p>three</div><ul><li>x</li><li>y</li></ul>
            <blockquote>q</blockquote><table><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></table>
            <p>l1<br/>l2<br/><br/>l3</p><script>var x</script><style>s</style><p>  </p>
            """)
        #expect(result == "T\n\none\n\ntwo bold ital\n\nthree\n\nx\n\ny\n\nq\n\n1 2\n\n3\n\nl1\nl2\n\nl3")
    }

    @Test func footnotesAndPageBreaksAreDropped() throws {
        let result = try text("""
            <p>Wort<a epub:type="noteref" href="#n">1</a> und<sup><a href="#n">2</a></sup> Satz.<sup>3</sup> Ende<a href="n.html#n">[4]</a>
            <span epub:type="pagebreak">17</span>gut, 5 m<sup>2</sup>, siehe Kapitel <a href="#k">3</a>.</p>
            <aside epub:type="footnote" id="n">Fußnote</aside>
            """)
        #expect(result == "Wort und Satz. Ende gut, 5 m2, siehe Kapitel 3.")
    }

    @Test func linkedNumbersThatAreContentStay() throws {
        func link(_ number: String) -> String { ##"<a href="#r">\##(number)</a>"## }
        let content = ["Smith (§1984§)", "Smith §(1984)§", "eq. (§3§)", "Fig.§3§", "S.§12§", "[§3§]", "3,§4§", "3:§16§", "Kapitel §3§"]
        for sample in content {
            let parts = sample.components(separatedBy: "§")
            #expect(try text("<p>\(parts[0])\(link(parts[1]))\(parts[2]) x</p>") == parts.joined() + " x")
        }
        for word in ["Wort", "Satz.", "„Zitat“", "in 1984."] {
            #expect(try text("<p>\(word)\(link("3")) x</p>") == word + " x")
        }
    }

    @Test func exponents() throws {
        #expect(try text("<p>10<sup>2</sup> (a+b)<sup>3</sup> 10<sup>12</sup> 1<sup>st</sup> Wort<sup>2</sup></p>")
            == "10² (a+b)³ 10¹² 1st Wort")
    }

    @Test func oneBadByteDoesNotChangeTheEncoding() throws {
        func parse(_ declaration: String, _ body: Data) throws -> String? {
            let data = Data("\(declaration)<html><body><p>".utf8) + body + Data("</p></body></html>".utf8)
            return try Markup.parse(data, html: true).rootElement().flatMap(MarkupWalker.line)
        }
        let utf8 = Data("Schöne Grüße".utf8)
        for declaration in ["", #"<?xml version="1.0" encoding="UTF-8"?>"#, #"<?xml version="1.0" encoding="utf8"?>"#] {
            #expect(try parse(declaration, utf8 + [0xE9]) == "Schöne Grüße")
            // Not UTF-8 at all.
            #expect(try parse(declaration, Data([0x63, 0x61, 0x66, 0xE9])) == "café")
        }
        #expect(try parse(#"<?xml version="1.0" encoding="ISO-8859-1"?>"#, Data([0x63, 0x61, 0x66, 0xE9])) == "café")
    }

    @Test func brokenMarkupFallsBackToTidy() throws {
        #expect(try text("<section><p>eins — &uuml;<p>zwei & drei<br>vier</section><aside epub:type=\"footnote\">weg</aside>")
            == "eins — ü\n\nzwei & drei\nvier")
    }

    @Test func errors() throws {
        let page = [(name: "a.html", content: xhtml("<p>Geheim.</p>"))]
        func encryption(_ uri: String) -> [(path: String, content: String)] {
            [("META-INF/encryption.xml", #"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:CipherData><enc:CipherReference URI="\#(uri)"/></enc:CipherData></enc:EncryptedData></encryption>"#)]
        }
        #expect(failureCode { _ = try Book(files: page, spine: ["a.html"], extra: encryption("OEBPS/a.html")).extract() } == "encrypted")
        // An obfuscated font is not DRM.
        #expect(failureCode { _ = try Book(files: page, spine: ["a.html"], extra: encryption("OEBPS/f.otf")).extract() } == nil)
        #expect(failureCode { _ = try Book(files: [("a.html", xhtml("<img src='x.png'/>"))], spine: ["a.html"]).extract() } == "no_text")
        let junk = temporaryFile("epub")
        try Data("not a zip".utf8).write(to: junk)
        #expect(failureCode { _ = try withFile(junk) { try DocExtract.extract($0) } } == "parse_failed")
    }

    @Test func hostileInputIsBounded() throws {
        func book(_ body: String) -> Book { Book(files: [("a.html", body)], spine: ["a.html"]) }
        let plain = book(xhtml("<p>" + String(repeating: "x", count: 500) + "</p>"))
        #expect(failureCode { _ = try plain.extract(limits: Limits(textLength: 100)) } == "too_large")
        #expect(failureCode { _ = try plain.extract(limits: Limits(entryBytes: 400)) } == "too_large")
        #expect(failureCode { _ = try plain.extract(limits: Limits(zipEntries: 2)) } == "too_large")
        #expect(failureCode { _ = try plain.extract(limits: Limits(spineItems: 0)) } == "too_large")
        let n = 100_000
        let deep = String(repeating: "<div>", count: n) + "x" + String(repeating: "</div>", count: n)
        #expect(failureCode { _ = try book(xhtml(deep)).extract() } == "parse_failed")
        #expect(failureCode { _ = try book(xhtml(deep.replacingOccurrences(of: "div>", with: "p>"))).extract() } != "crash")
        // Neither expanded nor fetched.
        let bomb = #"<!DOCTYPE html [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;">]><html><body><p>ok &b;</p></body></html>"#
        #expect(try book(bomb).extract().chapters[0].text == "ok &b;")
    }

    private func outcome(_ content: String, limits: Limits = Limits()) -> (code: String?, seconds: Double) {
        let clock = ContinuousClock.now
        let code = failureCode {
            _ = try Book(files: [("a.html", content)], spine: ["a.html"]).extract(limits: limits)
        }
        return (code, (ContinuousClock.now - clock) / .seconds(1))
    }

    @Test func documentTypeDeclarations() throws {
        let page = "<html><body><p>ok</p></body></html>"
        for prolog in ["<!DOCTYPE html>", "<?xml version='1.0'?>\n<!-- c --><?p x?>\n<!doctype html PUBLIC \"a\" \"b\">", #"<!DOCTYPE html [<!ENTITY nbsp "&#160;">] >"#] {
            #expect(outcome(prolog + page).code == nil)
        }
        let entities = #"html [<!ENTITY a_1 "aaaaaaaaaa"><!ENTITY b_1 "&a_1;&a_1;">]>"#
        let bomb = "<html><body><p>&b_1;</p></body></html>"
        for prolog in [
            "<!DOC<!DOCTYPE x>TYPE " + entities, "<!DOCTYPE x><!DOCTYPE " + entities,
            // An entity that decodes to nothing would close the gap.
            "<!DOC&zwj;TYPE " + entities, "<!DOCTYPE x [ ']' " + entities.dropFirst(6),
        ] {
            #expect(outcome(prolog + bomb).code == "parse_failed", "\(prolog)")
            for html in [true, false] {
                #expect(failureCode { _ = try Markup.parse(Data((prolog + bomb).utf8), html: html) } == "parse_failed")
            }
        }
        // A second declaration must not switch the encoding after the checks.
        let hidden = "\u{FEFF}\u{FEFF}<?xml version='1.0' encoding='UTF-7'?><?xml version='1.0' encoding='UTF-7'?>+ADwAIQ-DOCTYPE "
        for html in [true, false] {
            #expect(failureCode { _ = try Markup.parse(Data((hidden + entities + bomb).utf8), html: html) } == "parse_failed")
        }
        // Tidy obeys one too, at the very start: this entity used to be expanded.
        let twice = String(repeating: "<?xml version='1.0' encoding='UTF-7'?>", count: 2)
        let utf7 = (#"<!DOCTYPE html [<!ENTITY a_1 "x">]>"# + "<html><body><p>&a_1;</p></body></html>")
            .replacingOccurrences(of: "<", with: "+ADw-").replacingOccurrences(of: "!", with: "+ACE-")
        #expect(failureCode { _ = try Markup.parse(Data((twice + utf7).utf8), html: true) } == "parse_failed")
        // `Markup.parse` is the only way in for the archive's other XML files too.
        let book = Book(files: [("a.html", page)], spine: ["a.html"], extra: [("META-INF/encryption.xml", "<!DOC<!DOCTYPE x>TYPE " + entities + bomb)])
        #expect(failureCode { _ = try book.extract() } == "parse_failed")
    }

    @Test func repeatedTriggersTakeLinearTime() {
        for run in ["<!DOCTYPE", "<!DOCTYPE[", "<!DOCTYPE x [", "<!--", "<!-- -->", "--", "<![CDATA[", "<?", "<?xml ", "<", "</", "&a", "&nbsp;", "> ", "&#32;", "<section", "<b x='"] {
            let long = String(repeating: run, count: 90_000 / run.utf8.count)
            for content in [long, xhtml("<p>hi</p>") + long, xhtml("<p>hi</p>" + long), xhtml("<!--" + long + "-->x")] {
                let result = outcome(content, limits: Limits(memory: 500_000_000))
                #expect(result.seconds < 10 && [nil, "parse_failed", "too_large", "no_text"].contains(result.code), "\(run)")
            }
        }
        // Gigabytes before the well-formedness check in `SafeXMLDocument`.
        let comments = xhtml("<p>hi</p>" + String(repeating: "<!--", count: 22_500))
        #expect(outcome(comments, limits: Limits(memory: 1_000_000_000)).code == nil)
    }

    @Test func nestingCannotOverflowTheStack() {
        func many(_ string: String, _ count: Int = 20_000) -> String { String(repeating: string, count: count) }
        for body in [
            many("<div></i>") + "x", many("<b><!--</b>-->") + "x" + many("</b>"),
            "<!--" + many("</b>") + "-->" + many("<b>") + "x" + many("</b>"),
            many("<b><![CDATA[</b>]]>") + "x" + many("</b>"), many("<b><?x </b>?>") + "x" + many("</b>"),
            many("<div><!-- > </div> -->") + "x", many("<div title='</div>'>") + "x", many("<section") + "x",
        ] {
            #expect(outcome(xhtml(body)).code == "parse_failed", "\(body.prefix(40))")
        }
        #expect(outcome(xhtml(many("<b><i>x</b></i>", 500))).code == nil)
        #expect(outcome(xhtml(many("<div>", 1000) + "x" + many("</div>", 1000))).code == nil)
    }

    @Test func extractionHasADeadline() {
        let slow = xhtml("<p>x</p>" + String(repeating: "<b/>", count: 300_000))
        let result = outcome(slow, limits: Limits(seconds: 0.01))
        #expect(result.code == "too_large")
        #expect(outcome(slow).code == nil)
    }

    @Test func memoryIsBounded() {
        // Slow but lean, so still busy at the first check and harmless once
        // abandoned. Below zero because other tests may have raised the peak.
        let slow = xhtml(String(repeating: "&a", count: 50_000))
        #expect(outcome(slow, limits: Limits(memory: -1)).code == "too_large")
    }

    // MARK: Damaged and hostile archives

    /// Extracts `book` after `change` was applied to the bytes of its archive.
    private func extract(_ book: Book, limits: Limits = Limits(), _ change: (inout Data) -> Void) throws -> ExtractedDocument {
        try withFile(book.write()) { url in
            var data = try Data(contentsOf: url)
            change(&data)
            try data.write(to: url)
            return try DocExtract.extract(url, limits: limits)
        }
    }

    /// The directory entry of `name`, whose name starts 46 bytes in.
    private func directoryEntry(_ name: String, in data: Data) -> Int {
        data.range(of: Data(name.utf8), options: .backwards)!.lowerBound - 46
    }

    private let twoSections = Book(
        files: [("a.html", xhtml("<p>Eins.</p>")), ("b.html", xhtml("<p>Zwei.</p>")), ("cover.html", xhtml("<p>C</p>"))],
        spine: ["cover.html", "a.html", "b.html"])

    /// ZIPFoundation ends the process on these.
    @Test(arguments: [20, 24, 42]) func impossibleZIP64Values(field: Int) throws {
        for value in [UInt64.max, 1 << 63] {
            #expect(failureCode {
                _ = try extract(twoSections) { data in
                    let entry = directoryEntry("OEBPS/a.html", in: data)
                    data[entry + 8] |= 8  // sizes follow the data
                    data.replaceSubrange(entry + 10..<entry + 12, with: [0, 0])  // stored, so both sizes are used
                    data.replaceSubrange(entry + field..<entry + field + 4, with: [255, 255, 255, 255])
                    data[entry + 30] = 12
                    let extra = Data([1, 0, 8, 0]) + withUnsafeBytes(of: value) { Data($0) }
                    data.insert(contentsOf: extra, at: entry + 46 + "OEBPS/a.html".utf8.count)
                }
            } == "parse_failed")
        }
    }

    @Test func archiveHeadersCountAsMemory() throws {
        var book = twoSections
        book.extra = [(String(repeating: "n", count: 60_000), "")]
        #expect(try book.extract().chapters.count == 1)
        #expect(failureCode { _ = try book.extract(limits: Limits(totalBytes: 50_000)) } == "too_large")
    }

    @Test func damagedArchivesAreNotShortened() throws {
        #expect(try extract(twoSections) { _ in }.chapters.map(\.text) == ["Eins.\n\nZwei."])
        // A wrong checksum.
        #expect(failureCode {
            _ = try extract(twoSections) { data in data[directoryEntry("OEBPS/b.html", in: data) + 16] ^= 1 }
        } == "parse_failed")
        // A symbolic link.
        #expect(failureCode {
            _ = try extract(twoSections) { data in data[directoryEntry("OEBPS/b.html", in: data) + 41] = 0xA1 }
        } == "parse_failed")
    }

    private func rename(_ names: String...) -> (inout Data) -> Void {
        { data in
            for name in names {
                while let range = data.range(of: Data(name.utf8)) { data[range.lowerBound] = UInt8(ascii: "x") }
            }
        }
    }

    @Test func missingSectionsAreSkippedAndNamed() throws {
        let partial = try extract(twoSections, rename("OEBPS/b.html"))
        #expect(partial.chapters.map(\.text) == ["Eins."])
        #expect(partial.missingSections == ["OEBPS/b.html"])
        // A cover costs no text.
        let coverless = try extract(twoSections, rename("OEBPS/cover.html"))
        #expect(coverless.chapters.map(\.text) == ["Eins.\n\nZwei."])
        #expect(coverless.missingSections == [])
        // Nothing readable left, with and without the cover.
        #expect(failureCode { _ = try extract(twoSections, rename("OEBPS/a.html", "OEBPS/b.html")) } == "parse_failed")
        #expect(failureCode {
            _ = try extract(twoSections, rename("OEBPS/a.html", "OEBPS/b.html", "OEBPS/cover.html"))
        } == "parse_failed")
    }

    @Test func aSectionWithoutAManifestEntryIsMissing() throws {
        var book = twoSections
        book.danglingIDs = ["chapter-3", "cover-page"]
        let document = try book.extract()
        #expect(document.chapters.map(\.text) == ["Eins.\n\nZwei."])
        #expect(document.missingSections == ["chapter-3"])
    }

    @Test func missingSectionsAreInTheJSONOnlyWhenThereAreAny() throws {
        var book = twoSections
        func keys() throws -> [String: Any] {
            try withFile(book.write()) { url in
                let result = DocExtract.run(arguments: [url.path])
                #expect(result.code == 0)
                return try #require(try JSONSerialization.jsonObject(with: result.json) as? [String: Any])
            }
        }
        #expect(try keys()["missingSections"] == nil)
        book.danglingIDs = ["chapter-3"]
        #expect(try keys()["missingSections"] as? [String] == ["chapter-3"])
    }

    @Test func bytesThatLookLikeAZIP64EndRecordAreAllowed() throws {
        let record = Data([0x50, 0x4b, 6, 6]) + Data(repeating: 0xEE, count: 60)
        let locator = Data([0x50, 0x4b, 6, 7]) + Data(repeating: 0, count: 16)
        // Here in the archive's comment; a stored picture is the likelier place.
        func appended(_ bytes: Data) -> (inout Data) -> Void {
            { data in
                data[data.count - 2] = UInt8(bytes.count)  // the length of the archive's comment
                data += bytes
            }
        }
        #expect(try extract(twoSections, appended(record)).chapters.count == 1)
        #expect(failureCode { _ = try extract(twoSections, appended(record + locator)) } == "parse_failed")
    }

    @Test func titlesAreShort() {
        let marks = "e" + String(repeating: "\u{301}", count: 100_000)
        #expect(marks.singleLine!.unicodeScalars.count <= 5000)
        let emoji = String(repeating: "👩‍👩‍👧‍👦", count: 300)
        #expect(emoji.singleLine == emoji)
    }

    @Test func peakMemoryIsMeasured() { #expect(DocExtract.peakMemory() > 1_000_000) }

    /// Foundation returns a deallocated error for these.
    @Test func namespaceErrorsDoNotCrash() {
        for content in [#"<l xmlns="h&">"#, #"vers"10"&&&&dpf7/o"#, #"<l xmlns="t&" b="">"#] {
            for html in [true, false] {
                for _ in 0..<50 { _ = try? Markup.parse(Data(content.utf8), html: html) }
            }
        }
    }

    /// A crash or a hang fails the whole run.
    @Test func mutatedMarkupNeverCrashes() {
        var state: UInt64 = 42
        func random(_ bound: Int) -> Int {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((state >> 33) % UInt64(bound))
        }
        let pieces = ["<", ">", "</", "<!--", "-->", "<![CDATA[", "]]>", "<?", "?>", "\"", "'", "&", ";", "<b>", "</b>", "<div>", "</div>", "<sup>2</sup>", "<!DOCTYPE", "<!ENTITY", "&nbsp;", "\u{0}", "\u{FEFF}", "ä"]
        let seed = xhtml(##"<!-- c --><h1 id="a">T</h1><p title="x > y">a<sup><a href="#n">1</a></sup> &mdash; <b><i>b</i></b></p><![CDATA[z]]><?p q?><ul><li>x</li></ul>"##)
        for _ in 0..<500 {
            var characters = Array(seed.unicodeScalars)
            for _ in 0...random(6) {
                let at = random(characters.count)
                switch random(3) {
                case 0: characters.removeSubrange(at..<min(characters.count, at + 1 + random(8)))
                case 1: characters.insert(contentsOf: pieces[random(pieces.count)].unicodeScalars, at: at)
                default:
                    let run = Array(repeating: pieces[random(pieces.count)], count: 1 + random(300)).joined()
                    characters.insert(contentsOf: run.unicodeScalars, at: at)
                }
            }
            var text = String.UnicodeScalarView()
            text.append(contentsOf: characters)
            let result = outcome(String(text))
            #expect([nil, "parse_failed", "too_large", "no_text"].contains(result.code) && result.seconds < 10)
        }
    }
}
