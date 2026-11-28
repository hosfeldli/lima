import Foundation
import LimaProtocol

/// Teach Lima: browser automations you recorded by doing a task once. Each
/// is a versioned, declarative list of steps (open a page, click a control,
/// fill a field, choose an option, wait, download) — never a script. The
/// browser plays them back, checking the site and every control first and
/// asking before anything sensitive; this keeps them, their versions and
/// their run history, and starts scheduled runs.
struct Automation: Codable, Equatable, Sendable {
    struct Target: Codable, Equatable, Sendable {
        var role: String?
        var name: String?
        var tag: String?
        var id: String?
        var nameAttribute: String?
        var testId: String?
        var path: String?
        var text: String?
    }

    struct Step: Codable, Equatable, Sendable {
        var id: String
        /// open, click, fill, select, press, wait, download, manual
        var type: String
        var label: String
        var url: String?
        var target: Target?
        /// Literal, or {{parameter}}.
        var value: String?
        var enabled: Bool = true
    }

    struct Parameter: Codable, Equatable, Sendable {
        var id: String
        var label: String
        /// text, date, number, select
        var type: String
        var defaultValue: String?
        var options: [String]?
    }

    struct Schedule: Codable, Equatable, Sendable {
        /// Minutes after midnight.
        var time: Int
        /// 1 = Sunday … 7 = Saturday; empty = every day.
        var days: [Int]
        var lastRun: Double?
    }

    struct Run: Codable, Equatable, Sendable {
        var at: Double
        var ok: Bool
        var stepsDone: Int
        var error: String?
        /// you, schedule, or the agent's name.
        var by: String
        var supervised: Bool
    }

    var id: String
    var version: Int = 1
    var title: String
    /// The origin every step must stay on.
    var site: String
    var steps: [Step]
    var parameters: [Parameter] = []
    var manual = true
    var schedule: Schedule?
    var agents = false
    /// A supervised test run succeeded; unsupervised runs need one.
    var tested = false
    var createdAt: Double
    var updatedAt: Double
    var revision: Int = 1
    var previous: [String] = []
    var runs: [Run] = []
}

extension Runtime {
    static let automationsCollection = "automations"

    func automations() async -> [Automation] {
        ((try? await store.all(Automation.self, collection: Self.automationsCollection)) ?? []).sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Bounded, web-only, no scripts: what any saved automation may hold.
    static func sanitized(_ automation: Automation) throws -> Automation {
        var automation = automation
        guard let site = URL(string: automation.site), ["https", "http"].contains(site.scheme?.lowercased() ?? ""), site.host != nil else {
            throw BridgeError(.badRequest, "An automation works on one website (an https address).")
        }
        automation.title = String(automation.title.prefix(120))
        let types: Set<String> = ["open", "click", "fill", "select", "press", "wait", "download", "manual"]
        automation.steps = try automation.steps.prefix(80).map { step in
            var step = step
            guard types.contains(step.type) else { throw BridgeError(.badRequest, "unknown step \(step.type)") }
            step.label = String(step.label.prefix(160))
            step.value = step.value.map { String($0.prefix(500)) }
            if let url = step.url {
                guard let parsed = URL(string: url), ["https", "http"].contains(parsed.scheme?.lowercased() ?? ""), parsed.host == site.host, parsed.user == nil else {
                    throw BridgeError(.badRequest, "Steps stay on \(site.host ?? "the site").")
                }
            }
            return step
        }
        automation.parameters = Array(automation.parameters.prefix(12))
        automation.runs = Array(automation.runs.suffix(50))
        return automation
    }

    func registerAutomations() {
        // Scheduled runs: checked each minute; the browser runs them in a
        // background tab (only automations that passed a supervised test).
        Task { [weak self] in
            while let self, !Task.isCancelled {
                let now = Date()
                let calendar = Calendar.current
                for var automation in await self.automations() where automation.tested {
                    guard var schedule = automation.schedule else { continue }
                    let due = calendar.startOfDay(for: now).addingTimeInterval(Double(schedule.time) * 60)
                    guard schedule.days.isEmpty || schedule.days.contains(calendar.component(.weekday, from: now)),
                          now >= due, (schedule.lastRun ?? 0) < due.timeIntervalSince1970 * 1000 else { continue }
                    schedule.lastRun = now.timeIntervalSince1970 * 1000
                    automation.schedule = schedule
                    try? await self.store.put(automation, collection: Self.automationsCollection, id: automation.id)
                    self.broadcast("automation.run", .object(["id": .string(automation.id), "by": .string("schedule")]))
                }
                try? await Task.sleep(for: .seconds(60))
            }
        }
        @Sendable func owner(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can change your automations") }
        }
        register("automation.save") { [unowned self] params, context in
            try owner(context)
            var next = try Self.sanitized(try params.decode("automation", as: Automation.self))
            let now = Date().timeIntervalSince1970 * 1000
            if let current = try await self.store.get(Automation.self, collection: Self.automationsCollection, id: next.id) {
                // Versioned: the last 10 versions stay, and changed steps need a new test.
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.sortedKeys]
                var old = current
                old.previous = []
                old.runs = []
                if let data = try? encoder.encode(old), let text = String(data: data, encoding: .utf8) { next.previous = Array((current.previous + [text]).suffix(10)) }
                next.revision = current.revision + 1
                next.createdAt = current.createdAt
                next.runs = current.runs
                if next.steps != current.steps || next.site != current.site { next.tested = false } else { next.tested = current.tested }
            } else { next.createdAt = now }
            next.updatedAt = now
            try await self.store.put(next, collection: Self.automationsCollection, id: next.id)
            self.broadcast("automation.changed", .object(["id": .string(next.id)]))
            return try JSONValue.from(next)
        }
        register("automation.list") { [unowned self] _, context in
            let all = await self.automations()
            if context.origin == .browser { return try JSONValue.from(all) }
            // Agents see only the ones you allowed them to run.
            return .array(all.filter { $0.agents && $0.tested }.map { .object(["id": .string($0.id), "title": .string($0.title), "site": .string($0.site),
                "parameters": (try? JSONValue.from($0.parameters)) ?? .array([])]) })
        }
        register("automation.get") { [unowned self] params, context in
            try owner(context)
            guard let automation = try await self.store.get(Automation.self, collection: Self.automationsCollection, id: try params.string("id")) else {
                throw BridgeError(.badRequest, "That automation is gone.")
            }
            return try JSONValue.from(automation)
        }
        register("automation.delete") { [unowned self] params, context in
            try owner(context)
            try await self.store.delete(collection: Self.automationsCollection, id: try params.string("id"))
            self.broadcast("automation.changed", .object([:]))
            return .null
        }
        register("automation.recordRun") { [unowned self] params, context in
            try owner(context)
            guard var automation = try await self.store.get(Automation.self, collection: Self.automationsCollection, id: try params.string("id")) else { return .null }
            let run = try params.decode("run", as: Automation.Run.self)
            automation.runs = Array((automation.runs + [run]).suffix(50))
            if run.ok && run.supervised { automation.tested = true }
            try await self.store.put(automation, collection: Self.automationsCollection, id: automation.id)
            self.broadcast("automation.changed", .object(["id": .string(automation.id)]))
            return .null
        }
        // An agent asks to run one you allowed agents to run; you approve it.
        register("automation.run") { [unowned self] params, context in
            guard context.origin != .browser else { throw BridgeError(.badRequest, "run it from the automation page") }
            guard let automation = try await self.store.get(Automation.self, collection: Self.automationsCollection, id: try params.string("id")),
                  automation.agents, automation.tested else {
                throw BridgeError(.notAuthorized, "That automation isn't available to agents. The user allows it on its page, after a test run.")
            }
            let values = params?["parameters"] ?? .object([:])
            let agent = await self.journalAgent(context)
            _ = try await self.approveAction(context, question: "Let \(agent.name) run “\(automation.title)”?",
                facts: [.init(label: "Website", value: automation.site), .init(label: "Steps", value: "\(automation.steps.filter(\.enabled).count)")],
                detail: "It runs in a background tab and still asks before anything sensitive.", risk: "account")
            await self.journalSimple(context, kind: "automation.run", summary: "Ran the automation “\(automation.title)”",
                resource: .init(type: "automation", id: automation.id, title: automation.title), reversibility: .external, permission: "approved in Lima")
            self.broadcast("automation.run", .object(["id": .string(automation.id), "by": .string(agent.name), "parameters": values]))
            return .object(["started": .bool(true), "message": .string("It's running in a background tab; the user sees its result in Lima.")])
        }
    }
}
