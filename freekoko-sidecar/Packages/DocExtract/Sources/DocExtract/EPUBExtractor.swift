import Foundation
import ZIPFoundation

enum EPUBExtractor {
    static func extract(_ url: URL, limits: Limits) throws -> ExtractedDocument {
        let zip = try ZipReader(url, limits: limits)
        guard let containerData = try zip.read("META-INF/container.xml"),
            let packagePath = try Markup.parse(containerData, html: false)
                .descendants("rootfile").lazy.compactMap({ $0.value("full-path") }).first,
            let packageData = try zip.read(packagePath)
        else {
            throw ExtractError(.parseFailed, "not an EPUB: no package document")
        }
        let package = try Package(try Markup.parse(packageData, html: false), path: packagePath)
        guard package.spine.count <= limits.spineItems else {
            throw ExtractError(.tooLarge, "the book has more than \(limits.spineItems) sections")
        }
        // Obfuscated fonts are listed there too, so only content documents count.
        if let data = try zip.read("META-INF/encryption.xml") {
            let encrypted = Set(try Markup.parse(data, html: false).descendants("CipherReference")
                .compactMap { $0.value("URI") }.compactMap { resolve($0, from: "")?.path })
            guard package.spine.allSatisfy({ !encrypted.contains($0.path) }) else {
                throw ExtractError(.encrypted, "the book is protected by DRM")
            }
        }

        let toc = try readTOC(package, zip: zip)
        let fallbackTitle = package.title ?? url.deletingPathExtension().lastPathComponent
        let chapters = try readChapters(
            package, toc: toc, zip: zip, fallbackTitle: fallbackTitle, limits: limits)
        return ExtractedDocument(
            format: "epub", title: package.title, author: package.author, language: package.language,
            chapters: chapters)
    }

    /// `href` relative to the file `base`, as a decoded path from the archive root.
    static func resolve(_ href: String, from base: String) -> (path: String, fragment: String?)? {
        guard !href.matches(regex: "^[A-Za-z][A-Za-z0-9+.-]*:") else { return nil }
        let parts = href.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
            .map { $0.removingPercentEncoding ?? String($0) }
        let fragment = parts.count > 1 && !parts[1].isEmpty ? parts[1] : nil
        guard let relative = parts.first, !relative.isEmpty else { return (base, fragment) }
        var components = relative.hasPrefix("/") ? [] : base.split(separator: "/").dropLast().map(String.init)
        for component in relative.split(separator: "/") {
            switch component {
            case ".": break
            case "..": _ = components.popLast()
            default: components.append(String(component))
            }
        }
        return (components.joined(separator: "/"), fragment)
    }

    // MARK: Package document

    struct Package {
        struct SpineItem {
            var path: String
            /// Cover, contents and nav pages, skipped unless they hold prose.
            var isBoilerplate: Bool
            var isLinear: Bool
        }
        var title: String?
        var author: String?
        var language: String?
        var spine: [SpineItem] = []
        var navPath: String?
        var ncxPath: String?

        init(_ document: XMLDocument, path: String) throws {
            func metadata(_ name: String) -> [String] {
                document.descendants("metadata").first?.descendants(name).compactMap { $0.stringValue?.singleLine } ?? []
            }
            title = metadata("title").first
            let authors = metadata("creator")
            author = authors.isEmpty ? nil : authors.joined(separator: ", ")
            language = metadata("language").first

            var manifest: [String: (path: String, isNav: Bool)] = [:]
            for item in document.descendants("manifest").first?.childElements("item") ?? [] {
                guard let id = item.value("id"), let href = item.value("href"),
                    let target = EPUBExtractor.resolve(href, from: path)?.path
                else { continue }
                let isNav = item.value("properties")?.split(separator: " ").contains("nav") ?? false
                manifest[id] = (target, isNav)
                if isNav { navPath = target }
                if item.value("media-type") == "application/x-dtbncx+xml" { ncxPath = target }
            }
            let guide = Set(document.descendants("reference")
                .filter { ["cover", "toc"].contains($0.value("type")?.lowercased()) }
                .compactMap { $0.value("href").flatMap { EPUBExtractor.resolve($0, from: path)?.path } })

            guard let spineElement = document.descendants("spine").first else {
                throw ExtractError(.parseFailed, "the package document has no spine")
            }
            if let id = spineElement.value("toc"), let ncx = manifest[id] { ncxPath = ncx.path }
            var seen: Set<String> = []
            for reference in spineElement.childElements("itemref") {
                guard let item = reference.value("idref").flatMap({ manifest[$0] }),
                    seen.insert(item.path).inserted
                else { continue }
                let file = item.path.split(separator: "/").last.map(String.init) ?? ""
                spine.append(SpineItem(
                    path: item.path,
                    isBoilerplate: item.isNav || guide.contains(item.path)
                        || file.matches(regex: #"(?i)^(?:cover|toc|nav|contents|inhalt)"#),
                    isLinear: reference.value("linear") != "no"))
            }
        }
    }

    // MARK: Table of contents

    struct TOCEntry {
        var title: String
        var path: String
        var fragment: String?
        var depth: Int
    }

    /// EPUB 3 nav, else NCX. A broken one costs the titles, not the book.
    private static func readTOC(_ package: Package, zip: ZipReader) throws -> [TOCEntry] {
        var entries: [TOCEntry] = []
        func add(_ title: String?, _ href: String?, base: String, depth: Int) {
            guard let title, let target = href.flatMap({ resolve($0, from: base) }) else { return }
            entries.append(TOCEntry(title: title, path: target.path, fragment: target.fragment, depth: depth))
        }

        if let path = package.navPath, let data = try zip.read(path),
            let document = try? Markup.parse(data, html: true) {
            func visit(_ list: XMLElement, depth: Int) {
                for item in list.childElements("li") {
                    if let link = item.childElements("a").first ?? item.childElements().first(where: { $0.localName != "ol" })?.descendants("a").first {
                        add(MarkupWalker.line(link), link.value("href"), base: path, depth: depth)
                    }
                    for nested in item.childElements("ol") { visit(nested, depth: depth + 1) }
                }
            }
            let navs = document.descendants("nav") + document.descendants("div")
            if let nav = navs.first(where: { $0.semantics.contains("toc") }) ?? document.descendants("nav").first,
                let list = nav.descendants("ol").first {
                visit(list, depth: 0)
            }
        }
        if entries.isEmpty, let path = package.ncxPath, let data = try zip.read(path),
            let document = try? Markup.parse(data, html: false) {
            func visit(_ parent: XMLElement, depth: Int) {
                for point in parent.childElements("navPoint") {
                    add(point.childElements("navLabel").first?.stringValue?.singleLine,
                        point.childElements("content").first?.value("src"), base: path, depth: depth)
                    visit(point, depth: depth + 1)
                }
            }
            if let map = document.descendants("navMap").first { visit(map, depth: 0) }
        }
        return entries
    }

    // MARK: Chapters

    private static func readChapters(
        _ package: Package, toc: [TOCEntry], zip: ZipReader, fallbackTitle: String, limits: Limits
    ) throws -> [ExtractedDocument.Chapter] {
        let tocByPath = Dictionary(grouping: toc, by: \.path)
        let hasTOC = package.spine.contains { tocByPath[$0.path] != nil }
        var chapters: [ExtractedDocument.Chapter] = []
        var length = 0
        var found = false

        for item in package.spine where item.isLinear || tocByPath[item.path] != nil {
            try autoreleasepool {
                guard let data = try zip.read(item.path) else { return }
                found = true
                guard let root = try Markup.parse(data, html: true).rootElement() else { return }

                // Subsections of a chapter that starts in this file do not split it.
                // ponytail: a part and its chapters in one file stay one chapter;
                // split at every depth if such books turn up.
                let all = tocByPath[item.path] ?? []
                let entries = all.filter { $0.depth <= all[0].depth }
                var walker = MarkupWalker(splitIDs: Set(entries.compactMap(\.fragment)))
                walker.run(root)
                let isContents = item.isBoilerplate
                    || !(root.childElements("body").first?.semantics ?? []).isDisjoint(with: ["cover", "toc"])
                if isContents, walker.proseLength < 80 { return }

                var segments = walker.segments
                let ids = Set(segments.compactMap(\.id))
                var pieces: [(title: String?, text: String)] = []
                // A target that is the file itself, or an id the file lacks.
                let whole = entries.first { $0.fragment == nil }
                    ?? entries.first.flatMap { ids.contains($0.fragment ?? "") ? nil : $0 }
                if whole == nil, segments.count > 1, segments[0].text.count < 200 {
                    // "Chapter One" above the heading that carries the id.
                    let lead = segments.removeFirst().text
                    segments[0].text = [lead, segments[0].text].filter { !$0.isEmpty }.joined(separator: "\n\n")
                }
                for segment in segments {
                    let entry = segment.id == nil ? whole : entries.first { $0.fragment == segment.id }
                    pieces.append((entry?.title ?? (hasTOC ? nil : walker.firstHeading), segment.text))
                }

                for piece in pieces where !piece.text.isEmpty {
                    length += piece.text.utf16.count + 2
                    try limits.checkText(length)
                    if let title = piece.title {
                        chapters.append(.init(title: title, text: piece.text))
                    } else if chapters.isEmpty {
                        chapters.append(.init(title: walker.firstHeading ?? fallbackTitle, text: piece.text))
                    } else {
                        chapters[chapters.count - 1].text += "\n\n" + piece.text
                    }
                }
            }
        }
        guard found else {
            throw ExtractError(.parseFailed, "the book's content documents are missing")
        }
        return chapters
    }
}

/// Reads entries into memory within the limits; nothing touches the disk.
private final class ZipReader {
    private let archive: Archive
    private var entries: [String: Entry] = [:]
    private var budget: Int
    private let entryLimit: Int

    init(_ url: URL, limits: Limits) throws {
        do {
            archive = try Archive(url: url, accessMode: .read)
        } catch {
            throw ExtractError(.parseFailed, "not a readable EPUB (ZIP) file")
        }
        budget = limits.totalBytes
        entryLimit = limits.entryBytes
        // Indexed once: `Archive`'s own subscript scans the archive on every lookup.
        var count = 0
        for entry in archive {
            count += 1
            guard count <= limits.zipEntries else {
                throw ExtractError(.tooLarge, "the archive has more than \(limits.zipEntries) entries")
            }
            for key in [entry.path, entry.path.lowercased()] where entries[key] == nil { entries[key] = entry }
        }
    }

    func read(_ path: String) throws -> Data? {
        guard let entry = entries[path] ?? entries[path.lowercased()] else { return nil }
        var data = Data()
        do {
            _ = try archive.extract(entry) { chunk in
                data.append(chunk)
                // Counted while inflating: the size a ZIP declares can lie.
                guard data.count <= min(entryLimit, budget) else {
                    throw ExtractError(.tooLarge, "\(path) is too large")
                }
            }
        } catch let error as ExtractError {
            throw error
        } catch {
            throw ExtractError(.parseFailed, "cannot read \(path) from the archive")
        }
        budget -= data.count
        return data
    }
}
