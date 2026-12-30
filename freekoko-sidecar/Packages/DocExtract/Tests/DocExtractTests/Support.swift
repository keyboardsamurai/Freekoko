import CoreText
import Foundation
import PDFKit
import ZIPFoundation

@testable import DocExtract

func temporaryFile(_ ext: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("docextract-\(UUID().uuidString).\(ext)")
}

func withFile<T>(_ url: URL, _ body: (URL) throws -> T) rethrows -> T {
    defer { try? FileManager.default.removeItem(at: url) }
    return try body(url)
}

func failureCode(_ body: () throws -> Void) -> String? {
    do { try body() } catch let error as ExtractError { return error.code.rawValue } catch { return "\(error)" }
    return nil
}

// MARK: EPUB

func xhtml(_ body: String) -> String {
    #"<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>HEAD</title><style>p{color:red}</style></head><body>\#(body)</body></html>"#
}

struct Book {
    /// In manifest order; names relative to OEBPS/.
    var files: [(name: String, content: String)]
    /// Names in reading order.
    var spine: [String]
    var nav: String?
    var ncx: String?
    var extra: [(path: String, content: String)] = []
    /// In the reading order after `spine`, but not in the manifest.
    var danglingIDs: [String] = []

    func write() throws -> URL {
        let url = temporaryFile("epub")
        let archive = try Archive(url: url, accessMode: .create)
        func add(_ path: String, _ content: String) throws {
            let data = Data(content.utf8)
            try archive.addEntry(
                with: path, type: .file, uncompressedSize: Int64(data.count), compressionMethod: .deflate
            ) { position, size in data.subdata(in: Int(position)..<Int(position) + size) }
        }
        try add("mimetype", "application/epub+zip")
        try add("META-INF/container.xml", #"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#)
        var manifest = ""
        for (index, file) in files.enumerated() {
            let href = file.name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)!
            manifest += #"<item id="i\#(index)" href="\#(href)" media-type="application/xhtml+xml"/>"#
            try add("OEBPS/" + file.name, file.content)
        }
        if let nav {
            manifest += #"<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>"#
            try add("OEBPS/nav.xhtml", xhtml(#"<nav epub:type="toc"><h1>Contents</h1><ol>\#(nav)</ol></nav>"#))
        }
        if let ncx {
            manifest += #"<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>"#
            try add("OEBPS/toc.ncx", #"<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>\#(ncx)</navMap></ncx>"#)
        }
        let items = spine.map { name in
            let id = name == "nav" ? "nav" : "i\(files.firstIndex { $0.name == name }!)"
            return #"<itemref idref="\#(id)"/>"#
        }.joined() + danglingIDs.map { #"<itemref idref="\#($0)"/>"# }.joined()
        try add("OEBPS/content.opf", #"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Das Buch &amp; mehr</dc:title><dc:creator>A. Autor</dc:creator><dc:language>de</dc:language></metadata><manifest>\#(manifest)</manifest><spine toc="ncx">\#(items)</spine></package>"#)
        for item in extra { try add(item.path, item.content) }
        return url
    }

    func extract(limits: Limits = Limits()) throws -> ExtractedDocument {
        try withFile(write()) { try DocExtract.extract($0, limits: limits) }
    }
}

// MARK: PDF

/// One page per element, one text line per string.
func makePDF(_ pages: [[String]], outline: [(title: String, page: Int)] = [], info: [CFString: Any] = [:]) throws -> URL {
    let url = temporaryFile("pdf")
    var box = CGRect(x: 0, y: 0, width: 595, height: 842)
    let context = CGContext(url as CFURL, mediaBox: &box, info as CFDictionary)!
    let font = CTFontCreateWithName("Helvetica" as CFString, 12, nil)
    for lines in pages {
        context.beginPDFPage(nil)
        context.fill(CGRect(x: 10, y: 10, width: 20, height: 20))
        for (index, line) in lines.enumerated() {
            let string = NSAttributedString(
                string: line, attributes: [.init(kCTFontAttributeName as String): font])
            context.textPosition = CGPoint(x: 60, y: 780 - CGFloat(index) * 16)
            CTLineDraw(CTLineCreateWithAttributedString(string), context)
        }
        context.endPDFPage()
    }
    context.closePDF()
    guard !outline.isEmpty else { return url }

    // PDFKit does not write an outline set on a document opened from a file.
    let source = PDFDocument(url: url)!
    let document = PDFDocument()
    for index in 0..<source.pageCount { document.insert(source.page(at: index)!, at: index) }
    let root = PDFOutline()
    for (index, entry) in outline.enumerated() {
        let item = PDFOutline()
        item.label = entry.title
        item.destination = PDFDestination(page: document.page(at: entry.page)!, at: CGPoint(x: 0, y: 842))
        root.insertChild(item, at: index)
    }
    document.outlineRoot = root
    let outlined = temporaryFile("pdf")
    document.write(to: outlined)
    try FileManager.default.removeItem(at: url)
    return outlined
}
