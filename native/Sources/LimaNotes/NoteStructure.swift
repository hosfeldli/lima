import Foundation

/// What a note holds beyond its words, read from its Markdown: headings,
/// block anchors, tasks with due dates, typed tables and their views, math,
/// live embeds, @-mentions, columns and code. The editor writes these as
/// plain text (browser/overlay/lima/ui/note-nodes.sys.mjs has the syntax),
/// so search, sync and apps over MCP read the same note a person sees.
public enum NoteStructure {
    public struct Heading: Codable, Equatable, Sendable {
        public var level: Int
        public var text: String
        public var line: Int
        public var anchor: String?
    }

    public struct Anchor: Codable, Equatable, Sendable {
        public var id: String
        public var text: String
        public var line: Int
    }

    public struct Task: Codable, Equatable, Sendable {
        public var text: String
        public var done: Bool
        /// "YYYY-MM-DD"
        public var due: String?
        /// "HH:MM"
        public var time: String?
        public var line: Int
        public var anchor: String?
    }

    public struct Column: Codable, Equatable, Sendable {
        public var name: String
        /// text, number, date, choice or checkbox
        public var type: String
        public var options: [String]?
    }

    public struct TableView: Codable, Equatable, Sendable {
        /// table, list, board or calendar
        public var kind: String
        /// The column a board groups by or a calendar places rows by.
        public var by: String?
    }

    public struct TableFilter: Codable, Equatable, Sendable {
        public var column: String
        public var op: String
        public var value: String
    }

    public struct Table: Codable, Equatable, Sendable {
        public var line: Int
        public var columns: [Column]
        public var rows: [[String]]
        public var view: TableView
        public var filter: TableFilter?
    }

    public struct Math: Codable, Equatable, Sendable {
        public var tex: String
        public var display: Bool
        public var line: Int
    }

    public struct Embed: Codable, Equatable, Sendable {
        public var note: String
        public var block: String?
        public var line: Int
    }

    public struct Mention: Codable, Equatable, Sendable {
        /// tab, folder or note
        public var kind: String
        public var id: String
        public var label: String
        public var line: Int
    }

    public struct Columns: Codable, Equatable, Sendable {
        public var line: Int
        public var count: Int
    }

    public struct Code: Codable, Equatable, Sendable {
        public var language: String
        public var line: Int
        public var lines: Int
    }

    public struct Summary: Codable, Equatable, Sendable {
        public var outline: [Heading] = []
        public var anchors: [Anchor] = []
        public var tasks: [Task] = []
        public var tables: [Table] = []
        public var math: [Math] = []
        public var embeds: [Embed] = []
        public var mentions: [Mention] = []
        public var columns: [Columns] = []
        public var code: [Code] = []
    }

    public static let columnTypes = ["text", "number", "date", "choice", "checkbox"]
    public static let viewKinds = ["table", "list", "board", "calendar"]
    public static let filterOps = ["is", "is not", "contains", "is empty", "is not empty", ">", "<", "before", "after", "checked", "unchecked"]

    // MARK: Reading

    static func groups(_ pattern: String, _ text: String, options: NSRegularExpression.Options = []) -> [String?]? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } }
    }

    static func all(_ pattern: String, _ text: String) -> [[String?]] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).map { match in
            (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } }
        }
    }

    static let anchorPattern = #"\s\^([A-Za-z0-9][A-Za-z0-9-]{1,39})\s*$"#
    static let prefixPattern = #"^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)?"#

    /// A line without its trailing ` ^id`, and the id.
    public static func splitAnchor(_ line: String) -> (text: String, id: String?) {
        guard let found = groups(anchorPattern, line), let id = found[1],
              let range = line.range(of: anchorPattern, options: .regularExpression) else { return (line, nil) }
        return (String(line[..<range.lowerBound]), id)
    }

    /// A task's words, due date and time: `Send 📅 2026-12-12 14:00`.
    public static func taskDue(_ text: String) -> (text: String, due: String?, time: String?) {
        let pattern = #"\s*(?:📅|📆|\bdue:)\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?\s*$"#
        guard let found = groups(pattern, text), let due = found[1], validDay(due),
              let range = text.range(of: pattern, options: .regularExpression) else { return (text, nil, nil) }
        var time: String?
        if let raw = found[2], groups(#"^([01]?\d|2[0-3]):[0-5]\d$"#, raw) != nil { time = raw.count == 4 ? "0" + raw : raw }
        return (String(text[..<range.lowerBound]), due, time)
    }

    static func validDay(_ iso: String) -> Bool {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        guard let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return false }
        let back = calendar.dateComponents([.year, .month, .day], from: date)
        return back.year == parts[0] && back.month == parts[1] && back.day == parts[2]
    }

    /// Inline `$…$` math by Pandoc's rule (a non-space inside each $, no
    /// digit after the closing one), so "$5 and $10" stays text.
    public static func inlineMath(_ text: String) -> [String] {
        let chars = Array(text)
        var out: [String] = []
        var i = 0
        func at(_ index: Int) -> Character? { index >= 0 && index < chars.count ? chars[index] : nil }
        while i < chars.count {
            defer { i += 1 }
            guard chars[i] == "$", at(i + 1) != "$", at(i - 1) != "$", at(i - 1) != "\\", let next = at(i + 1), !next.isWhitespace else { continue }
            var j = i + 1
            while j < chars.count, j - i <= 1000 {
                if chars[j] == "\n" { break }
                if chars[j] == "$", chars[j - 1] != "\\" {
                    if chars[j - 1].isWhitespace || at(j + 1)?.isNumber == true || at(j + 1) == "$" { break }
                    out.append(String(chars[(i + 1)..<j]))
                    i = j
                    break
                }
                j += 1
            }
        }
        return out
    }

    /// A table row's cells; `\|` is a pipe inside a cell.
    static func cells(_ line: String) -> [String] {
        var text = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\\|", with: "\u{0}")
        if text.hasPrefix("|") { text.removeFirst() }
        if text.hasSuffix("|") { text.removeLast() }
        return text.components(separatedBy: "|").map { $0.replacingOccurrences(of: "\u{0}", with: "|").trimmingCharacters(in: .whitespaces) }
    }

    static func isTableRule(_ line: String) -> Bool {
        groups(#"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$"#, line) != nil && line.contains("-")
    }

    static func tableStarts(_ lines: [String], _ index: Int) -> Bool {
        index + 1 < lines.count && lines[index].contains("|") && isTableRule(lines[index + 1])
            && cells(lines[index]).count == cells(lines[index + 1]).count
    }

    /// The table metadata on a `<!-- lima:table {…} -->` line.
    static func tableMeta(_ line: String) -> [String: Any]? {
        guard let found = groups(#"^\s*<!--\s*lima:table\s+(\{.*\})\s*-->\s*$"#, line), let json = found[1],
              let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return nil }
        return object
    }

    static func table(at line: Int, headers: [String], rows: [[String]], meta: [String: Any]?) -> Table {
        let specs = meta?["columns"] as? [String: Any] ?? [:]
        let columns = headers.map { name -> Column in
            let spec = specs[name] as? [String: Any]
            let type = (spec?["type"] as? String).flatMap { columnTypes.contains($0) ? $0 : nil } ?? "text"
            return Column(name: name, type: type, options: type == "choice" ? (spec?["options"] as? [Any])?.map { "\($0)" } ?? [] : nil)
        }
        let view = meta?["view"] as? [String: Any]
        let kind = (view?["kind"] as? String).flatMap { viewKinds.contains($0) ? $0 : nil } ?? "table"
        var filter: TableFilter?
        if let raw = meta?["filter"] as? [String: Any], let column = raw["column"] as? String, let op = raw["op"] as? String, filterOps.contains(op) {
            filter = TableFilter(column: column, op: op, value: raw["value"].map { "\($0)" } ?? "")
        }
        return Table(line: line, columns: columns, rows: rows.map { row in headers.indices.map { $0 < row.count ? row[$0] : "" } },
                     view: TableView(kind: kind, by: kind == "table" ? nil : view?["by"] as? String), filter: filter)
    }

    /// Everything structured in a note's Markdown.
    public static func read(_ markdown: String) -> Summary {
        var summary = Summary()
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            // Code: its language and size; nothing inside counts.
            if trimmed.hasPrefix("```") {
                let language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces).lowercased()
                let start = i
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") { i += 1 }
                summary.code.append(Code(language: language, line: start, lines: max(0, min(i, lines.count) - start - 1)))
                i += 1
                continue
            }
            if trimmed.hasPrefix("$$") {
                let rest = String(trimmed.dropFirst(2))
                if rest.trimmingCharacters(in: .whitespaces).hasSuffix("$$"), rest.trimmingCharacters(in: .whitespaces).count > 2 {
                    summary.math.append(Math(tex: String(rest.trimmingCharacters(in: .whitespaces).dropLast(2)).trimmingCharacters(in: .whitespaces), display: true, line: i))
                    i += 1
                    continue
                }
                var body = rest.trimmingCharacters(in: .whitespaces).isEmpty ? [] : [rest]
                let start = i
                i += 1
                while i < lines.count {
                    let candidate = lines[i].trimmingCharacters(in: .whitespaces)
                    if candidate.hasSuffix("$$") { let head = String(candidate.dropLast(2)); if !head.trimmingCharacters(in: .whitespaces).isEmpty { body.append(head) }; break }
                    body.append(lines[i]); i += 1
                }
                summary.math.append(Math(tex: body.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines), display: true, line: start))
                i += 1
                continue
            }
            if let embed = groups(#"^\s*!\[\[([^\[\]\n#|]{1,200})(?:#\^([A-Za-z0-9][A-Za-z0-9-]{1,39}))?\]\]\s*$"#, line), let note = embed[1] {
                summary.embeds.append(Embed(note: note.trimmingCharacters(in: .whitespaces), block: embed[2], line: i))
                i += 1
                continue
            }
            if trimmed == ":::columns" {
                var count = 1, j = i + 1
                while j < lines.count, lines[j].trimmingCharacters(in: .whitespaces) != ":::end" {
                    if lines[j].trimmingCharacters(in: .whitespaces) == ":::column" { count += 1 }
                    j += 1
                }
                summary.columns.append(Columns(line: i, count: min(3, count)))
                i += 1
                continue
            }
            // A typed table's line, or a table.
            let meta = tableStarts(lines, i + 1) ? tableMeta(line) : nil
            if meta != nil || tableStarts(lines, i) {
                let headerLine = meta != nil ? i + 1 : i
                let headers = cells(lines[headerLine])
                var rows: [[String]] = []
                var j = headerLine + 2
                while j < lines.count, lines[j].contains("|"), !tableStarts(lines, j) { rows.append(cells(lines[j])); j += 1 }
                summary.tables.append(table(at: i, headers: headers, rows: rows, meta: meta))
                i = j
                continue
            }
            readLine(line, index: i, into: &summary)
            i += 1
        }
        return summary
    }

    static func plainHeading(_ text: String) -> String {
        text.replacingOccurrences(of: #"\*\*|~~|[*`]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\[@?([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    static func readLine(_ line: String, index: Int, into summary: inout Summary) {
        let (body, anchor) = splitAnchor(line)
        if let heading = groups(#"^(#{1,6})\s+(.*)$"#, body), let hashes = heading[1], let words = heading[2] {
            let text = plainHeading(words)
            if !text.isEmpty { summary.outline.append(Heading(level: hashes.count, text: text, line: index, anchor: anchor)) }
        }
        if let id = anchor {
            let text = body.replacingOccurrences(of: prefixPattern, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            summary.anchors.append(Anchor(id: id, text: text, line: index))
        }
        if let task = groups(#"^\s*(?:[-*+]|\d+\.)\s+\[( |x|X)\]\s+(.*)$"#, body), let mark = task[1], let words = task[2] {
            let due = taskDue(words)
            summary.tasks.append(Task(text: due.text.trimmingCharacters(in: .whitespaces), done: mark.lowercased() == "x", due: due.due, time: due.time, line: index, anchor: anchor))
        }
        let outsideCode = body.replacingOccurrences(of: #"`[^`]*`"#, with: "", options: .regularExpression)
        for tex in inlineMath(outsideCode) { summary.math.append(Math(tex: tex, display: false, line: index)) }
        for found in all(#"\[@([^\]]*)\]\(lima-(tab|folder|note):([^\s()\[\]]{1,200})\)"#, outsideCode) {
            if let label = found[1], let kind = found[2], let id = found[3] { summary.mentions.append(Mention(kind: kind, id: id, label: label, line: index)) }
        }
    }

    // MARK: Search

    /// The note's text for search: the words people see, not the syntax
    /// around them (a typed table's line, a mention's address, block ids).
    /// `[[links]]` stay, so links and backlinks read the same text.
    public static func searchText(_ markdown: String) -> String {
        guard markdown.contains("lima-") || markdown.contains("^") || markdown.contains("<!--") else { return markdown }
        return markdown.components(separatedBy: "\n").compactMap { line -> String? in
            if tableMeta(line) != nil { return nil }
            var text = splitAnchor(line).text
            text = text.replacingOccurrences(of: #"\[@([^\]]*)\]\(lima-(?:tab|folder|note):[^\s()\[\]]{1,200}\)"#, with: "$1", options: .regularExpression)
            return text
        }.joined(separator: "\n")
    }

    // MARK: Ids

    /// A new block id: six letters and digits not already in `markdown`.
    public static func newAnchor(avoiding markdown: String) -> String {
        let alphabet = Array("abcdefghijkmnpqrstuvwxyz23456789")
        let taken = Set(read(markdown).anchors.map(\.id))
        while true {
            let id = String((0..<6).map { _ in alphabet.randomElement()! })
            if !taken.contains(id) { return id }
        }
    }
}
