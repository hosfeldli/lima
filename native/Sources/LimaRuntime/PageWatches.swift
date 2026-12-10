import Foundation
import IOKit.ps
import LimaProtocol

/// Watch part of a page ("Tell me when this changes"). The browser picks
/// the part, loads the page on schedule in a hidden, sandboxed browser and
/// compares (LimaPageWatch); this keeps each watch and its history in the
/// encrypted store, since a history holds the page's text. Watches run only
/// while Lima is open: there's no background daemon, and nothing here runs
/// on its own. Only Lima's own windows reach these methods.
struct PageWatch: Codable, Equatable, Sendable {
    struct Part: Codable, Equatable, Sendable {
        var selector: String
        var label: String
        var tag: String
    }
    struct Condition: Codable, Equatable, Sendable {
        /// "any", "above", "below" or "contains".
        var kind: String
        var value: String?
    }
    struct Check: Codable, Equatable, Sendable {
        var at: Double
        var value: String?
        var found: Bool
        var changed: Bool
        var notified: Bool
        var summary: String
        /// Why a check didn't run ("battery", "memory", "container"…).
        var skipped: String?
    }

    var id: String
    var url: String
    var title: String
    var part: Part
    /// Minutes between checks, 15 … 1440.
    var interval: Int
    var condition: Condition
    var userContextId: Int
    var container: String
    var createdAt: Double
    var lastCheckedAt: Double?
    var lastValue: String?
    var paused: Bool
    var history: [Check]

    static let collection = "page-watches"
    static let conditions: Set<String> = ["any", "above", "below", "contains"]
    static let maxHistory = 100
    static let maxWatches = 200
    static let maxValue = 4_000

    /// A watch as the browser sent it, checked and trimmed.
    func validated() throws -> PageWatch {
        var watch = self
        guard let url = URL(string: url), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else {
            throw BridgeError(.badRequest, "Only web pages can be watched.")
        }
        guard (15...1440).contains(interval) else { throw BridgeError(.badRequest, "Check from every 15 minutes to once a day.") }
        guard Self.conditions.contains(condition.kind) else { throw BridgeError(.badRequest, "Choose when to tell you.") }
        if ["above", "below"].contains(condition.kind) {
            guard let value = condition.value, Double(value.trimmingCharacters(in: .whitespaces)) != nil else {
                throw BridgeError(.badRequest, "Write the number to compare with.")
            }
        }
        if condition.kind == "contains", (condition.value ?? "").trimmingCharacters(in: .whitespaces).isEmpty {
            throw BridgeError(.badRequest, "Write the text to look for.")
        }
        guard !part.selector.isEmpty, part.selector.count <= 1_000, !part.tag.isEmpty else { throw BridgeError(.badRequest, "Choose a part of the page.") }
        guard !id.isEmpty, id.count <= 64 else { throw BridgeError(.badRequest, "A watch needs an id.") }
        watch.title = String(title.prefix(300))
        watch.part.label = String(part.label.prefix(120))
        watch.part.tag = String(part.tag.prefix(40))
        watch.condition.value = condition.value.map { String($0.prefix(200)) }
        watch.container = String(container.prefix(60))
        watch.lastValue = lastValue.map { String($0.prefix(Self.maxValue)) }
        watch.history = Array(history.suffix(Self.maxHistory))
        return watch
    }

    /// Adds a check, newest last, keeping the last 100; a check that found
    /// the part moves its value forward.
    mutating func record(_ check: Check) {
        var check = check
        check.value = check.value.map { String($0.prefix(Self.maxValue)) }
        check.summary = String(check.summary.prefix(300))
        history.append(check)
        if history.count > Self.maxHistory { history.removeFirst(history.count - Self.maxHistory) }
        lastCheckedAt = check.at
        if check.found, let value = check.value { lastValue = value }
    }
}

enum WatchPower {
    /// `{ onBattery, lowPower, level }`: whether a check may run now is the
    /// browser's call (never in Low Power Mode, nor on battery below 20 %).
    static func describe() -> JSONValue {
        var level: Double? = nil
        var onBattery = false
        if let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() {
            onBattery = (IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String?) == kIOPSBatteryPowerValue
            let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] ?? []
            for source in list {
                guard let description = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
                      let current = description[kIOPSCurrentCapacityKey] as? Double, let max = description[kIOPSMaxCapacityKey] as? Double, max > 0 else { continue }
                level = current / max * 100
            }
        }
        return .object(["onBattery": .bool(onBattery), "lowPower": .bool(ProcessInfo.processInfo.isLowPowerModeEnabled),
                        "level": level.map(JSONValue.number) ?? .null])
    }
}

extension Runtime {
    func registerPageWatches() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can manage Lima's watches.") }
        }
        register("watches.list") { [unowned self] _, context in
            try userOnly(context)
            let all = try await self.store.all(PageWatch.self, collection: PageWatch.collection)
            return try JSONValue.from(all.sorted { $0.createdAt < $1.createdAt })
        }
        register("watches.put") { [unowned self] params, context in
            try userOnly(context)
            var watch = try params.decode("watch", as: PageWatch.self).validated()
            let existing = try await self.store.get(PageWatch.self, collection: PageWatch.collection, id: watch.id)
            if existing == nil, try await self.store.count(collection: PageWatch.collection) >= PageWatch.maxWatches {
                throw BridgeError(.badRequest, "Lima keeps up to \(PageWatch.maxWatches) watches. Remove one first.")
            }
            // History is the runtime's: the browser can't rewrite it.
            if let existing { watch.history = existing.history; watch.createdAt = existing.createdAt }
            if watch.createdAt <= 0 { watch.createdAt = Date().timeIntervalSince1970 * 1000 }
            try await self.store.put(watch, collection: PageWatch.collection, id: watch.id)
            self.broadcast("watches.changed", .object(["id": .string(watch.id)]))
            return try JSONValue.from(watch)
        }
        register("watches.delete") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            let existing = try await self.store.get(PageWatch.self, collection: PageWatch.collection, id: id)
            try await self.store.delete(collection: PageWatch.collection, id: id)
            self.broadcast("watches.changed", .object(["id": .string(id)]))
            return try existing.map { try JSONValue.from($0) } ?? .null
        }
        register("watches.record") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard var watch = try await self.store.get(PageWatch.self, collection: PageWatch.collection, id: id) else {
                throw BridgeError(.badRequest, "That watch is gone.")
            }
            let check = try params.decode("check", as: PageWatch.Check.self)
            watch.record(check)
            try await self.store.put(watch, collection: PageWatch.collection, id: id)
            self.broadcast("watches.changed", .object(["id": .string(id)]))
            return try JSONValue.from(watch)
        }
        register("watches.power") { _, context in
            try userOnly(context)
            return WatchPower.describe()
        }
    }
}
