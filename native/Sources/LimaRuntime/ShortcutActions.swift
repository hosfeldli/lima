import Foundation
import LimaNotes
import LimaProtocol

/// What Apple Shortcuts can ask of Lima (App Intents in Lima's helper,
/// `LimaShortcuts`). Notes and searches run here; anything in a window
/// (opening, Save Page, Cleanup, Clear All, automations) goes to the
/// browser, which runs the same code as the ⌘K command. Private windows
/// are never used.
extension Runtime {
    /// What a Shortcuts connection may call.
    static let shortcutsEntryMethods: Set<String> = ["host.hello", "host.identify", "host.ping", "shortcuts.run"]

    /// Actions that need a Lima window.
    static let shortcutBrowserActions: Set<String> = ["openURL", "openFolder", "openNote", "folders", "savePage", "cleanup", "clearAll", "runAutomation"]

    func registerShortcutActions() {
        register("shortcuts.run") { [unowned self] params, context in
            guard context.origin == .shortcuts || context.origin == .browser else {
                throw BridgeError(.notAuthorized, "Only Shortcuts and Lima itself run Shortcuts actions.")
            }
            return try await self.runShortcut(try params.string("action"), params?.objectValue ?? [:])
        }
    }

    func runShortcut(_ action: String, _ params: [String: JSONValue]) async throws -> JSONValue {
        func text(_ key: String, limit: Int) -> String {
            String((params[key]?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
        }
        switch action {
        case "newNote":
            let body = text("text", limit: 200_000)
            var title = text("title", limit: 120)
            if title.isEmpty { title = body.split(separator: "\n").first.map { String($0.prefix(80)) } ?? "" }
            let note = try await notes.create(title: title.isEmpty ? "Untitled" : title, kind: .classic, markdown: body)
            return .object(["message": .string("Saved “\(note.title)” to the Notebook"), "id": .string(note.id), "title": .string(note.title)])
        case "searchNotes":
            let query = text("query", limit: 200)
            guard !query.isEmpty else { throw BridgeError(.badRequest, "Say what to search your notes for.") }
            let response = await search.search(query, mode: .everything, limit: 20, source: "note", notes: await notes.searchableIDs())
            var found: [JSONValue] = []
            for result in response.results where result.source == "note" {
                guard let note = try? await notes.get(String(result.key.dropFirst(5))), note.trashedAt == nil else { continue }
                found.append(.object(["id": .string(note.id), "title": .string(note.title),
                                      "text": .string(String(note.markdown.prefix(2000)))]))
            }
            return .object(["message": .string(found.isEmpty ? "No notes match “\(query)”." : "\(found.count) notes match “\(query)”."),
                            "notes": .array(found)])
        case "notes":
            // Notes for Shortcuts to pass on: by id, by a search, or the
            // most recent. Never locked, trashed or archived notes.
            let shown = await notes.searchableIDs()
            @Sendable func entry(_ note: Note) -> JSONValue { .object(["id": .string(note.id), "title": .string(note.title)]) }
            func offered(_ note: Note?) -> Note? {
                guard let note, shown.contains(note.id), note.secured != true, note.kind == .classic else { return nil }
                return note
            }
            let ids = text("ids", limit: 20_000).split(separator: "\n").map(String.init)
            if !ids.isEmpty {
                var found: [JSONValue] = []
                for id in ids.prefix(100) { if let note = offered(try? await notes.get(id)) { found.append(entry(note)) } }
                return .object(["notes": .array(found)])
            }
            let query = text("query", limit: 200)
            if query.isEmpty {
                var recent: [JSONValue] = []
                for summary in await notes.list() where recent.count < 20 {
                    if let note = offered(try? await notes.get(summary.id)) { recent.append(entry(note)) }
                }
                return .object(["notes": .array(recent)])
            }
            let response = await search.search(query, mode: .everything, limit: 20, source: "note", notes: shown)
            var found: [JSONValue] = []
            var seen = Set<String>()
            for result in response.results where result.source == "note" {
                guard let note = offered(try? await notes.get(String(result.key.dropFirst(5)))), seen.insert(note.id).inserted else { continue }
                found.append(entry(note))
            }
            // Titles the index hasn't caught up with yet.
            for summary in await notes.list() where found.count < 20 && summary.title.localizedCaseInsensitiveContains(query) {
                guard let note = offered(try? await notes.get(summary.id)), seen.insert(note.id).inserted else { continue }
                found.append(entry(note))
            }
            return .object(["message": .string(found.isEmpty ? "No notes match “\(query)”." : "\(found.count) notes match “\(query)”."),
                            "notes": .array(found)])
        case "appendNote":
            let addition = text("text", limit: 200_000)
            guard !addition.isEmpty else { throw BridgeError(.badRequest, "Give Lima some text to add.") }
            let id = text("id", limit: 200)
            guard let note = try? await notes.get(id), note.trashedAt == nil, note.kind == .classic else {
                throw BridgeError(.badRequest, "That note is gone. Choose another one.")
            }
            guard note.secured != true else { throw BridgeError(.notAuthorized, "“\(note.title)” is locked. Open it in Lima to add to it.") }
            let markdown = note.markdown.isEmpty ? addition : note.markdown + "\n\n" + addition
            let updated = try await notes.apply([.setMarkdown(markdown)], to: id, author: .user)
            return .object(["message": .string("Added to “\(updated.title)”"), "id": .string(updated.id), "title": .string(updated.title)])
        case "automations":
            let names = await automations().filter { $0.enabled != false }.map(\.title)
            return .object(["names": .array(names.map(JSONValue.string))])
        case _ where Self.shortcutBrowserActions.contains(action):
            guard hasBrowserClients else {
                throw BridgeError(.deadlineExceeded, "noWindow: Open Lima to run this Shortcut.")
            }
            var payload = params
            payload["action"] = .string(action)
            payload["kind"] = nil
            payload["requestId"] = nil
            return try await browserCalls.call(self, kind: "shortcut", payload: payload, timeout: 30)
        default:
            throw BridgeError(.badRequest, "Lima doesn't know the Shortcut action “\(action.prefix(40))”. Update Lima.")
        }
    }
}
