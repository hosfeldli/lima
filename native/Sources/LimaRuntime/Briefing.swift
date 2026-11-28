import Foundation
import LimaProtocol

/// The Daily Briefing: what needs you, what's coming up and what finished,
/// built only from Lima's own records and services you connected — every
/// item links to the real thing, nothing is guessed. Delivered at the time
/// you choose (or at the next launch if Lima was closed); items you
/// dismiss stay dismissed.
struct BriefingSettings: Codable, Equatable, Sendable {
    var enabled = false
    /// Minutes after midnight.
    var time = 8 * 60
    /// 1 = Sunday … 7 = Saturday.
    var days: [Int] = [2, 3, 4, 5, 6]
    var calendar = true
    var schedules = true
    var agents = true
    var approvals = true
    var lastDelivered: Double?
}

struct BriefingItem: Codable, Equatable, Sendable {
    var id: String
    /// attention, upcoming, completed, failed
    var section: String
    var title: String
    var detail: String
    var at: Double?
    /// about:lima… or https URL.
    var link: String?
}

struct Briefing: Codable, Equatable, Sendable {
    var id: String
    var createdAt: Double
    var items: [BriefingItem]
}

extension Runtime {
    static let briefingSettingsID = "briefing.settings"
    static let briefingCollection = "briefings"
    static let briefingSeenID = "briefing.seen"

    func briefingSettings() async -> BriefingSettings {
        (try? await store.get(BriefingSettings.self, collection: "settings", id: Self.briefingSettingsID)) ?? BriefingSettings()
    }

    /// Builds a briefing now. `since` bounds "completed since yesterday".
    func buildBriefing(settings: BriefingSettings, now: Date = Date()) async -> Briefing {
        let ms = now.timeIntervalSince1970 * 1000
        let since = (settings.lastDelivered ?? (ms - 86_400_000))
        let endOfTomorrow = Calendar.current.startOfDay(for: now).addingTimeInterval(2 * 86_400).timeIntervalSince1970 * 1000
        var items: [BriefingItem] = []
        let workspaces = Dictionary(await self.workspaces.list().map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        func chat(_ workspaceID: String?) -> String? { workspaceID.flatMap { workspaces[$0]?.conversationID }.map { "about:lima?chat=\($0)" } }
        if settings.approvals {
            for card in await workspacePrompts.openCards() {
                items.append(.init(id: "card:\(card.id)", section: "attention", title: card.question, detail: workspaces[card.workspace]?.name ?? "An agent", link: chat(card.workspace)))
            }
        }
        if settings.agents {
            for task in await orchestrator.roots(limit: 60) {
                if task.state == .blocked || (task.attention.map { $0.needsUser == true && $0.dismissed != true } ?? false) {
                    items.append(.init(id: "task-attention:\(task.id)", section: "attention", title: task.title, detail: task.attention?.reason ?? "Needs you", at: task.updatedAt, link: chat(task.workspaceID)))
                } else if task.state == .failed, (task.finishedAt ?? task.updatedAt) >= since {
                    items.append(.init(id: "task-failed:\(task.id)", section: "failed", title: task.title, detail: task.attention?.reason ?? "Didn't finish", at: task.finishedAt, link: chat(task.workspaceID)))
                } else if task.state.succeeded, (task.finishedAt ?? 0) >= since {
                    items.append(.init(id: "task-done:\(task.id)", section: "completed", title: task.title, detail: task.outcome.map { String($0.prefix(160)) } ?? "Completed", at: task.finishedAt, link: chat(task.workspaceID)))
                }
            }
        }
        if settings.schedules {
            for scheduled in await schedules.list() where !scheduled.paused {
                if let next = scheduled.nextRunAt, next >= ms, next <= endOfTomorrow {
                    items.append(.init(id: "schedule:\(scheduled.id):\(Int(next))", section: "upcoming", title: scheduled.title, detail: "Scheduled task", at: next, link: "about:lima?view=schedules"))
                }
                for run in scheduled.runs where run.error != nil && (run.at) >= since {
                    items.append(.init(id: "schedule-failed:\(scheduled.id):\(Int(run.at))", section: "failed", title: scheduled.title, detail: String((run.error ?? "").prefix(160)), at: run.at, link: "about:lima?view=schedules"))
                }
            }
        }
        if settings.calendar {
            let snapshot = await googleWorkspace.status()
            for meeting in snapshot.meetings ?? [] where meeting.startsAt >= ms - 3_600_000 && meeting.startsAt <= endOfTomorrow {
                items.append(.init(id: "event:\(meeting.id)", section: "upcoming", title: meeting.title, detail: "Calendar", at: meeting.startsAt, link: meeting.link))
            }
        }
        let seen = Set((try? await store.get([String].self, collection: "settings", id: Self.briefingSeenID)) ?? [])
        items = items.filter { !seen.contains($0.id) }
        let order = ["attention": 0, "upcoming": 1, "failed": 2, "completed": 3]
        items.sort { (order[$0.section] ?? 9, $0.at ?? 0) < (order[$1.section] ?? 9, $1.at ?? 0) }
        return Briefing(id: UUID().uuidString, createdAt: ms, items: items)
    }

    /// At the chosen time on the chosen days (or later, if Lima was closed
    /// then): build it, keep it, and tell the browser once.
    func deliverBriefingIfDue(now: Date = Date()) async {
        var settings = await briefingSettings()
        guard settings.enabled else { return }
        let calendar = Calendar.current
        guard settings.days.contains(calendar.component(.weekday, from: now)) else { return }
        let due = calendar.startOfDay(for: now).addingTimeInterval(Double(settings.time) * 60)
        guard now >= due, (settings.lastDelivered ?? 0) < due.timeIntervalSince1970 * 1000 else { return }
        let briefing = await buildBriefing(settings: settings, now: now)
        try? await store.put(briefing, collection: Self.briefingCollection, id: briefing.id)
        settings.lastDelivered = now.timeIntervalSince1970 * 1000
        try? await store.put(settings, collection: "settings", id: Self.briefingSettingsID)
        broadcast("briefing.ready", .object(["id": .string(briefing.id), "count": .number(Double(briefing.items.count))]))
    }

    func registerBriefing() {
        Task { [weak self] in
            // Checked each minute; also right after launch.
            while let self, !Task.isCancelled {
                await self.deliverBriefingIfDue()
                try? await Task.sleep(for: .seconds(60))
            }
        }
        register("briefing.settings") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can change your briefing") }
            if let value = params?["settings"], value != .null {
                var next = try value.decode(as: BriefingSettings.self)
                next.time = min(max(next.time, 0), 1439)
                next.days = Array(Set(next.days.filter { (1...7).contains($0) })).sorted()
                next.lastDelivered = await self.briefingSettings().lastDelivered
                try await self.store.put(next, collection: "settings", id: Self.briefingSettingsID)
            }
            return try JSONValue.from(await self.briefingSettings())
        }
        // The briefing now (fresh), or a past one by id; plus the history.
        register("briefing.get") { [unowned self] params, context in
            if context.origin == .mcp { try await self.requireMCPScope("context:read", context: context, action: "read your daily briefing") }
            else if context.origin != .browser { throw BridgeError(.notAuthorized, "only you can read your briefing") }
            if let id = params.optionalString("id") {
                guard let past = try await self.store.get(Briefing.self, collection: Self.briefingCollection, id: id) else { throw BridgeError(.badRequest, "That briefing is gone.") }
                return try JSONValue.from(past)
            }
            var settings = await self.briefingSettings()
            settings.lastDelivered = settings.lastDelivered ?? Date().timeIntervalSince1970 * 1000 - 86_400_000
            return try JSONValue.from(await self.buildBriefing(settings: settings))
        }
        register("briefing.history") { [unowned self] _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can read your briefings") }
            let all = try await self.store.all(Briefing.self, collection: Self.briefingCollection).sorted { $0.createdAt > $1.createdAt }
            for old in all.dropFirst(30) { try await self.store.delete(collection: Self.briefingCollection, id: old.id) }
            return try JSONValue.from(Array(all.prefix(30)))
        }
        // Reviewed or dismissed: never shown or announced again.
        register("briefing.dismiss") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can dismiss briefing items") }
            var seen = (try? await self.store.get([String].self, collection: "settings", id: Self.briefingSeenID)) ?? []
            for id in (params?["ids"]?.arrayValue ?? []).compactMap(\.stringValue) where !seen.contains(id) { seen.append(id) }
            try await self.store.put(Array(seen.suffix(2000)), collection: "settings", id: Self.briefingSeenID)
            return .null
        }
    }
}
