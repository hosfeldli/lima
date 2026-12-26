import Foundation

/// The editor's edits as plain functions of the text, so they can be tested
/// without a text view. Ranges and offsets are UTF-16, as UITextView counts.
enum NoteEditing {
    struct Edit: Equatable, Sendable {
        /// What to replace…
        var range: NSRange
        /// …with this…
        var replacement: String
        /// …and where the cursor goes after.
        var cursor: Int
    }

    static let checklistMarker = #"^(\s*)[-*+] \[([ xX])\] "#

    /// The list marker a line starts with: "- ", "- [ ] ", "3. ", "> ", indented or not.
    static func listMarker(_ line: String) -> String? {
        let patterns = [#"^\s*[-*+] \[[ xX]\] "#, #"^\s*[-*+] "#, #"^\s*\d+[.)] "#, #"^> "#]
        for pattern in patterns {
            if let found = line.range(of: pattern, options: .regularExpression) { return String(line[found]) }
        }
        return nil
    }

    /// The marker for the item after one: the next number, an open box.
    static func nextMarker(_ marker: String) -> String {
        if let found = marker.range(of: #"\d+"#, options: .regularExpression), let number = Int(marker[found]) {
            return marker.replacingCharacters(in: found, with: String(number + 1))
        }
        return marker.replacingOccurrences(of: "[x]", with: "[ ]").replacingOccurrences(of: "[X]", with: "[ ]")
    }

    /// Return at `cursor`: on a list item it starts the next item; on an empty
    /// item it ends the list (the marker goes and the line is left empty).
    /// nil when Return should just be a new line.
    static func returnKey(in text: String, cursor: Int) -> Edit? {
        let source = text as NSString
        guard cursor <= source.length else { return nil }
        let line = source.lineRange(for: NSRange(location: cursor, length: 0))
        let before = source.substring(with: NSRange(location: line.location, length: cursor - line.location))
        guard let marker = listMarker(before) else { return nil }
        if before.trimmingCharacters(in: .whitespaces) == marker.trimmingCharacters(in: .whitespaces) {
            // An empty item: Return ends the list.
            return Edit(range: NSRange(location: line.location, length: cursor - line.location), replacement: "", cursor: line.location)
        }
        let next = "\n" + nextMarker(marker)
        return Edit(range: NSRange(location: cursor, length: 0), replacement: next, cursor: cursor + (next as NSString).length)
    }

    /// The box of the checklist item on the line holding `offset` ("[ ]" or "[x]"), if it is one.
    static func checkbox(in text: String, near offset: Int) -> NSRange? {
        let source = text as NSString
        guard offset <= source.length else { return nil }
        let line = source.lineRange(for: NSRange(location: min(offset, source.length), length: 0))
        let lineText = source.substring(with: line)
        guard let expression = try? NSRegularExpression(pattern: checklistMarker),
              let match = expression.firstMatch(in: lineText, range: NSRange(location: 0, length: (lineText as NSString).length)) else { return nil }
        let box = NSRange(location: line.location + match.range(at: 2).location - 1, length: 3)
        return box
    }

    /// Whether a tap at `offset` is on a checklist item's box (or its dash), so
    /// it should tick it rather than move the cursor.
    static func tapTicks(in text: String, at offset: Int) -> Bool {
        guard let box = checkbox(in: text, near: offset) else { return false }
        let lineStart = (text as NSString).lineRange(for: NSRange(location: box.location, length: 0)).location
        return offset >= lineStart && offset <= NSMaxRange(box) + 1
    }

    /// Ticks an open item or opens a ticked one.
    static func toggleCheckbox(in text: String, near offset: Int) -> Edit? {
        guard let box = checkbox(in: text, near: offset) else { return nil }
        let mark = (text as NSString).substring(with: box)
        return Edit(range: box, replacement: mark == "[ ]" ? "[x]" : "[ ]", cursor: offset)
    }

    // MARK: Dictation

    /// Whether dictation at `location` starts a sentence: at the start, after
    /// a sentence's end, a line break or a list marker.
    static func startsSentence(in text: String, at location: Int) -> Bool {
        let source = text as NSString
        let line = source.lineRange(for: NSRange(location: min(location, source.length), length: 0))
        let before = source.substring(with: NSRange(location: line.location, length: min(location, source.length) - line.location))
        let trimmed = before.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return true }
        if let marker = listMarker(before), trimmed == marker.trimmingCharacters(in: .whitespaces) { return true }
        if trimmed.range(of: #"^#{1,6}$"#, options: .regularExpression) != nil { return true }
        return trimmed.last.map { ".?!:".contains($0) } ?? true
    }

    /// The cleaned dictation as it goes in at `range`: a space between it and
    /// the words around it, and a list item on its own line.
    static func spaced(_ dictated: String, in text: String, replacing range: NSRange) -> String {
        guard !dictated.isEmpty else { return "" }
        let source = text as NSString
        var out = dictated
        let previous = range.location > 0 ? source.substring(with: NSRange(location: range.location - 1, length: 1)) : ""
        let next = NSMaxRange(range) < source.length ? source.substring(with: NSRange(location: NSMaxRange(range), length: 1)) : ""
        let startsBlock = out.hasPrefix("\n") || out.hasPrefix("- ")
        if out.hasPrefix("- "), !previous.isEmpty, previous != "\n" {
            out = "\n" + out
        } else if !previous.isEmpty, previous != " ", previous != "\n", previous != "\t", !startsBlock,
                  !(out.first.map { ",.?!:;".contains($0) } ?? false) {
            out = " " + out
        }
        if !next.isEmpty, next != " ", next != "\n", !",.?!:;".contains(next), !out.hasSuffix("\n") { out += " " }
        return out
    }

    /// Where a cursor at `offset` is once `edit` is made: by the same words.
    static func moved(_ offset: Int, by edit: Edit) -> Int {
        let length = (edit.replacement as NSString).length
        if offset <= edit.range.location { return offset }
        if offset >= NSMaxRange(edit.range) { return offset + length - edit.range.length }
        return edit.range.location + min(offset - edit.range.location, length)
    }

    /// The smallest edit that turns `old` into `new` (for an undoable change
    /// that keeps the scroll where it is).
    static func difference(from old: String, to new: String) -> Edit {
        let a = Array(old.utf16), b = Array(new.utf16)
        var start = 0
        while start < a.count, start < b.count, a[start] == b[start] { start += 1 }
        var endA = a.count, endB = b.count
        while endA > start, endB > start, a[endA - 1] == b[endB - 1] { endA -= 1; endB -= 1 }
        // Never split an emoji's surrogate pair.
        let low: ClosedRange<UInt16> = 0xDC00...0xDFFF
        if start > 0, start < b.count, low.contains(b[start]) || (start < a.count && low.contains(a[start])) { start -= 1 }
        while endB < b.count, endA < a.count, low.contains(b[endB]) { endA += 1; endB += 1 }
        let replacement = String(utf16CodeUnits: Array(b[start..<endB]), count: endB - start)
        return Edit(range: NSRange(location: start, length: endA - start), replacement: replacement, cursor: endB)
    }
}
