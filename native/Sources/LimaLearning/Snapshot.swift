import Foundation

/// A small, honest, read-only picture of what Lima has learned: counts per
/// model, the strongest associations in words, and recent corrections.
/// Settings → Privacy shows it ("What Lima has learned"); its shape is
/// documented in docs/architecture/learning.md.
public struct LearningSnapshot: Codable, Equatable, Sendable {
    public struct Model: Codable, Equatable, Sendable {
        public var id: String
        public var title: String
        /// Learned (context, label) pairs still above the forgetting floor.
        public var associations: Int
        /// Distinct things it can suggest (folders, results, commands, tags).
        public var labels: Int
        /// Your actions behind what it knows now.
        public var actions: Int
        /// Days for a weight to halve without use.
        public var halfLifeDays: Double
        public var items: [Item]
    }

    /// One association, in words, with what Forget needs.
    public struct Item: Codable, Equatable, Sendable {
        public var model: String
        public var context: String
        public var label: String
        /// "allrecipes.com", "“recipe”", "“nn”".
        public var from: String
        /// "Cooking", "New Note", "comes back often".
        public var to: String
        /// 0–1.
        public var strength: Double
        public var actions: Int
        /// When your actions first and last taught it (ms since 1970), from
        /// the journal; nil once those actions are older than the journal
        /// keeps. Today's "What Lima learned" marks what's new since yesterday.
        public var learnedAt: Double?
        public var confirmedAt: Double?
    }

    /// One association an action changed, so Today can offer Forget beside it.
    public struct Reference: Codable, Equatable, Sendable {
        public var model: String
        public var context: String
        public var label: String
    }

    public struct Event: Codable, Equatable, Sendable {
        public var id: Int
        /// Milliseconds since 1970.
        public var at: Double
        public var kind: String
        public var model: String
        public var summary: String
        /// What it taught (at most twelve associations, strongest first).
        public var associations: [Reference]
    }

    /// What you taught Search on purpose, newest first. Listed whether or
    /// not learning is on, because they work either way.
    public struct Lesson: Codable, Equatable, Sendable {
        public var id: Int
        /// `first` or `not`.
        public var kind: String
        public var query: String
        public var target: String
        public var title: String
        public var place: String
        public var source: String
        /// Milliseconds since 1970.
        public var at: Double
        /// "Taught: “tax” → Notes ▸ 2026 taxes".
        public var text: String
    }

    public var version: Int
    public var enabled: Bool
    public var models: [Model]
    public var totals: [String: Int]
    /// The most recent actions, newest first (for rollback).
    public var recent: [Event]
    /// The most recent corrections, newest first.
    public var corrections: [Event]
    public var lessons: [Lesson]
}

extension LearningEngine {
    public func snapshot(itemsPerModel: Int = 12, recent: Int = 10) -> LearningSnapshot {
        let state = current
        // When each association was first and last taught, from the journal.
        var taughtAt: [String: (first: Double, last: Double)] = [:]
        for event in state.journal {
            for delta in event.deltas where delta.amount > 0 {
                let key = "\(delta.model.rawValue)\u{1F}\(delta.context)\u{1F}\(delta.label)"
                let at = (event.at * 1000).rounded()
                if let known = taughtAt[key] { taughtAt[key] = (min(known.first, at), max(known.last, at)) } else { taughtAt[key] = (at, at) }
            }
        }
        var models: [LearningSnapshot.Model] = []
        var associationsTotal = 0
        for model in LearningModel.allCases {
            let rows = associations(model)
            associationsTotal += rows.count
            let items = rows.sorted { $0.weight != $1.weight ? $0.weight > $1.weight : ($0.context, $0.label) < ($1.context, $1.label) }
                .prefix(itemsPerModel)
                .map { row in
                    let taught = taughtAt["\(model.rawValue)\u{1F}\(row.context)\u{1F}\(row.label)"]
                    return LearningSnapshot.Item(model: model.rawValue, context: row.context, label: row.label,
                                                 from: model == .miniMode && row.context.hasPrefix("app:")
                                                     ? state.names[row.context] ?? String(row.context.dropFirst(4))
                                                     : Features.readable(model == .search || model == .command ? "query:\(row.context)" : row.context),
                                                 to: target(model, row.label, state: state),
                                                 strength: ((1 - exp(-row.weight / 2)) * 100).rounded() / 100, actions: row.count,
                                                 learnedAt: taught?.first, confirmedAt: taught?.last)
                }
            models.append(.init(id: model.rawValue, title: model.title, associations: rows.count, labels: Set(rows.map(\.label)).count,
                                actions: rows.reduce(0) { $0 + $1.count }, halfLifeDays: model.halfLifeDays, items: Array(items)))
        }
        let events = state.journal.reversed().map { event in
            let references = event.deltas.filter { $0.amount > 0 }.sorted { $0.amount > $1.amount }.prefix(12)
                .map { LearningSnapshot.Reference(model: $0.model.rawValue, context: $0.context, label: $0.label) }
            return LearningSnapshot.Event(id: event.id, at: (event.at * 1000).rounded(), kind: event.kind.rawValue, model: event.model.rawValue,
                                          summary: event.summary, associations: Array(references))
        }
        return LearningSnapshot(version: state.version, enabled: state.enabled, models: models,
                                totals: ["associations": associationsTotal, "taught": state.taught, "corrected": state.corrected,
                                         "journal": state.journal.count, "lessons": state.lessons?.count ?? 0],
                                recent: Array(events.prefix(recent)), corrections: Array(events.filter { $0.kind == "corrected" }.prefix(recent)),
                                lessons: (state.lessons ?? []).reversed().map { lesson in
                                    LearningSnapshot.Lesson(id: lesson.id, kind: lesson.kind.rawValue, query: lesson.query, target: lesson.target, title: lesson.title,
                                                            place: lesson.place, source: lesson.source, at: (lesson.at * 1000).rounded(), text: lesson.text)
                                })
    }

    private func target(_ model: LearningModel, _ label: String, state: LearningState) -> String {
        switch model {
        case .placement: state.names["placement:\(label)"] ?? "a folder"
        case .search: state.names["search:\(label)"] ?? label.split(separator: ":", maxSplits: 1).last.map(String.init) ?? label
        case .command: state.names["command:\(label)"] ?? label
        case .revisit: "you come back to it"
        case .session: "you bring it back"
        case .noteFolder, .noteTag: label
        case .miniMode: label == "kept" ? "Kept" : "Quick"
        case .routing: LearningEngine.routeNames[label] ?? label
        }
    }
}
