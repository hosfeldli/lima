import Foundation

/// Typed blocks an app over MCP can send instead of (or with) Markdown,
/// written as the Notebook writes them (note-nodes.sys.mjs), so a table with
/// a board view, a task with a due date or a live embed comes out exactly as
/// if a person had made it.
public struct NoteBlockInput: Codable, Equatable, Sendable {
    public struct ColumnInput: Codable, Equatable, Sendable {
        public var name: String
        public var type: String?
        public var options: [String]?
    }
    public struct ViewInput: Codable, Equatable, Sendable {
        public var kind: String
        public var by: String?
    }
    public struct FilterInput: Codable, Equatable, Sendable {
        public var column: String
        public var op: String
        public var value: String?
    }

    /// paragraph, heading, task, list, quote, code, math, table, columns,
    /// embed, mention or divider.
    public var type: String
    public var text: String?
    public var level: Int?
    public var done: Bool?
    /// "YYYY-MM-DD" for a task.
    public var due: String?
    /// "HH:MM" for a task.
    public var time: String?
    public var items: [String]?
    public var ordered: Bool?
    public var language: String?
    public var tex: String?
    public var columns: [ColumnInput]?
    public var rows: [[String]]?
    public var view: ViewInput?
    public var filter: FilterInput?
    /// Markdown for each column of a columns block (2 or 3).
    public var content: [String]?
    /// A live embed's note title and block id.
    public var note: String?
    public var block: String?
    /// A mention: tab, folder or note, its id and the title to show.
    public var kind: String?
    public var id: String?
    public var label: String?
    /// A block id others can embed: an id, or "auto" for a new one.
    public var anchor: String?
}

public enum NoteMarkdownBuilder {
    public struct Problem: Error, CustomStringConvertible, Equatable {
        public var description: String
    }

    static func line(_ text: String?) -> String {
        (text ?? "").replacingOccurrences(of: #"\s*\n\s*"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }
    static func cell(_ text: String) -> String { line(text).replacingOccurrences(of: "|", with: "\\|") }

    /// Markdown for `blocks`, separated by blank lines. `existing` is the
    /// note they join, so new block ids don't repeat one there.
    public static func markdown(_ blocks: [NoteBlockInput], existing: String = "") throws -> String {
        var taken = Set(NoteStructure.read(existing).anchors.map(\.id))
        func anchored(_ text: String, _ block: NoteBlockInput) throws -> String {
            guard let anchor = block.anchor, !anchor.isEmpty else { return text }
            var id = anchor
            if anchor == "auto" {
                repeat { id = NoteStructure.newAnchor(avoiding: "") } while taken.contains(id)
            } else if NoteStructure.groups(#"^[A-Za-z0-9][A-Za-z0-9-]{1,39}$"#, anchor) == nil {
                throw Problem(description: "anchor “\(anchor.prefix(40))” must be 2–40 letters, digits or dashes, or \"auto\"")
            }
            taken.insert(id)
            return "\(text) ^\(id)"
        }
        var out: [String] = []
        for (index, block) in blocks.enumerated() {
            func need(_ value: String?, _ name: String) throws -> String {
                guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    throw Problem(description: "blocks[\(index)] (\(block.type)) needs \(name)")
                }
                return value
            }
            switch block.type {
            case "paragraph":
                out.append(try anchored(line(try need(block.text, "text")), block))
            case "heading":
                let level = min(6, max(1, block.level ?? 2))
                out.append(try anchored(String(repeating: "#", count: level) + " " + line(try need(block.text, "text")), block))
            case "task":
                var text = "- [\(block.done == true ? "x" : " ")] " + line(try need(block.text, "text"))
                if let due = block.due {
                    guard NoteStructure.validDay(due) else { throw Problem(description: "blocks[\(index)] due must be a date like 2026-12-31") }
                    text += " 📅 \(due)"
                    if let time = block.time {
                        guard NoteStructure.groups(#"^([01]\d|2[0-3]):[0-5]\d$"#, time) != nil else { throw Problem(description: "blocks[\(index)] time must be like 09:30") }
                        text += " \(time)"
                    }
                }
                out.append(try anchored(text, block))
            case "list":
                let items = (block.items ?? []).map(line).filter { !$0.isEmpty }
                guard !items.isEmpty else { throw Problem(description: "blocks[\(index)] (list) needs items") }
                out.append(items.enumerated().map { (block.ordered == true ? "\($0.offset + 1)." : "-") + " " + $0.element }.joined(separator: "\n"))
            case "quote":
                out.append(try anchored(try need(block.text, "text").components(separatedBy: "\n").map { "> " + $0 }.joined(separator: "\n"), block))
            case "code":
                let language = (block.language ?? "").lowercased().filter { $0.isLetter || $0.isNumber || "+-".contains($0) }
                out.append("```\(language)\n\(block.text ?? "")\n```")
            case "math":
                out.append("$$\n\(try need(block.tex ?? block.text, "tex").trimmingCharacters(in: .whitespacesAndNewlines))\n$$")
            case "script":
                // A note script: it arrives paused, and runs only after the
                // person reviews it in Lima (docs/architecture/note-scripts.md).
                let source = try need(block.text, "text")
                guard source.count <= 100_000 else { throw Problem(description: "blocks[\(index)] (script) is longer than 100,000 characters") }
                guard !source.components(separatedBy: "\n").contains(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix("```") }) else {
                    throw Problem(description: "blocks[\(index)] (script) can't contain a ``` line")
                }
                out.append("```lima-script\n\(source)\n```")
            case "divider":
                out.append("---")
            case "embed":
                let note = line(try need(block.note, "note")).replacingOccurrences(of: #"[\[\]#|]"#, with: " ", options: .regularExpression)
                if let id = block.block, NoteStructure.groups(#"^[A-Za-z0-9][A-Za-z0-9-]{1,39}$"#, id) == nil {
                    throw Problem(description: "blocks[\(index)] block must be a block id such as ab12cd")
                }
                out.append("![[\(note)\(block.block.map { "#^\($0)" } ?? "")]]")
            case "mention":
                guard let kind = block.kind, ["tab", "folder", "note"].contains(kind) else { throw Problem(description: "blocks[\(index)] kind must be tab, folder or note") }
                let id = try need(block.id, "id")
                guard NoteStructure.groups(#"^[^\s()\[\]]{1,200}$"#, id) != nil else { throw Problem(description: "blocks[\(index)] id can't hold spaces or brackets") }
                let label = line(block.label ?? id).replacingOccurrences(of: #"[\[\]()]"#, with: " ", options: .regularExpression)
                let lead = block.text.map { line($0) + " " } ?? ""
                out.append(try anchored("\(lead)[@\(label)](lima-\(kind):\(id))", block))
            case "columns":
                let parts = (block.content ?? []).prefix(3)
                guard parts.count >= 2 else { throw Problem(description: "blocks[\(index)] (columns) needs 2 or 3 entries in content") }
                out.append(([":::columns"] + parts.enumerated().flatMap { offset, text in (offset > 0 ? [":::column"] : []) + [text.trimmingCharacters(in: .whitespacesAndNewlines)] } + [":::end"]).joined(separator: "\n"))
            case "table":
                let columns = block.columns ?? []
                guard !columns.isEmpty else { throw Problem(description: "blocks[\(index)] (table) needs columns") }
                var meta: [String: Any] = [:]
                var specs: [String: Any] = [:]
                for column in columns {
                    let type = column.type ?? "text"
                    guard NoteStructure.columnTypes.contains(type) else { throw Problem(description: "column \(column.name) type must be one of \(NoteStructure.columnTypes.joined(separator: ", "))") }
                    if type != "text" { specs[cell(column.name)] = type == "choice" ? ["type": type, "options": column.options ?? []] : ["type": type] }
                }
                if !specs.isEmpty { meta["columns"] = specs }
                if let view = block.view, view.kind != "table" {
                    guard NoteStructure.viewKinds.contains(view.kind) else { throw Problem(description: "view kind must be one of \(NoteStructure.viewKinds.joined(separator: ", "))") }
                    guard let by = view.by, columns.contains(where: { $0.name == by }) else { throw Problem(description: "a \(view.kind) view needs by: the name of a column") }
                    meta["view"] = ["kind": view.kind, "by": by]
                }
                if let filter = block.filter {
                    guard NoteStructure.filterOps.contains(filter.op) else { throw Problem(description: "filter op must be one of \(NoteStructure.filterOps.joined(separator: ", "))") }
                    meta["filter"] = ["column": filter.column, "op": filter.op, "value": filter.value ?? ""]
                }
                var lines: [String] = []
                if !meta.isEmpty {
                    let data = try JSONSerialization.data(withJSONObject: meta, options: [.sortedKeys, .withoutEscapingSlashes])
                    lines.append("<!-- lima:table \(String(decoding: data, as: UTF8.self)) -->")
                }
                lines.append("| " + columns.map { cell($0.name) }.joined(separator: " | ") + " |")
                lines.append("| " + columns.map { $0.type == "number" ? "---:" : "---" }.joined(separator: " | ") + " |")
                for row in block.rows ?? [] {
                    lines.append("| " + columns.indices.map { cell($0 < row.count ? row[$0] : "") }.joined(separator: " | ") + " |")
                }
                out.append(lines.joined(separator: "\n"))
            default:
                throw Problem(description: "blocks[\(index)] type “\(block.type.prefix(40))” isn't one of paragraph, heading, task, list, quote, code, math, table, columns, embed, mention, divider")
            }
        }
        return out.joined(separator: "\n\n")
    }
}
