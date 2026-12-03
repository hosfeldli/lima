import Foundation
import LimaProtocol

/// Automations: a short, deterministic list of steps you picked from a menu
/// (open addresses, open a folder's tabs, create a daily note, run Cleanup,
/// run Clear All, run a connected tool with saved inputs, copy a result),
/// started by a ⌘K command, a shortcut, a time of day or opening Lima. Never
/// a model, never a script.
///
/// The runtime only keeps them. The browser runs them, so a time trigger
/// fires only while Lima is open, and nothing runs in the background.
/// Recordings from Teach Lima (Lima 5) are migrated: a recording that only
/// opened pages becomes an "Open addresses" step; anything else is kept to
/// view and export, marked as one that can't run.
struct Automation: Codable, Equatable, Sendable {
    struct Trigger: Codable, Equatable, Sendable {
        /// command (⌘K only), shortcut, time, launch
        var kind: String
        /// As macOS menus show it ("⌃⌥1"), for a shortcut.
        var shortcut: String?
        /// Minutes after midnight, for a time.
        var time: Int?
        /// 1 = Sunday … 7 = Saturday; empty or missing = every day.
        var days: [Int]?
    }

    struct Step: Codable, Equatable, Sendable {
        var id: String
        /// openURLs, openFolder, dailyNote, cleanup, clearAll, mcpTool, copy
        var type: String
        var urls: [String]?
        /// The folder's name, for openFolder.
        var folder: String?
        /// Title and body templates for dailyNote ({date}, {weekday}), or
        /// the text a copy step copies ({result} is the step before).
        var title: String?
        var template: String?
        /// The connection and tool, for mcpTool, with the saved inputs.
        var connection: String?
        var tool: String?
        var arguments: JSONValue?
    }

    struct Run: Codable, Equatable, Sendable {
        var at: Double
        var ok: Bool
        var stepsDone: Int
        /// 1-based, the step that failed.
        var failedStep: Int?
        var error: String?
        /// command, shortcut, time, launch, preview
        var trigger: String
    }

    var id: String
    var title: String
    var trigger: Trigger
    var steps: [Step]
    var enabled: Bool?
    /// Set for a Teach Lima recording that has no Automations step: why it
    /// can't run. `recording` keeps what was recorded, to view and export.
    var cantRun: String?
    var recording: String?
    var createdAt: Double
    var updatedAt: Double
    var runs: [Run]?
}

/// A Teach Lima recording, as Lima 5 saved it.
struct RecordedAutomation: Codable, Sendable {
    struct Step: Codable, Sendable {
        var id: String
        var type: String
        var label: String
        var url: String?
        var value: String?
        var enabled: Bool?
    }
    struct Schedule: Codable, Sendable {
        var time: Int
        var days: [Int]
    }
    var id: String
    var title: String
    var site: String?
    var steps: [Step]
    var schedule: Schedule?
    var createdAt: Double
    var updatedAt: Double
}

extension Runtime {
    static let automationsCollection = "automations.v2"
    /// Where Lima 5 kept Teach Lima recordings.
    static let recordingsCollection = "automations"

    static let automationStepTypes: Set<String> = ["openURLs", "openFolder", "dailyNote", "cleanup", "clearAll", "mcpTool", "copy"]
    static let automationTriggers: Set<String> = ["command", "shortcut", "time", "launch"]

    func automations() async -> [Automation] {
        await migrateRecordings()
        return ((try? await store.all(Automation.self, collection: Self.automationsCollection)) ?? []).sorted { $0.createdAt < $1.createdAt }
    }

    /// A Teach Lima recording as an automation: runnable when every step
    /// that was on only opened pages, otherwise kept and marked.
    static func migrated(_ recording: RecordedAutomation, encoded: String?) -> Automation {
        let steps = recording.steps.filter { $0.enabled != false }
        let urls = steps.compactMap(\.url)
        let opensOnly = !steps.isEmpty && steps.allSatisfy { $0.type == "open" } && urls.count == steps.count
            && urls.allSatisfy { !$0.contains("{{") && isWebAddress($0) }
        let trigger = recording.schedule.map { Automation.Trigger(kind: "time", time: $0.time, days: $0.days) } ?? Automation.Trigger(kind: "command")
        var unique: [String] = []
        for url in urls where !unique.contains(url) { unique.append(url) }
        return Automation(
            id: recording.id, title: String(recording.title.prefix(120)), trigger: trigger,
            steps: opensOnly ? [Automation.Step(id: "\(recording.id)-open", type: "openURLs", urls: unique)] : [],
            enabled: opensOnly,
            cantRun: opensOnly ? nil : "Lima can't replay recorded clicks and typing. You can view and export the steps.",
            recording: opensOnly ? nil : encoded,
            createdAt: recording.createdAt, updatedAt: recording.updatedAt, runs: [])
    }

    /// Moves Teach Lima recordings into Automations once.
    func migrateRecordings() async {
        guard let infos = try? await store.info(collection: Self.recordingsCollection), !infos.isEmpty else { return }
        for info in infos {
            guard let recording = try? await store.get(RecordedAutomation.self, collection: Self.recordingsCollection, id: info.id) else { continue }
            let raw = try? await store.get(JSONValue.self, collection: Self.recordingsCollection, id: info.id)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
            let encoded = raw.flatMap { try? encoder.encode($0) }.flatMap { String(data: $0, encoding: .utf8) }
            if (try? await store.get(Automation.self, collection: Self.automationsCollection, id: recording.id)) == nil {
                try? await store.put(Self.migrated(recording, encoded: encoded), collection: Self.automationsCollection, id: recording.id)
            }
            try? await store.delete(collection: Self.recordingsCollection, id: info.id)
        }
    }

    static func isWebAddress(_ text: String) -> Bool {
        guard let url = URL(string: text), ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil, url.user == nil else { return false }
        return true
    }

    /// Bounded and plain: what any saved automation may hold.
    static func sanitized(_ automation: Automation) throws -> Automation {
        var automation = automation
        automation.title = String(automation.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        guard !automation.title.isEmpty else { throw BridgeError(.badRequest, "Give the automation a name.") }
        guard automationTriggers.contains(automation.trigger.kind) else { throw BridgeError(.badRequest, "Choose when it runs.") }
        switch automation.trigger.kind {
        case "time":
            guard let time = automation.trigger.time, (0..<1440).contains(time) else { throw BridgeError(.badRequest, "Choose a time of day.") }
            automation.trigger.days = (automation.trigger.days ?? []).filter { (1...7).contains($0) }
            automation.trigger.shortcut = nil
        case "shortcut":
            guard let shortcut = automation.trigger.shortcut?.trimmingCharacters(in: .whitespaces), !shortcut.isEmpty, shortcut.count <= 16 else {
                throw BridgeError(.badRequest, "Press the shortcut you want.")
            }
            automation.trigger = Automation.Trigger(kind: "shortcut", shortcut: shortcut)
        default:
            automation.trigger = Automation.Trigger(kind: automation.trigger.kind)
        }
        if automation.cantRun == nil {
            guard !automation.steps.isEmpty else { throw BridgeError(.badRequest, "Add at least one step.") }
        }
        automation.recording = automation.recording.map { String($0.prefix(200_000)) }
        automation.steps = try automation.steps.prefix(20).map { step in
            var step = step
            guard automationStepTypes.contains(step.type) else { throw BridgeError(.badRequest, "Lima doesn't know the step \(step.type).") }
            step.id = String(step.id.prefix(64))
            switch step.type {
            case "openURLs":
                let urls = (step.urls ?? []).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                guard !urls.isEmpty else { throw BridgeError(.badRequest, "Add an address to open.") }
                guard urls.count <= 20 else { throw BridgeError(.badRequest, "A step opens at most 20 addresses.") }
                for url in urls where !isWebAddress(url) { throw BridgeError(.badRequest, "\(url.prefix(80)) isn't a web address.") }
                step.urls = urls
            case "openFolder":
                guard let folder = step.folder?.trimmingCharacters(in: .whitespaces), !folder.isEmpty else { throw BridgeError(.badRequest, "Choose a folder.") }
                step.folder = String(folder.prefix(120))
            case "mcpTool":
                guard let connection = step.connection, !connection.isEmpty, let tool = step.tool, !tool.isEmpty else {
                    throw BridgeError(.badRequest, "Choose a connected tool.")
                }
                step.connection = String(connection.prefix(120))
                step.tool = String(tool.prefix(120))
                if let arguments = step.arguments, let data = try? JSONEncoder().encode(arguments), data.count > 64_000 {
                    throw BridgeError(.badRequest, "The tool's inputs are too large.")
                }
            default:
                break
            }
            step.title = step.title.map { String($0.prefix(200)) }
            step.template = step.template.map { String($0.prefix(20_000)) }
            return step
        }
        automation.runs = Array((automation.runs ?? []).suffix(20))
        return automation
    }

    func registerAutomations() {
        // Only Lima's own windows read or change automations; apps reach
        // none of this (the MCP catalog has no automation tools).
        @Sendable func owner(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can change your automations") }
        }
        register("automation.save") { [unowned self] params, context in
            try owner(context)
            var next = try Self.sanitized(try params.decode("automation", as: Automation.self))
            let now = Date().timeIntervalSince1970 * 1000
            if let current = try await self.store.get(Automation.self, collection: Self.automationsCollection, id: next.id) {
                next.createdAt = current.createdAt
                next.runs = current.runs
                if !next.steps.isEmpty { next.cantRun = nil }
                next.recording = next.recording ?? current.recording
            } else { next.createdAt = now }
            next.updatedAt = now
            try await self.store.put(next, collection: Self.automationsCollection, id: next.id)
            self.broadcast("automation.changed", .object(["id": .string(next.id)]))
            return try JSONValue.from(next)
        }
        register("automation.list") { [unowned self] _, context in
            try owner(context)
            return try JSONValue.from(await self.automations())
        }
        register("automation.get") { [unowned self] params, context in
            try owner(context)
            await self.migrateRecordings()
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
            var run = try params.decode("run", as: Automation.Run.self)
            run.error = run.error.map { String($0.prefix(500)) }
            automation.runs = Array(((automation.runs ?? []) + [run]).suffix(20))
            try await self.store.put(automation, collection: Self.automationsCollection, id: automation.id)
            self.broadcast("automation.changed", .object(["id": .string(automation.id)]))
            return .null
        }
    }
}
