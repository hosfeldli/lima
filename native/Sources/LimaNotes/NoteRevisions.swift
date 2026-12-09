import Foundation

/// A note's earlier version compared with now, paragraph by paragraph, and
/// putting back one paragraph from it. A paragraph is a run of lines between
/// blank lines; a code fence or `$$` math block is one paragraph however
/// many blank lines it holds. The Notebook's Version History draws these
/// changes (marking the words in note-diff.sys.mjs) and apps over MCP read
/// them with `notes_revisions` and restore one with `notes_restore_paragraph`.
public enum NoteRevisions {
    public struct Paragraph: Equatable, Sendable {
        public var text: String
        /// Lines it spans in the note, start..<end.
        public var start: Int
        public var end: Int
    }

    public struct Change: Codable, Equatable, Sendable {
        /// Which change this is (0, 1, …), as notes_restore_paragraph takes it.
        public var index: Int
        /// changed, added (only in the note now) or removed (only in the version)
        public var kind: String
        /// The paragraph in the earlier version.
        public var before: String?
        /// The paragraph in the note now.
        public var after: String?
        /// The line it starts on now (or where it would go back).
        public var line: Int
    }

    /// The note's paragraphs, in order.
    public static func paragraphs(_ markdown: String) -> [Paragraph] {
        let lines = markdown.components(separatedBy: "\n")
        var out: [Paragraph] = []
        var i = 0
        while i < lines.count {
            if lines[i].trimmingCharacters(in: .whitespaces).isEmpty { i += 1; continue }
            let start = i
            var fence: String?
            while i < lines.count {
                let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
                if let open = fence {
                    if (open == "```" && trimmed.hasPrefix("```")) || (open == "$$" && trimmed.hasSuffix("$$") && i > start) { fence = nil }
                    i += 1
                    continue
                }
                if trimmed.isEmpty { break }
                if trimmed.hasPrefix("```") { fence = "```" }
                else if trimmed.hasPrefix("$$"), !(trimmed.count > 4 && trimmed.hasSuffix("$$")) { fence = "$$" }
                i += 1
            }
            out.append(Paragraph(text: lines[start..<i].joined(separator: "\n"), start: start, end: i))
        }
        return out
    }

    /// What differs between an earlier version and now. Unchanged
    /// paragraphs are left out; a removed paragraph followed by an added one
    /// in the same place is one change.
    public static func changes(from old: String, to new: String) -> [Change] {
        let a = paragraphs(old), b = paragraphs(new)
        let x = a.map(\.text), y = b.map(\.text)
        // Longest common subsequence over paragraphs.
        var table = Array(repeating: Array(repeating: 0, count: y.count + 1), count: x.count + 1)
        if !x.isEmpty, !y.isEmpty {
            for i in stride(from: x.count - 1, through: 0, by: -1) {
                for j in stride(from: y.count - 1, through: 0, by: -1) {
                    table[i][j] = x[i] == y[j] ? table[i + 1][j + 1] + 1 : max(table[i + 1][j], table[i][j + 1])
                }
            }
        }
        var steps: [(kind: Character, a: Int?, b: Int?)] = []
        var i = 0, j = 0
        while i < x.count || j < y.count {
            if i < x.count, j < y.count, x[i] == y[j] { steps.append(("=", i, j)); i += 1; j += 1 }
            else if i < x.count, j >= y.count || table[i + 1][j] >= table[i][j + 1] { steps.append(("-", i, nil)); i += 1 }
            else { steps.append(("+", nil, j)); j += 1 }
        }
        var out: [Change] = []
        var k = 0
        // Where a paragraph goes back: before the next paragraph now.
        func lineNow(after step: Int) -> Int {
            for s in steps[step...] { if let at = s.b { return b[at].start } }
            return (b.last?.end ?? 0) + (b.isEmpty ? 0 : 1)
        }
        while k < steps.count {
            if steps[k].kind == "=" { k += 1; continue }
            var removed: [Int] = [], added: [Int] = []
            let first = k
            while k < steps.count, steps[k].kind != "=" {
                if let at = steps[k].a { removed.append(at) }
                if let at = steps[k].b { added.append(at) }
                k += 1
            }
            for pair in 0..<max(removed.count, added.count) {
                let before = pair < removed.count ? a[removed[pair]].text : nil
                let after = pair < added.count ? b[added[pair]].text : nil
                let kind = before != nil && after != nil ? "changed" : before != nil ? "removed" : "added"
                let line = pair < added.count ? b[added[pair]].start : added.isEmpty ? lineNow(after: first) : b[added.last!].end + 1
                out.append(Change(index: out.count, kind: kind, before: before, after: after, line: line))
            }
        }
        return out
    }

    /// The note now with one change undone: a changed paragraph reads as it
    /// did, an added one goes, a removed one comes back where it was. Every
    /// other line stays exactly as it is. Nil when there's no such change.
    public static func restore(_ index: Int, from old: String, into current: String) -> String? {
        let all = changes(from: old, to: current)
        guard index >= 0, index < all.count else { return nil }
        let change = all[index]
        var lines = current.components(separatedBy: "\n")
        let now = paragraphs(current)
        switch change.kind {
        case "changed", "added":
            guard let paragraph = now.first(where: { $0.start == change.line && $0.text == change.after }) else { return nil }
            if change.kind == "changed" {
                lines.replaceSubrange(paragraph.start..<paragraph.end, with: (change.before ?? "").components(separatedBy: "\n"))
            } else {
                // The paragraph and the blank line after it (or before it, at the end).
                var start = paragraph.start, end = paragraph.end
                if end < lines.count, lines[end].trimmingCharacters(in: .whitespaces).isEmpty { end += 1 }
                else if start > 0, lines[start - 1].trimmingCharacters(in: .whitespaces).isEmpty { start -= 1 }
                lines.removeSubrange(start..<end)
            }
        default:
            let text = (change.before ?? "").components(separatedBy: "\n")
            if change.line < lines.count, !now.isEmpty, change.line <= (now.last?.start ?? 0) {
                lines.insert(contentsOf: text + [""], at: change.line)
            } else {
                // At the end, after a blank line; a final line break stays.
                var trailing = false
                while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { trailing = true; lines.removeLast() }
                lines += (lines.isEmpty ? [] : [""]) + text + (trailing ? [""] : [])
            }
        }
        return lines.joined(separator: "\n")
    }
}

extension NotesService {
    /// What changed between version `revision` and now.
    public func changes(_ id: String, since revision: Int) async throws -> [NoteRevisions.Change] {
        guard let version = try await version(id, revision: revision) else { throw NoteEditError.undoNoLongerApplicable("that version is gone") }
        return NoteRevisions.changes(from: version.markdown, to: try get(id).markdown)
    }

    /// Puts back one paragraph from version `revision` as one undoable edit.
    @discardableResult
    public func restoreParagraph(_ id: String, revision: Int, change: Int, author: EditAuthor, baseRevision: Int? = nil) async throws -> Note {
        guard let version = try await version(id, revision: revision) else { throw NoteEditError.undoNoLongerApplicable("that version is gone") }
        let current = try get(id)
        if let baseRevision, baseRevision != current.revision { throw NoteEditError.revisionConflict(expected: baseRevision, actual: current.revision) }
        guard let restored = NoteRevisions.restore(change, from: version.markdown, into: current.markdown) else {
            throw NoteEditError.undoNoLongerApplicable("there's no change \(change) between that version and the note now")
        }
        return try await apply([.setMarkdown(restored)], to: id, author: author, baseRevision: current.revision)
    }
}
