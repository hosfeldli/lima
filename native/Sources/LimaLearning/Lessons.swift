import Foundation

/// Something you taught Lima Search on purpose: "Not what you're looking
/// for?" → Teach Lima (this result comes first for these words), or Not
/// This (it sinks for these words).
///
/// A lesson is an instruction, not an inference, so it isn't a model weight:
/// it never decays, and it works whether or not "Learn from how I organize"
/// is on, the way a Folder Rule or a website shortcut does. It's kept
/// encrypted with what Lima learned, listed beside it in Settings and
/// Today, and it goes when you forget it or Reset. Lessons don't sync.
public struct SearchLesson: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        /// Comes first for these words.
        case first
        /// Sinks below everything else for these words.
        case not
    }

    public var id: Int
    public var kind: Kind
    /// What you typed, trimmed.
    public var query: String
    /// Its words (`Features.query`): one first-place lesson per words.
    public var words: String
    /// What it points at: `url:https://…`, `note:<id>`, `command:<id>`,
    /// `file:<path>` or `app:<path>`.
    public var target: String
    public var title: String
    /// Where it lives, in words ("Notes ▸ 2026 taxes", "irs.gov ▸ Get transcript").
    public var place: String
    /// The kind of result it was: tab, history, reading, page, note, command, setting, file, app.
    public var source: String
    /// Seconds since 1970.
    public var at: Double

    public init(id: Int = 0, kind: Kind, query: String, words: String = "", target: String, title: String, place: String, source: String, at: Double = 0) {
        self.id = id
        self.kind = kind
        self.query = query
        self.words = words
        self.target = target
        self.title = title
        self.place = place
        self.source = source
        self.at = at
    }

    /// The same sentence everywhere it's listed.
    public var text: String {
        switch kind {
        case .first: "Taught: “\(query)” → \(place.isEmpty ? title : place)"
        case .not: "Not this for “\(query)”: \(place.isEmpty ? title : place)"
        }
    }

    static let targets = ["url:", "note:", "command:", "file:", "app:"]
    static let sources: Set<String> = ["tab", "history", "bookmark", "reading", "page", "note", "recipe", "command", "setting", "file", "app"]
}

extension LearningEngine {
    /// At most this many lessons; the oldest go first.
    public static let lessonLimit = 500

    public var lessons: [SearchLesson] { current.lessons ?? [] }

    /// Teaches Search one lesson (whether or not learning is on: it's your
    /// instruction). A first-place lesson replaces the one for the same
    /// words, and either kind replaces its opposite for the same words and
    /// result. Returns the lesson and what it replaced (for Undo), or nil
    /// for an empty query or a target Lima can't open.
    @discardableResult
    public func teach(_ lesson: SearchLesson) -> (lesson: SearchLesson, replaced: [SearchLesson])? {
        guard var clean = Self.cleaned(lesson) else { return nil }
        return withState { state in
            var list = state.lessons ?? []
            let replaced = list.filter { old in
                old.words == clean.words && (old.target == clean.target || (clean.kind == .first && old.kind == .first))
            }
            list.removeAll { old in replaced.contains { $0.id == old.id } }
            let next = state.nextLesson ?? ((list.map(\.id).max() ?? 0) + 1)
            clean.id = next
            clean.at = now
            state.nextLesson = next + 1
            list.append(clean)
            if list.count > Self.lessonLimit { list.removeFirst(list.count - Self.lessonLimit) }
            state.lessons = list
            return (lesson: clean, replaced: replaced)
        }
    }

    /// Forgets one lesson. Returns it, or nil when there was none.
    @discardableResult
    public func unteach(id: Int) -> SearchLesson? {
        withState { state in
            guard let index = state.lessons?.firstIndex(where: { $0.id == id }) else { return nil }
            return state.lessons?.remove(at: index)
        }
    }

    /// Puts back lessons a teach replaced (Undo), as they were, unless
    /// another lesson has taken their place since.
    public func restore(_ lessons: [SearchLesson]) {
        let cleaned = lessons.compactMap { lesson in Self.cleaned(lesson).map { var kept = $0; kept.id = lesson.id; kept.at = lesson.at; return kept } }
        withState { state in
            var list = state.lessons ?? []
            for lesson in cleaned where lesson.id > 0 && !list.contains(where: { $0.id == lesson.id || ($0.words == lesson.words && ($0.target == lesson.target || ($0.kind == .first && lesson.kind == .first))) }) {
                list.append(lesson)
            }
            list.sort { $0.at < $1.at }
            state.lessons = list.isEmpty ? nil : list
        }
    }

    /// The lessons with these words (or every lesson), newest first.
    public func lessons(words: String? = nil) -> [SearchLesson] {
        let all = (current.lessons ?? []).reversed()
        guard let words else { return Array(all) }
        let wanted = Features.query(words)
        return all.filter { $0.words == wanted }
    }

    static func cleaned(_ lesson: SearchLesson) -> SearchLesson? {
        let query = String(lesson.query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        let words = Features.query(query)
        let target = String(lesson.target.prefix(2_048))
        guard !words.isEmpty, SearchLesson.targets.contains(where: { target.hasPrefix($0) && target.count > $0.count }) else { return nil }
        if target.hasPrefix("url:") {
            // Only web addresses: Search never opens anything else from a lesson.
            let address = target.dropFirst(4).lowercased()
            guard address.hasPrefix("https://") || address.hasPrefix("http://") else { return nil }
        }
        let title = String(lesson.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        return SearchLesson(id: lesson.id, kind: lesson.kind, query: query, words: words, target: target,
                            title: title.isEmpty ? String(target.split(separator: ":", maxSplits: 1).last ?? "") : title,
                            place: String(lesson.place.trimmingCharacters(in: .whitespacesAndNewlines).prefix(160)),
                            source: SearchLesson.sources.contains(lesson.source) ? lesson.source : "page", at: lesson.at)
    }
}
