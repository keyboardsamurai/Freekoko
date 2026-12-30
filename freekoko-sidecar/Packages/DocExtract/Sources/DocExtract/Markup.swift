import Foundation
import SafeXML

enum Markup {
    /// `XMLDocument` recurses too; the thread `DocExtract.extract` runs on has
    /// room for far more.
    private static let maxDepth = 5000
    private static let tooDeep = ExtractError(.parseFailed, "malformed or too deeply nested markup")
    private static let options: XMLNode.Options = [.nodePreserveWhitespace, .nodeLoadExternalEntitiesNever]

    /// Keep the document alive while its nodes are in use (`withExtendedLifetime`):
    /// a node does not retain it, and Foundation does not say what happens then.
    ///
    /// Strict XML first: tidy predates HTML5 and discards `section`, `nav` and
    /// `aside`. With `html`, broken markup falls back to tidy.
    static func parse(_ data: Data, html: Bool) throws -> XMLDocument {
        var source = decode(data)
            .replacing(regex: #"^[\s\x{FEFF}]*+<\?xml[^>]*+>"#, with: "")
            // No DTD: no external fetch, no entity-expansion bomb. One, in the prolog.
            .replacing(
                regex: #"(?si)^((?:[\s\x{FEFF}]++|<!--.*?-->|<\?.*?\?>)*+)<!DOCTYPE[^>\[]*+(?:\[[^\]]*+\][^>]*+)?+>"#,
                with: "$1")
        source = try decodeNamedEntities(source)
        if html { source = anchorWhitespace(source) }
        // Last, because decoding an entity may have joined the two halves of one.
        guard !source.matches(regex: "(?i)<!(?:DOCTYPE|ENTITY)") else {
            throw ExtractError(.parseFailed, "unexpected document type declaration")
        }
        // The declaration keeps a later one from switching the encoding, and with
        // it the meaning of everything checked here.
        if depth(source, ignoring: []) <= maxDepth,
            let document = SafeXMLDocument(#"<?xml version="1.0" encoding="UTF-8"?>"# + source, options) {
            return try checked(document)
        }
        // Without the prefix above, one at the very start switches the encoding after
        // all, and an entity declaration hidden in UTF-7 gets past the check.
        guard !source.matches(regex: #"^\x{FEFF}*+<\?xml\s"#) else {
            throw ExtractError(.parseFailed, "unexpected XML declaration")
        }
        // Tags tidy closes by itself do not nest.
        guard html, depth(source, ignoring: ["p", "li", "br", "hr", "img", "meta", "link", "td", "th", "tr", "dt", "dd"]) <= maxDepth
        else { throw tooDeep }
        source = source.replacing(
            regex: #"(?i)<(/?)(?:section|article|aside|nav|header|footer|main|figure|figcaption|hgroup)\b"#,
            with: "<$1div")
        return try checked(tidy(source))
    }

    private static func tidy(_ source: String) throws -> XMLDocument {
        guard let document = SafeXMLDocument(source, options.union(.documentTidyHTML)) else {
            throw ExtractError(.parseFailed, "malformed markup")
        }
        return document
    }

    /// `XMLDocument` drops whitespace-only text nodes whatever its options say,
    /// which glues `<b>a</b> <i>b</i>` into "ab". A word joiner, which
    /// `TextBuffer` ignores, keeps them. Only inside the body: text around the
    /// root element is not well-formed.
    private static func anchorWhitespace(_ source: String) -> String {
        guard let start = source.range(of: "<body", options: .caseInsensitive)?.lowerBound,
            let end = source.range(of: "</body", options: [.caseInsensitive, .backwards])?.lowerBound, start < end
        else { return source }
        return source.replacingOccurrences(
            of: #"(?<=>)(?:\s|&#(?:32|160|[xX]20|[xX][aA]0);)++(?=<)"#, with: " \u{2060}",
            options: .regularExpression, range: start..<end)
    }

    private static func decode(_ data: Data) -> String {
        var text: String?
        if data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF]) {
            text = String(data: data, encoding: .utf16)
        }
        text = text ?? String(data: data, encoding: .utf8)
        if text == nil {
            var isUTF8 = true
            let head = String(decoding: data.prefix(1024), as: UTF8.self)
            if let range = head.range(of: #"(?i)(?<=encoding=["']|charset=)[\w-]+"#, options: .regularExpression) {
                let encoding = CFStringConvertIANACharSetNameToEncoding(String(head[range]) as CFString)
                isUTF8 = encoding == CFStringBuiltInEncodings.UTF8.rawValue
                if encoding != kCFStringEncodingInvalidId {
                    text = String(data: data, encoding: .init(rawValue: CFStringConvertEncodingToNSStringEncoding(encoding)))
                }
            }
            // UTF-8 with a few bad bytes, unless most of it is bad.
            if text == nil, isUTF8 {
                let lenient = String(decoding: data, as: UTF8.self)
                var valid = 0
                var invalid = 0
                for scalar in lenient.unicodeScalars where scalar.value >= 0x80 {
                    if scalar == "\u{FFFD}" { invalid += 1 } else { valid += 1 }
                }
                if valid > invalid { text = lenient }
            }
        }
        let decoded = text ?? String(data: data, encoding: .windowsCP1252) ?? String(decoding: data, as: UTF8.self)
        return decoded.hasPrefix("\u{FEFF}") ? String(decoded.dropFirst()) : decoded
    }

    /// XML knows five named entities, HTML some 250. Tidy has the table, so the
    /// names a document uses go through it once.
    private static func decodeNamedEntities(_ source: String) throws -> String {
        let regex = try NSRegularExpression(pattern: "&([A-Za-z][A-Za-z0-9]{1,31});")
        let whole = source as NSString
        let matches = regex.matches(in: source, range: NSRange(location: 0, length: whole.length))
        let names = Set(matches.map { whole.substring(with: $0.range(at: 1)) })
            .subtracting(["amp", "lt", "gt", "quot", "apos"])
        guard !names.isEmpty, names.count <= 1000 else { return source }

        let probe = names.map { "<p>\($0):x&\($0);x</p>" }.joined()
        let document = try tidy("<html><head><title>x</title></head><body>\(probe)</body></html>")
        defer { withExtendedLifetime(document) {} }
        var values: [String: String] = [:]
        for node in document.descendants("p") {
            let parts = (node.stringValue ?? "").trimmingCharacters(in: .newlines).split(separator: ":", maxSplits: 1)
            guard parts.count == 2, parts[1].count >= 2 else { continue }
            values[String(parts[0])] = parts[1].dropFirst().dropLast()
                .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        }

        let result = NSMutableString()
        var position = 0
        for match in matches {
            guard let value = values[whole.substring(with: match.range(at: 1))] else { continue }
            result.append(whole.substring(with: NSRange(location: position, length: match.range.location - position)))
            result.append(value)
            position = match.range.upperBound
        }
        result.append(whole.substring(from: position))
        return result as String
    }

    /// Element nesting, in one pass over the bytes. A closing tag counts only when
    /// it closes the innermost open element, so broken markup counts too deep
    /// rather than too shallow.
    private static func depth(_ source: String, ignoring ignored: Set<String>) -> Int {
        let bytes = Array(source.utf8)
        var open: [Range<Int>] = []
        var deepest = 0
        var index = 0
        // A terminator that is missing once is missing for the rest of the file.
        var missing: Set<String> = []
        /// Past the next `terminator`; nil when there is none.
        func skip(to terminator: String, from start: Int) -> Int? {
            guard !missing.contains(terminator) else { return nil }
            let wanted = Array(terminator.utf8)
            var position = start
            while position + wanted.count <= bytes.count {
                if bytes[position] == wanted[0], bytes[position..<position + wanted.count].elementsEqual(wanted) {
                    return position + wanted.count
                }
                position += 1
            }
            missing.insert(terminator)
            return nil
        }
        func starts(with prefix: StaticString) -> Bool {
            index + prefix.utf8CodeUnitCount <= bytes.count
                && (0..<prefix.utf8CodeUnitCount).allSatisfy { bytes[index + $0] == prefix.utf8Start[$0] }
        }
        func lower(_ byte: UInt8) -> UInt8 { (0x41...0x5A).contains(byte) ? byte | 0x20 : byte }

        while index < bytes.count {
            guard bytes[index] == UInt8(ascii: "<"), index + 1 < bytes.count else {
                index += 1
                continue
            }
            if bytes[index + 1] == UInt8(ascii: "!") || bytes[index + 1] == UInt8(ascii: "?") {
                let end = starts(with: "<!--") ? skip(to: "-->", from: index + 4)
                    : starts(with: "<![CDATA[") ? skip(to: "]]>", from: index + 9)
                    : starts(with: "<?") ? skip(to: "?>", from: index + 2) : nil
                index = end ?? index + 2
                continue
            }
            let closing = bytes[index + 1] == UInt8(ascii: "/")
            var end = index + (closing ? 2 : 1)
            let nameStart = end
            while end < bytes.count, bytes[end] >= 0x80 || isalnum(Int32(bytes[end])) != 0 || [0x2D, 0x2E, 0x3A, 0x5F].contains(bytes[end]) {
                end += 1
            }
            let name = nameStart..<end
            guard !name.isEmpty else {
                index += 1
                continue
            }
            let isIgnored = !ignored.isEmpty && name.count <= 4
                && ignored.contains(String(decoding: bytes[name].map(lower), as: UTF8.self))
            if closing {
                if !isIgnored, let last = open.last, last.count == name.count,
                    zip(last, name).allSatisfy({ lower(bytes[$0]) == lower(bytes[$1]) }) {
                    open.removeLast()
                }
                index = end
                continue
            }
            // Attribute values may contain ">".
            var quote: UInt8?
            while end < bytes.count {
                if let open = quote {
                    if bytes[end] == open { quote = nil }
                } else if bytes[end] == UInt8(ascii: "\"") || bytes[end] == UInt8(ascii: "'") {
                    quote = bytes[end]
                } else if bytes[end] == UInt8(ascii: ">") || bytes[end] == UInt8(ascii: "<") {
                    break
                }
                end += 1
            }
            if !isIgnored, bytes[end - 1] != UInt8(ascii: "/") {
                open.append(name)
                deepest = max(deepest, open.count)
            }
            index = end
        }
        return deepest
    }

    /// The same bound on the finished tree, level by level: what tidy makes of
    /// broken markup is its own affair, and every walk below recurses.
    private static func checked(_ document: XMLDocument) throws -> XMLDocument {
        var level: [XMLNode] = [document]
        var depth = 0
        while !level.isEmpty {
            depth += 1
            guard depth <= maxDepth + 10 else { throw tooDeep }
            level = level.flatMap { $0.children ?? [] }
        }
        return document
    }
}

extension XMLNode {
    /// All descendants with this local name, in document order.
    func descendants(_ name: String) -> [XMLElement] {
        ((try? nodes(forXPath: ".//*[local-name()='\(name)']")) ?? []).compactMap { $0 as? XMLElement }
    }

    func childElements(_ name: String? = nil) -> [XMLElement] {
        (children ?? []).compactMap { $0 as? XMLElement }.filter { name == nil || $0.localName == name }
    }
}

extension XMLElement {
    func value(_ attribute: String) -> String? { self.attribute(forName: attribute)?.stringValue }

    /// `epub:type` plus the equivalent ARIA `role` ("doc-noteref").
    var semantics: Set<String> {
        let types = (value("epub:type") ?? "").split(whereSeparator: \.isWhitespace).map(String.init)
        let roles = (value("role") ?? "").split(whereSeparator: \.isWhitespace)
            .filter { $0.hasPrefix("doc-") }.map { String($0.dropFirst(4)) }
        return Set(types + roles)
    }
}

/// Node walk from XHTML to text.
struct MarkupWalker {
    /// Ids at which a new segment starts.
    let splitIDs: Set<String>
    private(set) var segments: [(id: String?, text: String)] = []
    private(set) var firstHeading: String?
    /// Characters outside headings and links: what tells prose from a contents page.
    private(set) var proseLength = 0

    private var segmentID: String?
    private var buffer = TextBuffer()

    init(splitIDs: Set<String> = []) { self.splitIDs = splitIDs }

    /// The element as a single line.
    static func line(_ element: XMLElement) -> String? {
        var walker = MarkupWalker()
        walker.walkChildren(element, prose: false, superscript: false)
        return walker.buffer.result.singleLine
    }

    mutating func run(_ root: XMLElement) {
        walk(root, prose: true, superscript: false)
        segments.append((segmentID, buffer.result))
    }

    private static let skipped: Set<String> = [
        "head", "script", "style", "template", "svg", "audio", "video", "iframe", "object", "nav", "rt", "rp",
    ]
    private static let headings: Set<String> = ["h1", "h2", "h3", "h4", "h5", "h6"]
    private static let blocks: Set<String> = headings.union([
        "p", "div", "li", "ul", "ol", "dl", "dt", "dd", "blockquote", "tr", "table", "caption", "section",
        "article", "aside", "header", "footer", "main", "figure", "figcaption", "pre", "hr", "address", "center", "body",
    ])

    private mutating func walkChildren(_ node: XMLNode, prose: Bool, superscript: Bool) {
        for child in node.children ?? [] {
            if let element = child as? XMLElement {
                walk(element, prose: prose, superscript: superscript)
            } else if child.kind == .text, let string = child.stringValue {
                buffer.add(string)
                if prose { proseLength += string.count { $0.isLetter } }
            }
        }
    }

    private mutating func walk(_ element: XMLElement, prose: Bool, superscript: Bool) {
        let name = element.localName?.lowercased() ?? ""
        let semantics = element.semantics
        let isBlock = Self.blocks.contains(name)

        if let id = [element.value("id"), element.value("xml:id"), name == "a" ? element.value("name") : nil]
            .compactMap({ $0 }).first(where: splitIDs.contains),
            id != segmentID, !segments.contains(where: { $0.id == id }) {
            segments.append((segmentID, buffer.result))
            segmentID = id
            buffer = TextBuffer()
        }

        guard !Self.skipped.contains(name), element.value("hidden") == nil,
            semantics.isDisjoint(with: ["pagebreak", "noteref", "backlink"]),
            // Tidied documents have `div` where `nav` and `aside` were.
            !(name == "aside" || name == "div") || semantics.isDisjoint(
                with: ["footnote", "rearnote", "endnote", "toc", "landmarks", "page-list"]),
            !isNoteMarker(element, name: name, superscript: superscript)
        else {
            if isBlock { buffer.paragraphBreak() }
            return
        }
        if name == "br" {
            buffer.lineBreak()
            return
        }
        if name == "sup", buffer.isGlued, let last = buffer.text.last, last.isNumber || last == ")",
            let exponent = element.stringValue?.singleLine, exponent.matches(regex: "^[0-9]{1,4}$") {
            // "10<sup>2</sup>" is not 102.
            buffer.add(String(exponent.map { Array("⁰¹²³⁴⁵⁶⁷⁸⁹")[$0.wholeNumberValue ?? 0] }))
            return
        }
        if name == "td" || name == "th" { buffer.space() }
        if isBlock { buffer.paragraphBreak() }
        let isHeading = Self.headings.contains(name)
        if isHeading, firstHeading == nil { firstHeading = Self.line(element) }
        walkChildren(
            element, prose: prose && !isHeading && name != "a", superscript: superscript || name == "sup")
        if isBlock { buffer.paragraphBreak() }
    }

    /// A footnote reference without semantics: a link or `sup` holding only "12",
    /// "[12]" or "*". Plain numbers count only where they cannot be content, so
    /// "chapter <a>3</a>" and "m<sup>2</sup>" survive.
    private func isNoteMarker(_ element: XMLElement, name: String, superscript: Bool) -> Bool {
        let isLocalLink = name == "a" && element.value("href")?.contains("#") == true
        guard isLocalLink || name == "sup",
            let text = element.stringValue?.singleLine, text.count <= 6
        else { return false }
        if text.matches(regex: #"^(?:\[\d{1,4}\]|[*†‡§↩]+\x{FE0E}?|[\[(][*†‡§]+[\])])$"#) { return true }
        guard text.matches(regex: #"^(?:\d{1,4}|\(\d{1,4}\))$"#) else { return false }
        if isLocalLink {
            if superscript || !element.descendants("sup").isEmpty { return true }
            // "word.<a>3</a>" is a note; "(<a>1984</a>)", "Fig.<a>3</a>" and
            // "3:<a>16</a>" are not.
            let before = String(buffer.text.suffix(8))
            return buffer.isGlued && before.matches(regex: #"[\p{L}.,;:!?…"”“»’)]$"#)
                && !before.matches(regex: #"(?i)(?<![\p{L}\d])(?:\d{1,3}[.,;:]|(?:\p{L}|figs?|eqs?|abb|tab|nos?|nr|vol|bd|ch|chap|kap|sect?|abs|ziff|anm|pp|vgl|cf)\.)$"#)
        }
        if text.hasPrefix("(") || !element.descendants("a").isEmpty { return true }
        return String(buffer.text.suffix(4)).matches(regex: #"^\p{L}{4}$|[.,;:!?"”“»’]$"#)
    }
}
