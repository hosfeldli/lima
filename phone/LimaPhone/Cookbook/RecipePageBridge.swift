import Foundation
import Observation
import UIKit
import WebKit

/// Answers the Mac's Cookbook page on the phone: every `window.lima` call it makes
/// (Engine/JS/phone-bridge.js posts them here), from the phone's own stores, so the
/// Mac's cookbook.js runs unchanged.
///
/// - `cookbook.list`, `cookbook.get`, `cookbook.put`: `CookbookStore`, whose records
///   are already the Mac's (Cookbook.swift). A recipe found on a page and not saved
///   yet is held here (`pending`) and kept only by Save to Cookbook.
/// - `pages.prefs`, `pages.pref`, `pages.setPref`: `PhonePagePrefs`, as PagePrefs.swift.
/// - `browser("cookbook", …)`: remove (after the phone asks), changed; migrate and
///   sync are the Mac's and are refused.
/// - `browser("recipeTimers", …)`: `CookTimers`, the phone's timers that sync with
///   the Macs, answered in LimaRecipeTimers' shape, and its `recipe.timers` event on
///   every change.
/// Anything else is refused with a reason, which the page shows or skips as it does
/// on the Mac when a call fails.
@MainActor
final class RecipePageBridge: NSObject {
    enum Failure: LocalizedError, Equatable {
        case unsupported(String)
        case invalid(String)
        var errorDescription: String? {
            switch self {
            case .unsupported(let what): "\(what) isn't in Lima for iPhone."
            case .invalid(let why): why
            }
        }
    }

    let store: CookbookStore
    let timers: CookTimers
    let prefs: PhonePagePrefs
    /// A recipe found on a page and not saved: the record Lima would keep.
    private(set) var pending: JSON?

    /// Sends an event to the page (`{ event, data }`).
    var emit: ((JSON) -> Void)?
    /// Asks before a recipe is deleted; true to delete it.
    var confirmRemove: (() async -> Bool)?
    /// The recipe was deleted (or the unsaved one put away).
    var onRemoved: (() -> Void)?
    /// A web address the page opens.
    var onOpen: ((URL) -> Void)?

    private var watching = false
    private var ending: Task<Void, Never>?
    private var lastCookbook: [String: JSON] = [:]

    init(store: CookbookStore = .shared, timers: CookTimers = .shared, prefs: PhonePagePrefs = .shared, pending: JSON? = nil) {
        self.store = store
        self.timers = timers
        self.prefs = prefs
        self.pending = pending
        super.init()
    }

    var isSaved: Bool { pending == nil }

    // MARK: Answering

    /// One call from the page: `kind` is request, browser or phone.
    func answer(kind: String, name: String, params: JSON) async throws -> JSON {
        switch (kind, name) {
        case ("request", "cookbook.list"): return .array(list())
        case ("request", "cookbook.get"): return get(params["id"].textValue)
        case ("request", "cookbook.put"): return try put(params["recipe"])
        case ("request", "pages.prefs"): return .object(prefs.all.mapValues(JSON.string))
        case ("request", "pages.pref"): return JSON(prefs.get(try PhonePagePrefs.check(params["key"].textValue)))
        case ("request", "pages.setPref"):
            let key = try PhonePagePrefs.check(params["key"].textValue)
            guard let value = params["value"].string else { throw Failure.invalid("That setting has no value.") }
            try prefs.set(key, value)
            return .null
        case ("browser", "cookbook"): return try await cookbook(params)
        case ("browser", "recipeTimers"): return try recipeTimers(params)
        case ("phone", "openTab"):
            if let url = URL(string: params["url"].textValue), ["http", "https"].contains(url.scheme?.lowercased() ?? "") { onOpen?(url) }
            return .null
        case ("phone", "copy"):
            UIPasteboard.general.string = params["text"].textValue
            return .null
        case ("request", _): throw Failure.unsupported("“\(name)”")
        case ("browser", _): throw Failure.unsupported("“\(name)”")
        default: throw Failure.unsupported("That")
        }
    }

    // MARK: The Cookbook

    /// As the Mac's `cookbook.list`: newest first, a photo only as `true`. The
    /// unsaved recipe is in it too, so the page treats it as any other.
    private func list() -> [JSON] {
        var records = store.newestFirst
        if let pending { records.insert(pending, at: 0) }
        return records.map { record in
            var out = record
            if !record["photo"].isNull, record["photo"].string?.isEmpty == false { out["photo"] = true }
            return out
        }
    }

    private func get(_ id: String) -> JSON {
        if let pending, pending["id"].string == id { return pending }
        return store.record(id) ?? .null
    }

    private func put(_ value: JSON) throws -> JSON {
        guard let id = value["id"].string else { throw Failure.invalid("That recipe's id isn't valid.") }
        if pending?["id"].string == id {
            // Not in the Cookbook yet: changes wait for Save to Cookbook.
            var kept = value
            kept["updatedAt"] = .number(LocalFiles.now())
            pending = kept
            return kept
        }
        let saved = try store.put(value)
        lastCookbook[id] = saved
        return saved
    }

    /// Saves the page's unsaved recipe, as it's been left (servings, ticks, notes),
    /// or finds the one this page's recipe already is.
    @discardableResult
    func save() throws -> JSON? {
        guard let record = pending else { return nil }
        let saved = try store.record(fromPage: record["recipe"]["source"]["url"].textValue) ?? store.put(record)
        pending = nil
        if let id = saved["id"].string { lastCookbook[id] = saved }
        emit?(["event": "cookbook.changed", "data": ["id": saved["id"]]])
        return saved
    }

    private func cookbook(_ payload: JSON) async throws -> JSON {
        switch payload["op"].textValue {
        case "remove":
            let id = payload["id"].textValue
            guard pending?["id"].string == id || store.record(id) != nil else { throw Failure.invalid("That recipe isn't in the Cookbook any more.") }
            if let confirmRemove, !(await confirmRemove()) { throw Failure.invalid("Kept in the Cookbook.") }
            if pending?["id"].string == id { pending = nil } else { store.delete(id) }
            onRemoved?()
            return true
        // The page saved with cookbook.put; CookbookStore already told sync.
        case "changed": return true
        case "migrate": throw Failure.unsupported("Moving recipes from the Notebook")
        case "sync": throw Failure.unsupported("The Cookbook's sync switch")
        case "cooking": return activeRun() ?? .null
        default: throw Failure.invalid("Unknown Cookbook request.")
        }
    }

    private func activeRun() -> JSON? {
        timers.activeRuns.first.map(pageRun)
    }

    // MARK: Timers

    /// A page timer's id, `cookbook:<recipe>:<step>:<index>` (LimaRecipeTimers' `localId`).
    static func parts(_ id: String) -> (recipe: String, step: Int, index: Int)? {
        let pieces = id.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard pieces.count == 4, pieces[0] == "cookbook", LocalFiles.safeID(pieces[1]), pieces[1].count <= 80,
              let step = Int(pieces[2]), let index = Int(pieces[3]), step >= 0, index >= 0, step < 10_000, index < 1000 else { return nil }
        return (pieces[1], step, index)
    }

    private func recipeTimers(_ payload: JSON) throws -> JSON {
        let op = payload["op"].string ?? "list"
        switch op {
        case "list": break
        case "start":
            guard let (recipe, step, index) = Self.parts(payload["id"].textValue) else { throw Failure.invalid("A timer needs an id.") }
            let minutes = payload["minutes"].number ?? 0
            let sid = CookTimers.syncID(recipe, step, index)
            let current = timers.visible.first { $0.sid == sid }
            switch current?.status(at: Date()) {
            case .running?: break
            case .paused?: timers.resume(sid)
            default:
                let seconds = Int((minutes * 60).rounded())
                guard (1...(3 * 24 * 3600)).contains(seconds) else { throw Failure.invalid("Timers run from a second to three days.") }
                timers.start(label: String(payload["label"].textValue.prefix(120)), recipe: recipe,
                             recipeTitle: String(payload["title"].textValue.prefix(120)), step: step, index: index, seconds: seconds)
            }
        case "pause":
            if let (recipe, step, index) = Self.parts(payload["id"].textValue) { timers.pause(CookTimers.syncID(recipe, step, index)) }
        case "add":
            // The page only ever adds five minutes ("Add 5 min"), as CookTimers does.
            guard (payload["minutes"].number ?? 5) == 5 else { throw Failure.invalid("Timers add five minutes at a time.") }
            if let (recipe, step, index) = Self.parts(payload["id"].textValue) { timers.addFive(CookTimers.syncID(recipe, step, index)) }
        case "reset":
            if let (recipe, step, index) = Self.parts(payload["id"].textValue) { timers.reset(CookTimers.syncID(recipe, step, index)) }
        case "run":
            let key = payload["recipe"].textValue
            guard key.hasPrefix("cookbook:"), LocalFiles.safeID(String(key.dropFirst(9))) else { throw Failure.invalid("A run needs a recipe.") }
            let recipe = String(key.dropFirst(9))
            if payload["stop"].bool == true {
                timers.stopRun(recipe: recipe)
            } else {
                let existing = timers.activeRuns.first { $0["cookbook"].string == recipe }
                let steps = payload["steps"].int ?? existing?["steps"].int ?? 1
                timers.setRun(recipe: recipe, step: payload["step"].int ?? existing?["step"].int ?? 0, steps: steps,
                              title: payload["title"].string ?? existing?["title"].string ?? "")
            }
        default: throw Failure.invalid("Unknown timer request.")
        }
        return snapshot()
    }

    /// The timers and runs as LimaRecipeTimers' `snapshot()` gives them to pages.
    func snapshot(at date: Date = Date()) -> JSON {
        let now = CookTimers.Timer.ms(date)
        let list: [JSON] = timers.visible.map { timer in
            let status = timer.status(at: date)
            var out: [String: JSON] = [
                "id": .string("cookbook:\(timer.cookbook):\(timer.step):\(timer.index)"), "sid": .string(timer.sid),
                "recipe": .string("cookbook:\(timer.cookbook)"), "cookbook": .string(timer.cookbook), "note": "",
                "step": JSON(timer.step), "title": .string(timer.title), "label": .string(timer.label),
                "state": .string(status.rawValue), "durationMs": .number(timer.durationMs),
            ]
            switch status {
            case .running:
                out["endsAt"] = .number(timer.endsAt ?? now)
                out["remainingMs"] = .number(max(0, (timer.endsAt ?? now) - now))
            case .paused: out["remainingMs"] = .number(timer.remainingMs ?? 0)
            default: out["remainingMs"] = 0
            }
            return .object(out)
        }
        return ["now": .number(now), "sound": true, "timers": .array(list), "runs": .array(timers.activeRuns.map(pageRun))]
    }

    private func pageRun(_ run: JSON) -> JSON {
        let recipe = run["cookbook"].textValue
        return ["recipe": .string("cookbook:\(recipe)"), "cookbook": .string(recipe), "steps": run["steps"], "step": run["step"],
                "startedAt": run["startedAt"], "title": run["title"], "note": ""]
    }

    // MARK: Events

    /// Tells the page of every change to the timers (`recipe.timers`), also when a
    /// running one runs out, and of a recipe another device changed (`cookbook.changed`).
    func watch() {
        guard !watching else { return }
        watching = true
        observeTimers()
        observeCookbook()
    }

    func stop() {
        watching = false
        ending?.cancel()
    }

    private func observeTimers() {
        guard watching else { return }
        withObservationTracking {
            _ = timers.all
            _ = timers.runs
            _ = timers.localRuns
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self, self.watching else { return }
                self.sendTimers()
                self.observeTimers()
            }
        }
        scheduleEnd()
    }

    private func sendTimers() {
        emit?(["event": "recipe.timers", "data": snapshot()])
        scheduleEnd()
    }

    /// The next running timer's end: the page hears it's done, as the Mac's do.
    private func scheduleEnd() {
        ending?.cancel()
        let now = Date()
        guard let next = timers.visible.filter({ $0.status(at: now) == .running }).compactMap(\.endsAt).min() else { return }
        let wait = max(0, next - CookTimers.Timer.ms(now)) + 50
        ending = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(wait)))
            guard !Task.isCancelled, let self, self.watching else { return }
            self.sendTimers()
        }
    }

    private func observeCookbook() {
        guard watching else { return }
        lastCookbook = store.records
        withObservationTracking {
            _ = store.records
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self, self.watching else { return }
                let before = self.lastCookbook
                let after = self.store.records
                for id in Set(before.keys).union(after.keys) where before[id] != after[id] {
                    self.emit?(["event": "cookbook.changed", "data": after[id] == nil ? ["id": .string(id), "deleted": true] : ["id": .string(id)]])
                }
                self.observeCookbook()
            }
        }
    }
}

/// What the Mac's pages remember on the phone (lib.js `loadPrefs`): view choices,
/// as the Mac's PagePrefs.swift keeps them, in one file with complete protection.
@MainActor
final class PhonePagePrefs {
    static let shared = PhonePagePrefs(file: LocalFiles.root.appendingPathComponent("Pages/prefs.json"))
    static let limit = 600
    static let valueLimit = 200_000

    let file: URL
    private var values: [String: String]?

    init(file: URL) { self.file = file }

    var all: [String: String] {
        if let values { return values }
        let read = (LocalFiles.read(file)?.objectValue ?? [:]).compactMapValues(\.string)
        values = read
        return read
    }

    func get(_ key: String) -> String? { all[key] }

    /// Empty text needs no entry; past the limit, the newest key is refused.
    func set(_ key: String, _ value: String) throws {
        guard value.utf8.count <= Self.valueLimit else { throw RecipePageBridge.Failure.invalid("That's too long to save.") }
        var next = all
        if value.isEmpty { next[key] = nil } else { next[key] = value }
        guard next.count <= Self.limit else { throw RecipePageBridge.Failure.invalid("Lima's pages have too many settings saved.") }
        values = next
        try LocalFiles.write(.object(next.mapValues(JSON.string)), to: file)
    }

    @discardableResult
    static func check(_ key: String) throws -> String {
        guard (1...300).contains(key.utf8.count), !key.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else {
            throw RecipePageBridge.Failure.invalid("That setting's name isn't valid.")
        }
        return key
    }
}

/// Takes the page's `window.lima` messages and replies (WKScriptMessageHandlerWithReply).
/// Holds the bridge weakly, so the web view doesn't keep it alive.
final class RecipePageMessages: NSObject, WKScriptMessageHandlerWithReply {
    weak var bridge: RecipePageBridge?
    init(bridge: RecipePageBridge) { self.bridge = bridge }

    @MainActor
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String, let name = body["name"] as? String else {
            return (nil, "Lima couldn't read that request.")
        }
        guard let bridge else { return (nil, "This recipe page has closed.") }
        do {
            let params = try JSON.parse(body["params"] as? String ?? "null")
            return (try await bridge.answer(kind: kind, name: name, params: params).text, nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }
}
