import Foundation

/// Lima's on-device learning (opt-in). Small, readable, non-generative
/// models trained on this Mac from things you do on purpose: filing a tab,
/// undoing a Cleanup move, choosing a search result or a command, bringing
/// pages back from Browsing Rewind, filing or tagging a note.
///
/// Every model is a table of associations (context → label → weight). A
/// weight halves over the model's half-life unless you act on it again, so
/// old habits fade. Predictions fall back to Lima's rules below a
/// confidence threshold; explicit Folder Rules always win; nothing here
/// closes, deletes or authorizes anything. Every change is journalled so
/// the last ones can be rolled back, and everything can be forgotten item
/// by item or reset. Nothing runs on a timer: the runtime asks only when an
/// action or a screen needs an answer.
public enum LearningModel: String, Codable, CaseIterable, Sendable {
    /// Search results you choose for the words you typed.
    case search
    /// Folders you file tabs into, by site and title words.
    case placement
    /// Sites you come back to after leaving them in the background.
    case revisit
    /// Commands you choose in ⌘K for what you typed.
    case command
    /// Notebook folders you move notes into, by their words.
    case noteFolder
    /// Tags you give notes, by their words.
    case noteTag
    /// Sites you bring back from Browsing Rewind.
    case session
    /// Whether you keep Mini Lima pages or let them go, by the app a link
    /// came from and its site.
    case miniMode
    /// Where you read a site's links: Glance, Mini Lima or a full tab.
    case routing

    /// Days for a weight to halve without being used again.
    public var halfLifeDays: Double {
        switch self {
        case .search: 90
        case .placement: 120
        case .revisit: 21
        case .command: 60
        case .noteFolder, .noteTag: 180
        case .session: 45
        case .miniMode: 60
        case .routing: 90
        }
    }

    public var title: String {
        switch self {
        case .search: "Search results you choose"
        case .placement: "Where you file tabs"
        case .revisit: "Sites you come back to"
        case .command: "Commands you choose"
        case .noteFolder: "Where you file notes"
        case .noteTag: "How you tag notes"
        case .session: "Pages you bring back"
        case .miniMode: "How you keep Mini Lima pages"
        case .routing: "Where you read links"
        }
    }
}

/// One learned association. `weight` is as of `updated` (seconds since
/// 1970); `count` is how many of your actions are behind it.
public struct Association: Codable, Equatable, Sendable {
    public var weight: Double
    public var updated: Double
    public var count: Int

    public init(weight: Double, updated: Double, count: Int) {
        self.weight = weight
        self.updated = updated
        self.count = count
    }
}

/// One change to one association, as applied (after clamping), so it can be
/// reversed exactly.
public struct LearningDelta: Codable, Equatable, Sendable {
    public var model: LearningModel
    public var context: String
    public var label: String
    public var amount: Double

    public init(_ model: LearningModel, _ context: String, _ label: String, _ amount: Double) {
        self.model = model
        self.context = context
        self.label = label
        self.amount = amount
    }
}

/// One of your actions, as the models saw it.
public struct LearningEvent: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        /// You filed something (a tab, a note) or chose something (a result, a command).
        case taught
        /// You moved something Lima placed, or undid a Cleanup that placed it.
        case corrected
    }
    public var id: Int
    public var at: Double
    public var kind: Kind
    public var model: LearningModel
    public var summary: String
    public var deltas: [LearningDelta]
}

/// Everything learned, as stored (encrypted) in the runtime's store.
public struct LearningState: Codable, Equatable, Sendable {
    public var version = 1
    public var enabled = false
    /// model → context → label → association.
    public var tables: [String: [String: [String: Association]]] = [:]
    /// Readable names for labels: folder ids, result keys, command ids.
    public var names: [String: String] = [:]
    /// The most recent actions, newest last.
    public var journal: [LearningEvent] = []
    public var nextEvent = 1
    /// Lifetime totals, for the snapshot.
    public var taught = 0
    public var corrected = 0
    /// What you taught Search on purpose (Lessons.swift). Optional so states
    /// saved before 6.6 still open.
    public var lessons: [SearchLesson]?
    public var nextLesson: Int?

    public init() {}
}

/// A placement Lima is confident enough to make.
public struct Placement: Equatable, Sendable {
    public var label: String
    public var confidence: Double
    public var evidence: Double
    /// The strongest feature behind it ("site:allrecipes.com").
    public var because: String
}

public final class LearningEngine: @unchecked Sendable {
    /// Journal length (actions that can be rolled back).
    public static let journalLimit = 300
    /// At most this many contexts per model; the weakest go first.
    public static let contextLimit = 4_000
    /// Below this a weight is forgotten.
    static let floor = 0.02

    /// Placement: the least evidence (≈ one filing of the same site, or two
    /// shared title words) and the share of all evidence the best folder
    /// needs. Below either, Cleanup uses its rules alone.
    public static let placementEvidence = 0.9
    public static let placementConfidence = 0.6
    /// Unexplained evidence every prediction is weighed against.
    static let prior = 0.5

    private let lock = NSLock()
    private var state: LearningState
    private let clock: @Sendable () -> Date

    public init(state: LearningState = LearningState(), clock: @escaping @Sendable () -> Date = Date.init) {
        self.state = state
        self.clock = clock
    }

    public var current: LearningState { lock.withLock { state } }

    /// Sync between Macs (RecordSync.swift): an association another Mac
    /// learned replaces this Mac's when it changed more recently. No journal
    /// entry: it's not an action taken here. Returns whether anything changed.
    @discardableResult
    public func adoptSynced(_ model: LearningModel, context: String, label: String, association: Association, name: String? = nil) -> Bool {
        lock.withLock {
            guard state.enabled, !context.isEmpty, !label.isEmpty, association.weight.isFinite else { return false }
            if let name, !name.isEmpty { state.names["\(model.rawValue):\(label)"] = String(name.prefix(120)) }
            let existing = state.tables[model.rawValue]?[context]?[label]
            guard existing == nil || association.updated > existing!.updated else { return false }
            state.tables[model.rawValue, default: [:]][context, default: [:]][label] = association
            return true
        }
    }
    public var enabled: Bool { lock.withLock { state.enabled } }

    public func setEnabled(_ on: Bool) { lock.withLock { state.enabled = on } }

    var now: Double { clock().timeIntervalSince1970 }

    /// Runs `body` with the state, under the lock (Lessons.swift).
    @discardableResult
    func withState<T>(_ body: (inout LearningState) -> T) -> T { lock.withLock { body(&state) } }

    // MARK: Weights

    static func decayed(_ association: Association, model: LearningModel, at time: Double) -> Double {
        let days = max(0, time - association.updated) / 86_400
        return association.weight * pow(0.5, days / model.halfLifeDays)
    }

    /// The weight now, after decay.
    public func weight(_ model: LearningModel, _ context: String, _ label: String) -> Double {
        lock.withLock {
            guard let association = state.tables[model.rawValue]?[context]?[label] else { return 0 }
            return Self.decayed(association, model: model, at: now)
        }
    }

    /// Every label's weight in one context.
    public func labels(_ model: LearningModel, _ context: String) -> [String: Double] {
        lock.withLock { labelsLocked(model, context, at: now) }
    }

    private func labelsLocked(_ model: LearningModel, _ context: String, at time: Double) -> [String: Double] {
        guard let row = state.tables[model.rawValue]?[context] else { return [:] }
        var out: [String: Double] = [:]
        for (label, association) in row {
            let value = Self.decayed(association, model: model, at: time)
            if value >= Self.floor { out[label] = value }
        }
        return out
    }

    /// Adds `amount` (negative to unlearn) and returns what actually changed.
    @discardableResult
    private func addLocked(_ model: LearningModel, _ context: String, _ label: String, _ amount: Double, at time: Double) -> Double {
        var table = state.tables[model.rawValue] ?? [:]
        var row = table[context] ?? [:]
        let before = row[label].map { Self.decayed($0, model: model, at: time) } ?? 0
        let after = max(0, min(before + amount, 50))
        if after < Self.floor {
            row.removeValue(forKey: label)
        } else {
            let count = (row[label]?.count ?? 0) + (amount > 0 ? 1 : 0)
            row[label] = Association(weight: after, updated: time, count: count)
        }
        table[context] = row.isEmpty ? nil : row
        if table.count > Self.contextLimit { pruneLocked(&table, model: model, at: time) }
        state.tables[model.rawValue] = table.isEmpty ? nil : table
        return (after < Self.floor ? 0 : after) - before
    }

    private func pruneLocked(_ table: inout [String: [String: Association]], model: LearningModel, at time: Double) {
        let strength = table.mapValues { row in row.values.reduce(0) { $0 + Self.decayed($1, model: model, at: time) } }
        for (context, _) in strength.sorted(by: { $0.value < $1.value }).prefix(table.count - Self.contextLimit * 9 / 10) {
            table.removeValue(forKey: context)
        }
    }

    /// Records one action: applies `changes`, journals what changed.
    /// Returns nil (and learns nothing) while learning is off.
    @discardableResult
    public func learn(_ model: LearningModel, kind: LearningEvent.Kind = .taught, summary: String,
                      _ changes: [(context: String, label: String, amount: Double)], names: [String: String] = [:]) -> LearningEvent? {
        lock.withLock {
            guard state.enabled, !changes.isEmpty else { return nil }
            let time = now
            var applied: [LearningDelta] = []
            for change in changes where !change.context.isEmpty && !change.label.isEmpty {
                let delta = addLocked(model, change.context, change.label, change.amount, at: time)
                if delta != 0 { applied.append(LearningDelta(model, change.context, change.label, delta)) }
            }
            for (key, value) in names { state.names[key] = String(value.prefix(120)) }
            guard !applied.isEmpty else { return nil }
            let event = LearningEvent(id: state.nextEvent, at: time, kind: kind, model: model, summary: String(summary.prefix(200)), deltas: applied)
            state.nextEvent += 1
            state.journal.append(event)
            if state.journal.count > Self.journalLimit { state.journal.removeFirst(state.journal.count - Self.journalLimit) }
            if kind == .corrected { state.corrected += 1 } else { state.taught += 1 }
            return event
        }
    }

    /// Brings in associations saved by an earlier version, without a
    /// journal entry (they aren't an action of yours to roll back).
    func seed(_ model: LearningModel, _ changes: [(String, String, Double)], at time: Double) {
        lock.withLock {
            for (context, label, amount) in changes where state.tables[model.rawValue]?[context]?[label] == nil {
                addLocked(model, context, label, amount, at: time)
            }
        }
    }

    // MARK: Rollback, forget, reset

    /// Takes back the last `count` actions, newest first, as far as they
    /// still count (decay may have taken some of it already). Returns them.
    @discardableResult
    public func rollback(_ count: Int = 1) -> [LearningEvent] {
        lock.withLock {
            let time = now
            var undone: [LearningEvent] = []
            for _ in 0..<max(0, count) {
                guard let event = state.journal.popLast() else { break }
                reverseLocked(event, at: time)
                undone.append(event)
            }
            return undone
        }
    }

    /// Takes back one action by its id.
    @discardableResult
    public func rollback(event id: Int) -> LearningEvent? {
        lock.withLock {
            guard let index = state.journal.firstIndex(where: { $0.id == id }) else { return nil }
            let event = state.journal.remove(at: index)
            reverseLocked(event, at: now)
            return event
        }
    }

    private func reverseLocked(_ event: LearningEvent, at time: Double) {
        for delta in event.deltas {
            // What's left of the change now, after the same decay as everything else.
            let left = delta.amount * pow(0.5, max(0, time - event.at) / 86_400 / delta.model.halfLifeDays)
            addLocked(delta.model, delta.context, delta.label, -left, at: time)
        }
        if event.kind == .corrected { state.corrected = max(0, state.corrected - 1) } else { state.taught = max(0, state.taught - 1) }
    }

    /// Forgets one association (Forget in "What Lima has learned"), or a
    /// whole context when `label` is nil. Journal entries that touched it
    /// stop referring to it, so a rollback can't bring it back.
    public func forget(_ model: LearningModel, context: String, label: String? = nil) {
        lock.withLock {
            if let label {
                state.tables[model.rawValue]?[context]?.removeValue(forKey: label)
                if state.tables[model.rawValue]?[context]?.isEmpty == true { state.tables[model.rawValue]?.removeValue(forKey: context) }
            } else {
                state.tables[model.rawValue]?.removeValue(forKey: context)
            }
            for index in state.journal.indices {
                state.journal[index].deltas.removeAll { $0.model == model && $0.context == context && (label == nil || $0.label == label) }
            }
            state.journal.removeAll { $0.deltas.isEmpty }
        }
    }

    /// Forgets a label everywhere in a model (a folder that's gone).
    public func forget(_ model: LearningModel, label: String) {
        lock.withLock {
            guard var table = state.tables[model.rawValue] else { return }
            for (context, var row) in table {
                row.removeValue(forKey: label)
                table[context] = row.isEmpty ? nil : row
            }
            state.tables[model.rawValue] = table.isEmpty ? nil : table
            for index in state.journal.indices { state.journal[index].deltas.removeAll { $0.model == model && $0.label == label } }
            state.journal.removeAll { $0.deltas.isEmpty }
        }
    }

    /// Everything one model learned goes ("Reset learned ranking").
    public func reset(_ model: LearningModel) {
        lock.withLock {
            state.tables.removeValue(forKey: model.rawValue)
            state.journal.removeAll { $0.model == model }
        }
    }

    /// Everything learned goes; whether learning is on stays as it was.
    public func reset() {
        lock.withLock {
            let enabled = state.enabled
            state = LearningState()
            state.enabled = enabled
        }
    }

    // MARK: Predictions

    /// Scores every label for `features`: Σ feature weight × learned weight.
    func scores(_ model: LearningModel, _ features: [Feature]) -> (scores: [String: Double], because: [String: (String, Double)]) {
        lock.withLock {
            let time = now
            var scores: [String: Double] = [:]
            var because: [String: (String, Double)] = [:]
            // Folder placement picks one folder, so only what sets a folder
            // apart counts: a feature every folder shares (docs.google.com
            // for two Google Sheets, "sheet" in both titles) says nothing,
            // and the title's own words decide.
            let contrastive = model == .placement
            for feature in features {
                let labels = labelsLocked(model, feature.key, at: time)
                for (label, weight) in labels {
                    let rival = contrastive ? labels.lazy.filter { $0.key != label }.map(\.value).max() ?? 0 : 0
                    let part = feature.weight * max(0, weight - rival)
                    guard part > 0 else { continue }
                    scores[label, default: 0] += part
                    if part > because[label]?.1 ?? 0 { because[label] = (feature.key, part) }
                }
            }
            return (scores, because)
        }
    }

    /// Where `features` belong, if Lima is confident: the best label among
    /// `allowed` (nil allows any) with enough evidence and a clear share of
    /// it. Nil means "use the rules".
    public func predict(_ model: LearningModel, _ features: [Feature], allowed: Set<String>? = nil,
                        evidence minimum: Double = placementEvidence, confidence threshold: Double = placementConfidence) -> Placement? {
        let (all, because) = scores(model, features)
        let scores = allowed.map { allowed in all.filter { allowed.contains($0.key) } } ?? all
        guard let best = scores.max(by: { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) }) else { return nil }
        let total = all.values.reduce(0, +)
        let confidence = best.value / (total + Self.prior)
        guard best.value >= minimum, confidence >= threshold else { return nil }
        return Placement(label: best.key, confidence: (confidence * 1000).rounded() / 1000, evidence: (best.value * 1000).rounded() / 1000,
                         because: because[best.key]?.0 ?? "")
    }

    /// Labels above a confidence share, best first (note tags: several fit).
    public func suggestions(_ model: LearningModel, _ features: [Feature], minimum: Double = 1.0, share: Double = 0.3, limit: Int = 3) -> [Placement] {
        let (scores, because) = scores(model, features)
        let total = scores.values.reduce(0, +)
        return scores.filter { $0.value >= minimum && $0.value / (total + Self.prior) >= share }
            .sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
            .prefix(limit)
            .map { Placement(label: $0.key, confidence: (($0.value / (total + Self.prior)) * 1000).rounded() / 1000,
                             evidence: ($0.value * 1000).rounded() / 1000, because: because[$0.key]?.0 ?? "") }
    }

    /// A 0–1 strength for one context's label (revisit, Rewind sessions).
    public func strength(_ model: LearningModel, _ context: String, _ label: String, scale: Double = 3) -> Double {
        1 - exp(-weight(model, context, label) / scale)
    }

    /// Every learned (context, label) weight of a model, for its readable view.
    public func associations(_ model: LearningModel) -> [(context: String, label: String, weight: Double, count: Int)] {
        lock.withLock {
            let time = now
            return (state.tables[model.rawValue] ?? [:]).flatMap { context, row in
                row.compactMap { label, association -> (String, String, Double, Int)? in
                    let value = Self.decayed(association, model: model, at: time)
                    return value >= Self.floor ? (context, label, value, association.count) : nil
                }
            }
        }
    }

    public func name(_ key: String) -> String? { lock.withLock { state.names[key] } }
}
