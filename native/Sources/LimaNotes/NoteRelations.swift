import Foundation

/// How notes connect: links you write (`[[Note name]]`), backlinks, shared
/// web addresses and tags, and topics two notes share — all found on this
/// Mac from the notes' own text. Suggestions stay suggestions until you
/// accept them; accepted or explicit relationships are stored separately.
public enum NoteRelations {
    public enum Kind: String, Codable, Sendable, CaseIterable {
        case references, relatedTopic, sameProject, derivedFrom, supersedes, contradicts
    }

    /// A relationship someone stated (you, or an agent with notes:write).
    public struct Explicit: Codable, Equatable, Sendable {
        public var id: String
        public var from: String
        public var to: String
        public var kind: Kind
        public var by: String
        public var at: Double
        public init(id: String = UUID().uuidString, from: String, to: String, kind: Kind, by: String, at: Double = Note.now()) {
            self.id = id; self.from = from; self.to = to; self.kind = kind; self.by = by; self.at = at
        }
    }

    public struct Related: Codable, Equatable, Sendable {
        public var noteId: String
        public var title: String
        public var kind: Kind
        /// "links here", "linked from this note", "2 shared links", "topics: sofa, linen"…
        public var reason: String
        /// True until accepted: found by Lima, not stated by anyone.
        public var suggested: Bool
        /// Outgoing (this note → that one) or incoming.
        public var outgoing: Bool
        public var relationId: String?
        /// That note links here with `[[this note's title]]`, whatever else
        /// relates them (the note's "Linked from" list).
        public var linksHere: Bool = false
        /// For a note that links here: the line that holds the link.
        public var context: String? = nil

        /// A suggestion found outside this file (notes alike in meaning).
        public static func suggestion(_ noteId: String, title: String, kind: Kind, reason: String) -> Related {
            Related(noteId: noteId, title: title, kind: kind, reason: reason, suggested: true, outgoing: true, relationId: nil)
        }
    }

    /// The line of `markdown` that links to `title` (`[[title]]`, any case),
    /// without list or heading markers, at most 160 characters.
    public static func linkContext(in markdown: String, to title: String, id: String? = nil) -> String? {
        let needle = "[[\(title.lowercased())"
        func links(_ line: Substring) -> Bool {
            let text = line.lowercased().replacingOccurrences(of: "[[ ", with: "[[").replacingOccurrences(of: " ]]", with: "]]")
            if let id, text.contains("](lima-note:\(id.lowercased()))") { return true }
            var rest = Substring(text)
            while let found = rest.range(of: needle) {
                let after = rest[found.upperBound...].trimmingCharacters(in: .whitespaces)
                if after.hasPrefix("]]") || after.hasPrefix("#") || after.hasPrefix("|") { return true }
                rest = rest[found.upperBound...]
            }
            return false
        }
        for line in stripCode(markdown).split(separator: "\n") where links(line) {
            var text = line.trimmingCharacters(in: .whitespaces)
            if let marker = text.range(of: #"^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, options: .regularExpression) { text.removeSubrange(marker) }
            text = NoteStructure.searchText(NoteStructure.splitAnchor(text).text)
            return text.count > 160 ? String(text.prefix(159)) + "…" : text
        }
        return nil
    }

    /// `[[Title]]` links in Markdown (outside code), in order, without repeats.
    public static func links(in markdown: String) -> [String] {
        var out: [String] = []
        for line in stripCode(markdown).split(separator: "\n", omittingEmptySubsequences: false) {
            var rest = Substring(line)
            while let open = rest.range(of: "[["), let close = rest[open.upperBound...].range(of: "]]") {
                // `[[Title#^block]]` (a live embed) and `[[Title|words]]` link to Title.
                var inner = rest[open.upperBound..<close.lowerBound]
                if let cut = inner.firstIndex(where: { $0 == "#" || $0 == "|" }), cut > inner.startIndex { inner = inner[..<cut] }
                let title = inner.trimmingCharacters(in: .whitespaces)
                if !title.isEmpty, title.count <= 120, !title.contains("[") , !out.contains(where: { $0.caseInsensitiveCompare(title) == .orderedSame }) { out.append(title) }
                rest = rest[close.upperBound...]
            }
        }
        return out
    }

    /// Whether Markdown @-mentions the note with this id (`[@…](lima-note:id)`).
    public static func mentionsNote(_ markdown: String, id: String) -> Bool {
        markdown.contains("lima-note:\(id))") && NoteStructure.read(markdown).mentions.contains { $0.kind == "note" && $0.id == id }
    }

    /// One note that points at another, and how: a `[[link]]`, a live
    /// embed `![[…]]` or an @-mention.
    public struct Backlink: Codable, Equatable, Sendable {
        public var noteId: String
        public var title: String
        /// link, embed or mention
        public var via: String
        /// The line that points here, without list or heading markers.
        public var context: String?
    }

    /// Every note that links to, embeds or mentions `note`, by title.
    public static func backlinks(to note: Note, among notes: [Note]) -> [Backlink] {
        let others = notes.filter { $0.id != note.id && $0.trashedAt == nil && $0.secured != true }.sorted(by: stableOrder)
        let known = Set(notes.filter { $0.trashedAt == nil }.map { $0.title.lowercased() })
        let wanted = note.title.lowercased()
        return others.compactMap { other in
            let structure = NoteStructure.read(other.markdown)
            let embeds = structure.embeds.contains { linkTitle($0.note, known: known) == wanted }
            let mentions = structure.mentions.contains { $0.kind == "note" && $0.id == note.id }
            let linked = links(in: other.markdown).contains { linkTitle($0, known: known) == wanted }
            guard embeds || mentions || linked else { return nil }
            let via = embeds ? "embed" : linked ? "link" : "mention"
            return Backlink(noteId: other.id, title: other.title, via: via, context: linkContext(in: other.markdown, to: note.title, id: note.id))
        }
    }

    /// Web addresses a note mentions, normalized.
    public static func addresses(in markdown: String) -> Set<String> {
        let pattern = try! NSRegularExpression(pattern: #"https?://[^\s)\]>"'|]+"#)
        let text = stripCode(markdown)
        var out = Set<String>()
        for match in pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text) else { continue }
            var address = text[range].lowercased()
            while let last = address.last, ".,;:!?".contains(last) { address.removeLast() }
            if address.hasPrefix("https://") { address.removeFirst(8) } else if address.hasPrefix("http://") { address.removeFirst(7) }
            if address.hasPrefix("www.") { address.removeFirst(4) }
            if let hash = address.firstIndex(of: "#") { address = String(address[..<hash]) }
            while address.hasSuffix("/") { address.removeLast() }
            if !address.isEmpty { out.insert(address) }
        }
        return out
    }

    static func stripCode(_ markdown: String) -> String {
        var inFence = false
        return markdown.split(separator: "\n", omittingEmptySubsequences: false).compactMap { line -> String? in
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") { inFence.toggle(); return nil }
            if inFence { return nil }
            return line.replacingOccurrences(of: #"`[^`]*`"#, with: "", options: .regularExpression)
        }.joined(separator: "\n")
    }

    private static let stopWordText: String = """
    a an and are as at be been but by can could did do does for from had has have he her here him his how i if in into is it its just \
    like make me more most my no not of on one or our out over she so some than that the their them then there these they this to too \
    up us use very was we were what when where which while who why will with would you your about after all also any back because before \
    being both each even first get go good great into know new now only other own same should since such take thing things through under \
    want way well work yes yet note notes todo done lima
    """
    static let stopWords: Set<String> = {
        let words: [Substring] = stopWordText.split(whereSeparator: { (c: Character) -> Bool in c == " " || c == "\n" })
        return Set<String>(words.map { String($0) })
    }()

    /// The words a note is about: frequent, not common, at least 4 letters.
    public static func keywords(_ text: String, limit: Int = 12) -> [String] {
        var counts: [String: Int] = [:]
        let words = stripCode(text).lowercased().split { !$0.isLetter && !$0.isNumber }
        for word in words where word.count >= 4 && word.count <= 24 && !stopWords.contains(String(word)) && !word.allSatisfy(\.isNumber) {
            let stem = word.hasSuffix("s") && !word.hasSuffix("ss") && word.count > 4 ? String(word.dropLast()) : String(word)
            counts[stem, default: 0] += 1
        }
        return counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.prefix(limit).map(\.key)
    }

    /// Everything related to `note`: explicit relationships first, then
    /// links and backlinks, then suggestions (shared addresses, tags and
    /// topics) that weren't dismissed.
    public static func related(to note: Note, among notes: [Note], explicit: [Explicit], dismissed: Set<String> = [], limit: Int = 30) -> [Related] {
        // Same notes in, same list out, whatever order the store keeps them in.
        let others = notes.filter { $0.id != note.id && $0.trashedAt == nil }.sorted(by: stableOrder)
        let byTitle = Dictionary(others.map { ($0.title.lowercased(), $0) }, uniquingKeysWith: { first, _ in first })
        var out: [Related] = []
        var seen = Set<String>()
        func add(_ other: Note, _ kind: Kind, _ reason: String, suggested: Bool, outgoing: Bool, relation: String? = nil) {
            guard !seen.contains(other.id) else { return }
            seen.insert(other.id)
            out.append(Related(noteId: other.id, title: other.title, kind: kind, reason: reason, suggested: suggested, outgoing: outgoing, relationId: relation))
        }
        let byId = Dictionary(others.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for relation in explicit where relation.from == note.id || relation.to == note.id {
            let outgoing = relation.from == note.id
            guard let other = byId[outgoing ? relation.to : relation.from] else { continue }
            add(other, relation.kind, label(relation.kind, outgoing: outgoing), suggested: false, outgoing: outgoing, relation: relation.id)
        }
        let text = note.searchableText
        let known = Set(notes.map { $0.title.lowercased() })
        for title in links(in: text) { if let other = byTitle[linkTitle(title, known: known)] { add(other, .references, "linked from this note", suggested: false, outgoing: true) } }
        for other in others where mentionsNote(other.markdown, id: note.id) || links(in: other.searchableText).contains(where: { linkTitle($0, known: known) == note.title.lowercased() }) {
            add(other, .references, "links here", suggested: false, outgoing: false)
            // Already listed for another reason (it's linked from here too):
            // it still links here.
            if let index = out.firstIndex(where: { $0.noteId == other.id }) {
                out[index].linksHere = true
                out[index].context = linkContext(in: other.markdown, to: note.title, id: note.id)
            }
        }
        // Suggestions, strongest first.
        let mine = addresses(in: text)
        let myWords = Set(keywords(text))
        let myTags = Set(note.tags.filter { $0 != ResearchBoard.tag })
        var scored: [(Note, Kind, String, Double)] = []
        for other in others where !seen.contains(other.id) && !dismissed.contains(other.id) {
            let otherText = other.searchableText
            let shared = mine.intersection(addresses(in: otherText))
            let tags = myTags.intersection(other.tags)
            let words = myWords.intersection(keywords(otherText))
            if !shared.isEmpty { scored.append((other, .relatedTopic, shared.count == 1 ? "both link to \(shared.first!.split(separator: "/").first ?? "")" : "\(shared.count) shared links", 10 + Double(shared.count))) }
            else if !tags.isEmpty { scored.append((other, .sameProject, "both tagged \(tags.sorted().prefix(2).joined(separator: ", "))", 6 + Double(tags.count))) }
            else if words.count >= 2 { scored.append((other, .relatedTopic, "topics: \(words.sorted().prefix(3).joined(separator: ", "))", Double(words.count))) }
        }
        for (other, kind, reason, _) in scored.sorted(by: { $0.3 != $1.3 ? $0.3 > $1.3 : stableOrder($0.0, $1.0) }).prefix(max(0, limit - out.count)) {
            add(other, kind, reason, suggested: true, outgoing: true)
        }
        return Array(out.prefix(limit))
    }

    static func label(_ kind: Kind, outgoing: Bool) -> String {
        switch (kind, outgoing) {
        case (.references, true): "this note refers to it"
        case (.references, false): "refers to this note"
        case (.relatedTopic, _): "related topic"
        case (.sameProject, _): "same project"
        case (.derivedFrom, true): "this note was made from it"
        case (.derivedFrom, false): "made from this note"
        case (.supersedes, true): "this note replaces it"
        case (.supersedes, false): "replaces this note"
        case (.contradicts, _): "disagrees — worth a look"
        }
    }

    /// Title, then id: the order ties break in, so results never depend on
    /// how the store happens to list notes.
    public static func stableOrder(_ a: Note, _ b: Note) -> Bool {
        let order = a.title.localizedCaseInsensitiveCompare(b.title)
        return order != .orderedSame ? order == .orderedAscending : a.id < b.id
    }

    // MARK: Broken links

    /// A `[[Title]]` that names no note, with the closest title there is.
    public struct BrokenLink: Codable, Equatable, Sendable {
        public var noteId: String
        public var noteTitle: String
        public var target: String
        public var suggestionId: String?
        public var suggestion: String?
    }

    /// Links in `notes` (or only in `only`) that point at no note. A note
    /// in the trash still counts as missing; one in the archive doesn't.
    public static func brokenLinks(among notes: [Note], only: String? = nil) -> [BrokenLink] {
        let live = notes.filter { $0.trashedAt == nil }.sorted(by: stableOrder)
        let titles = Set(live.map { $0.title.lowercased() })
        var out: [BrokenLink] = []
        for note in live where only == nil || note.id == only {
            for target in links(in: note.markdown) where !titles.contains(linkTitle(target, known: titles)) {
                let closest = closestTitle(to: target, among: live.filter { $0.id != note.id && $0.kind == .classic })
                out.append(BrokenLink(noteId: note.id, noteTitle: note.title, target: target, suggestionId: closest?.id, suggestion: closest?.title))
            }
        }
        return out
    }

    /// The lowercased title a `[[link]]` names: the whole target when a note
    /// has that title, else the part after the last "/" (the Notebook writes
    /// `[[Folder/Title]]` for a title several notes share).
    public static func linkTitle(_ target: String, known: Set<String>) -> String {
        let lowered = target.trimmingCharacters(in: .whitespaces).lowercased()
        guard !known.contains(lowered), let slash = lowered.lastIndex(of: "/") else { return lowered }
        return String(lowered[lowered.index(after: slash)...]).trimmingCharacters(in: .whitespaces)
    }

    /// The note whose title is nearest `title`: same words in another case
    /// or order, a title that starts the same way, or a few letters apart.
    static func closestTitle(to title: String, among notes: [Note]) -> Note? {
        let wanted = normalized(title)
        guard !wanted.isEmpty else { return nil }
        var best: (Note, Double)?
        for note in notes {
            let candidate = normalized(note.title)
            guard !candidate.isEmpty else { continue }
            var score: Double
            if candidate == wanted { score = 0 }
            else if Set(candidate.split(separator: " ")) == Set(wanted.split(separator: " ")) { score = 0.05 }
            else if candidate.hasPrefix(wanted) || wanted.hasPrefix(candidate) { score = 0.2 }
            else { score = Double(distance(candidate, wanted)) / Double(max(candidate.count, wanted.count)) }
            if score <= 0.34, best == nil || score < best!.1 { best = (note, score) }
        }
        return best?.0
    }

    static func normalized(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }

    /// Levenshtein distance, for short titles.
    static func distance(_ a: String, _ b: String) -> Int {
        let a = Array(a.prefix(120)), b = Array(b.prefix(120))
        if a.isEmpty || b.isEmpty { return max(a.count, b.count) }
        var previous = Array(0...b.count)
        for i in 1...a.count {
            var current = [i] + Array(repeating: 0, count: b.count)
            for j in 1...b.count {
                current[j] = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1))
            }
            previous = current
        }
        return previous[b.count]
    }

    /// Rewrites `[[old]]` (any case, spaces inside allowed) as `[[new]]`,
    /// outside code. Used when notes merge or a broken link is repaired.
    public static func retarget(_ markdown: String, from old: String, to new: String) -> String {
        let escaped = NSRegularExpression.escapedPattern(for: old.trimmingCharacters(in: .whitespaces))
        guard let pattern = try? NSRegularExpression(pattern: #"\[\[\s*"# + escaped + #"\s*\]\]"#, options: [.caseInsensitive]) else { return markdown }
        var inFence = false
        return markdown.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            let text = String(line)
            if text.trimmingCharacters(in: .whitespaces).hasPrefix("```") { inFence.toggle(); return text }
            if inFence { return text }
            return pattern.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text),
                                                    withTemplate: NSRegularExpression.escapedTemplate(for: "[[\(new)]]"))
        }.joined(separator: "\n")
    }

    // MARK: The whole Notebook

    public struct GraphNode: Codable, Equatable, Sendable { public var id: String; public var title: String; public var links: Int }
    public struct GraphEdge: Codable, Equatable, Sendable { public var from: String; public var to: String; public var kind: Kind }

    /// Every note that links or is linked, and the links and stated
    /// relationships between them. Suggestions are left out.
    public static func notebookGraph(_ notes: [Note], explicit: [Explicit], limit: Int = 400) -> (nodes: [GraphNode], edges: [GraphEdge]) {
        let live = notes.filter { $0.trashedAt == nil }.sorted(by: stableOrder)
        let byTitle = Dictionary(live.map { ($0.title.lowercased(), $0.id) }, uniquingKeysWith: { first, _ in first })
        let known = Set(byTitle.keys)
        let ids = Set(live.map(\.id))
        var edges: [GraphEdge] = []
        var seen = Set<String>()
        for note in live {
            for title in links(in: note.markdown) {
                guard let target = byTitle[linkTitle(title, known: known)], target != note.id, seen.insert("\(note.id)>\(target)").inserted else { continue }
                edges.append(GraphEdge(from: note.id, to: target, kind: .references))
            }
        }
        for relation in explicit.sorted(by: { $0.id < $1.id }) where ids.contains(relation.from) && ids.contains(relation.to) {
            guard seen.insert("\(relation.from)>\(relation.to)").inserted else { continue }
            edges.append(GraphEdge(from: relation.from, to: relation.to, kind: relation.kind))
        }
        var degree: [String: Int] = [:]
        for edge in edges { degree[edge.from, default: 0] += 1; degree[edge.to, default: 0] += 1 }
        let kept = live.filter { degree[$0.id] != nil }
            .sorted { (degree[$0.id]!, $1.title) > (degree[$1.id]!, $0.title) }
            .prefix(limit)
        let keptIDs = Set(kept.map(\.id))
        return (kept.map { GraphNode(id: $0.id, title: $0.title, links: degree[$0.id] ?? 0) },
                edges.filter { keptIDs.contains($0.from) && keptIDs.contains($0.to) })
    }

    /// Notes that mention a web address (normalized like `addresses`), for
    /// the toolbar's "notes about this page".
    public static func notes(mentioning url: String, among notes: [Note]) -> [Note] {
        guard let wanted = addresses(in: url).first else { return [] }
        return notes.filter { $0.trashedAt == nil && $0.secured != true && addresses(in: $0.searchableText).contains(wanted) }
            .sorted { $0.modifiedAt > $1.modifiedAt }
    }
}
