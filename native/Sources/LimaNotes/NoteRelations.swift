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
    }

    /// The line of `markdown` that links to `title` (`[[title]]`, any case),
    /// without list or heading markers, at most 160 characters.
    public static func linkContext(in markdown: String, to title: String) -> String? {
        let needle = "[[\(title.lowercased())]]"
        for line in stripCode(markdown).split(separator: "\n") where line.lowercased().replacingOccurrences(of: "[[ ", with: "[[").replacingOccurrences(of: " ]]", with: "]]").contains(needle) {
            var text = line.trimmingCharacters(in: .whitespaces)
            if let marker = text.range(of: #"^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, options: .regularExpression) { text.removeSubrange(marker) }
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
                let title = rest[open.upperBound..<close.lowerBound].trimmingCharacters(in: .whitespaces)
                if !title.isEmpty, title.count <= 120, !title.contains("[") , !out.contains(where: { $0.caseInsensitiveCompare(title) == .orderedSame }) { out.append(title) }
                rest = rest[close.upperBound...]
            }
        }
        return out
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
        let others = notes.filter { $0.id != note.id && $0.trashedAt == nil }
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
        for title in links(in: text) { if let other = byTitle[title.lowercased()] { add(other, .references, "linked from this note", suggested: false, outgoing: true) } }
        for other in others where links(in: other.searchableText).contains(where: { $0.caseInsensitiveCompare(note.title) == .orderedSame }) {
            add(other, .references, "links here", suggested: false, outgoing: false)
            // Already listed for another reason (it's linked from here too):
            // it still links here.
            if let index = out.firstIndex(where: { $0.noteId == other.id }) {
                out[index].linksHere = true
                out[index].context = linkContext(in: other.markdown, to: note.title)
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
        for (other, kind, reason, _) in scored.sorted(by: { $0.3 > $1.3 }).prefix(max(0, limit - out.count)) {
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
}
