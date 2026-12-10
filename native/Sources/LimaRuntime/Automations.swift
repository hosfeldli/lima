import Foundation
import LimaProtocol

/// Automations: a short, deterministic list of steps you picked from a menu
/// (open addresses, open a folder's tabs, archive a folder, save your tabs
/// to the Notebook, create a daily note, run Cleanup or Clear All, run a
/// connected tool with saved inputs, show a notice, wait, copy a result,
/// open Today, run a note's script), started by ⌘K, a shortcut, a schedule (a time of day, every
/// few minutes or one date), a site you open, Lima opening or coming back to
/// your Mac. Never a model. A "Run a note script" step runs a function from
/// a note's own scripts in Lima's sandbox, with only the permissions you gave
/// that note (docs/architecture/note-scripts.md).
///
/// The runtime only keeps them. The browser runs them, so a time trigger
/// fires only while Lima is open, and nothing runs in the background.
/// Recordings from Teach Lima (Lima 5) are migrated: a recording that only
/// opened pages becomes an "Open addresses" step; anything else is kept to
/// view and export, marked as one that can't run.
struct Automation: Codable, Equatable, Sendable {
    struct Trigger: Codable, Equatable, Sendable {
        /// command (⌘K only), shortcut, time, interval, date, launch, wake, site
        var kind: String
        /// As macOS menus show it ("⌃⌥1"), for a shortcut.
        var shortcut: String?
        /// Minutes after midnight, for a time.
        var time: Int?
        /// 1 = Sunday … 7 = Saturday; empty or missing = every day. For
        /// time and interval.
        var days: [Int]?
        /// Minutes between runs, for an interval (5 to 720).
        var every: Int?
        /// The moment a date trigger runs once, in ms since 1970.
        var at: Double?
        /// Sites ("example.com", "example.com/team"), for a site trigger.
        var sites: [String]?
        /// A site trigger runs by itself when true; otherwise its icon in
        /// the address bar runs it.
        var auto: Bool?
    }

    struct Step: Codable, Equatable, Sendable {
        var id: String
        /// openURLs, openFolder, archiveFolder, saveTabs, dailyNote, cleanup,
        /// clearAll, mcpTool, notify, wait, copy, openToday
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
        /// How long a wait step waits (1 to 600).
        var seconds: Int?
        /// The ⌘K command a command step runs ("cleanup", "today-note"),
        /// from the one registry menus and ⌘K share.
        var command: String?
        /// What a pageActions step does on its page (Teach Lima): clicks
        /// and typing, each { kind, target: { tag, text, label, id,
        /// selector }, value? }. The page is `urls[0]`.
        var actions: JSONValue?
        /// A note script step (noteScript): the note's id and the function
        /// in its scripts to run (onSchedule unless you chose another).
        var note: String?
        var function: String?
    }

    /// Only when…: an automation that's due skips its run when these
    /// don't hold (and says so in its history).
    struct Conditions: Codable, Equatable, Sendable {
        /// 1 = Sunday … 7 = Saturday; any trigger.
        var days: [Int]?
        /// A sidebar folder that must have tabs open.
        var folderHasTabs: String?
    }

    struct Run: Codable, Equatable, Sendable {
        var at: Double
        var ok: Bool
        var stepsDone: Int
        /// 1-based, the step that failed.
        var failedStep: Int?
        var error: String?
        /// command, shortcut, time, launch, preview, shortcuts (Apple Shortcuts), retry
        var trigger: String
        /// Why a due run didn't happen ("Only on weekdays"); nothing ran.
        var skipped: String?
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
    var conditions: Conditions?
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

    static let automationStepTypes: Set<String> = ["openURLs", "openFolder", "archiveFolder", "saveTabs", "dailyNote", "cleanup", "clearAll",
                                                   "mcpTool", "notify", "wait", "copy", "openToday", "command", "pageActions", "noteScript"]
    static let automationTriggers: Set<String> = ["command", "shortcut", "time", "interval", "date", "launch", "wake", "site"]

    /// "https://www.Example.com/team/" → "example.com/team"; nil when it isn't a site.
    static func automationSite(_ text: String) -> String? {
        var value = text.trimmingCharacters(in: .whitespaces).lowercased()
        for prefix in ["https://", "http://"] where value.hasPrefix(prefix) { value.removeFirst(prefix.count) }
        if value.hasPrefix("www.") { value.removeFirst(4) }
        while value.hasSuffix("/") { value.removeLast() }
        guard value.count <= 200, value.range(of: #"^[a-z0-9-]+(\.[a-z0-9-]+)+(/[^\s?#]*)?$"#, options: .regularExpression) != nil else { return nil }
        return value
    }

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
            automation.trigger = Automation.Trigger(kind: "time", time: time, days: (automation.trigger.days ?? []).filter { (1...7).contains($0) })
        case "interval":
            guard let every = automation.trigger.every, (5...720).contains(every) else {
                throw BridgeError(.badRequest, "Choose how often, from every 5 minutes to every 12 hours.")
            }
            automation.trigger = Automation.Trigger(kind: "interval", days: (automation.trigger.days ?? []).filter { (1...7).contains($0) }, every: every)
        case "date":
            guard let at = automation.trigger.at, at.isFinite, at > 0 else { throw BridgeError(.badRequest, "Choose a date and time.") }
            automation.trigger = Automation.Trigger(kind: "date", at: at)
        case "site":
            let sites = (automation.trigger.sites ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            guard !sites.isEmpty else { throw BridgeError(.badRequest, "Add a site, like example.com.") }
            guard sites.count <= 20 else { throw BridgeError(.badRequest, "An automation watches at most 20 sites.") }
            let clean = try sites.map { site in
                guard let value = automationSite(site) else { throw BridgeError(.badRequest, "\(site.prefix(80)) isn't a site.") }
                return value
            }
            var unique: [String] = []
            for site in clean where !unique.contains(site) { unique.append(site) }
            automation.trigger = Automation.Trigger(kind: "site", sites: unique, auto: automation.trigger.auto == true)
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
            case "openFolder", "archiveFolder":
                guard let folder = step.folder?.trimmingCharacters(in: .whitespaces), !folder.isEmpty else { throw BridgeError(.badRequest, "Choose a folder.") }
                step.folder = String(folder.prefix(120))
            case "wait":
                guard let seconds = step.seconds, (1...600).contains(seconds) else { throw BridgeError(.badRequest, "Wait from 1 second to 10 minutes.") }
            case "notify":
                guard let title = step.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else {
                    throw BridgeError(.badRequest, "Write what the notice says.")
                }
            case "mcpTool":
                guard let connection = step.connection, !connection.isEmpty, let tool = step.tool, !tool.isEmpty else {
                    throw BridgeError(.badRequest, "Choose a connected tool.")
                }
                step.connection = String(connection.prefix(120))
                step.tool = String(tool.prefix(120))
                if let arguments = step.arguments, let data = try? JSONEncoder().encode(arguments), data.count > 64_000 {
                    throw BridgeError(.badRequest, "The tool's inputs are too large.")
                }
            case "pageActions":
                guard let url = step.urls?.first?.trimmingCharacters(in: .whitespaces), isWebAddress(url) else {
                    throw BridgeError(.badRequest, "A page step needs the page's address.")
                }
                guard case .array(let actions)? = step.actions, !actions.isEmpty else { throw BridgeError(.badRequest, "Teach Lima at least one click or typing on the page.") }
                guard actions.count <= 40 else { throw BridgeError(.badRequest, "A page step does at most 40 things.") }
                if let data = try? JSONEncoder().encode(step.actions), data.count > 40_000 { throw BridgeError(.badRequest, "The page step is too large.") }
                step.urls = [url]
            case "command":
                guard let command = step.command?.trimmingCharacters(in: .whitespaces), !command.isEmpty, command.count <= 200 else {
                    throw BridgeError(.badRequest, "Choose a command.")
                }
                step.command = command
            case "noteScript":
                guard let note = step.note?.trimmingCharacters(in: .whitespaces), !note.isEmpty, note.count <= 128 else {
                    throw BridgeError(.badRequest, "Choose a note with a script.")
                }
                let chosen = step.function?.trimmingCharacters(in: .whitespaces) ?? ""
                let function = chosen.isEmpty ? "onSchedule" : chosen
                guard function.range(of: #"^[A-Za-z_$][A-Za-z0-9_$]{0,39}$"#, options: .regularExpression) != nil else {
                    throw BridgeError(.badRequest, "\(function.prefix(40)) isn't a function name.")
                }
                step.note = note
                step.function = function
            default:
                break
            }
            if step.type != "command" { step.command = nil }
            if step.type != "pageActions" { step.actions = nil }
            if step.type != "noteScript" { step.note = nil; step.function = nil }
            step.title = step.title.map { String($0.prefix(200)) }
            step.template = step.template.map { String($0.prefix(20_000)) }
            return step
        }
        if let conditions = automation.conditions {
            let days = (conditions.days ?? []).filter { (1...7).contains($0) }
            let folder = conditions.folderHasTabs?.trimmingCharacters(in: .whitespaces).prefix(120).description
            automation.conditions = days.isEmpty && (folder ?? "").isEmpty ? nil
                : Automation.Conditions(days: days.isEmpty ? nil : Array(Set(days)).sorted(), folderHasTabs: (folder ?? "").isEmpty ? nil : folder)
        }
        automation.runs = Array((automation.runs ?? []).suffix(20))
        return automation
    }

    /// Runs an automation from outside the browser (Apple Shortcuts, App
    /// Intents): the browser runs it in its front regular window, as ⌘K
    /// would, and answers. Lima must be open; nothing runs in the background.
    /// `idOrTitle` is an automation's id or its name (any case).
    ///
    /// Answers { ok, steps: [{ index, title, ok, detail }], failedStep?, error?, result }.
    func runAutomationFromShortcuts(_ idOrTitle: String, timeout: Double = 120) async throws -> JSONValue {
        let automation = try await automationNamed(idOrTitle)
        return try await browserCalls.call(self, kind: "automation.run", payload: ["id": .string(automation.id), "trigger": .string("shortcuts")], timeout: timeout)
    }

    /// The runnable automation with this id or name (any case).
    func automationNamed(_ idOrTitle: String) async throws -> Automation {
        let all = await automations()
        let wanted = idOrTitle.trimmingCharacters(in: .whitespaces)
        guard let automation = all.first(where: { $0.id == wanted }) ?? all.first(where: { $0.title.caseInsensitiveCompare(wanted) == .orderedSame }) else {
            throw BridgeError(.badRequest, "There's no automation called \(wanted.prefix(80)).")
        }
        guard automation.cantRun == nil else { throw BridgeError(.badRequest, automation.cantRun ?? "That automation can't run.") }
        guard automation.enabled != false else { throw BridgeError(.badRequest, "“\(automation.title)” is turned off.") }
        return automation
    }

    /// Automations Shortcuts can offer: [{ id, title }], runnable ones only.
    func automationsForShortcuts() async -> [(id: String, title: String)] {
        await automations().filter { $0.cantRun == nil && $0.enabled != false && !$0.steps.isEmpty }.map { ($0.id, $0.title) }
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
