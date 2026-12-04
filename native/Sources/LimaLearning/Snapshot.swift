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
    }

    public struct Event: Codable, Equatable, Sendable {
        public var id: Int
        /// Milliseconds since 1970.
        public var at: Double
        public var kind: String
        public var model: String
        public var summary: String
    }

    public var version: Int
    public var enabled: Bool
    public var models: [Model]
    public var totals: [String: Int]
    /// The most recent actions, newest first (for rollback).
    public var recent: [Event]
    /// The most recent corrections, newest first.
    public var corrections: [Event]
}

extension LearningEngine {
    public func snapshot(itemsPerModel: Int = 12, recent: Int = 10) -> LearningSnapshot {
        let state = current
        var models: [LearningSnapshot.Model] = []
        var associationsTotal = 0
        for model in LearningModel.allCases {
            let rows = associations(model)
            associationsTotal += rows.count
            let items = rows.sorted { $0.weight != $1.weight ? $0.weight > $1.weight : ($0.context, $0.label) < ($1.context, $1.label) }
                .prefix(itemsPerModel)
                .map { row in
                    LearningSnapshot.Item(model: model.rawValue, context: row.context, label: row.label,
                                          from: Features.readable(model == .search || model == .command ? "query:\(row.context)" : row.context),
                                          to: target(model, row.label, state: state),
                                          strength: ((1 - exp(-row.weight / 2)) * 100).rounded() / 100, actions: row.count)
                }
            models.append(.init(id: model.rawValue, title: model.title, associations: rows.count, labels: Set(rows.map(\.label)).count,
                                actions: rows.reduce(0) { $0 + $1.count }, halfLifeDays: model.halfLifeDays, items: Array(items)))
        }
        let events = state.journal.reversed().map {
            LearningSnapshot.Event(id: $0.id, at: ($0.at * 1000).rounded(), kind: $0.kind.rawValue, model: $0.model.rawValue, summary: $0.summary)
        }
        return LearningSnapshot(version: state.version, enabled: state.enabled, models: models,
                                totals: ["associations": associationsTotal, "taught": state.taught, "corrected": state.corrected,
                                         "journal": state.journal.count],
                                recent: Array(events.prefix(recent)), corrections: Array(events.filter { $0.kind == "corrected" }.prefix(recent)))
    }

    private func target(_ model: LearningModel, _ label: String, state: LearningState) -> String {
        switch model {
        case .placement: state.names["placement:\(label)"] ?? "a folder"
        case .search: state.names["search:\(label)"] ?? label.split(separator: ":", maxSplits: 1).last.map(String.init) ?? label
        case .command: state.names["command:\(label)"] ?? label
        case .revisit: "you come back to it"
        case .session: "you bring it back"
        case .noteFolder, .noteTag: label
        }
    }
}
