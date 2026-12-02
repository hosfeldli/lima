import Foundation
import LimaNotes
import LimaProtocol

/// One tool Lima offers to apps that connect to it. Every call goes through
/// `mcp.tool`: hard denials, grants, bulk previews and the activity log are
/// all decided here, in the runtime, never in the MCP process or the browser.
struct MCPToolDefinition: Sendable {
    var name: String
    var description: String
    var properties: [String: JSONValue]
    var required: [String]
    var run: @Sendable (MCPCall) async throws -> JSONValue

    var schema: JSONValue {
        .object(["name": .string(name), "description": .string(description), "inputSchema": .object([
            "type": .string("object"), "properties": .object(properties), "required": .array(required.map(JSONValue.string)),
        ])])
    }
}

/// One call from an app as it passes the gate. Tools say what they touch
/// (`target`) and how to put it back (`undo`) for the activity log.
final class MCPCall: @unchecked Sendable {
    let runtime: Runtime
    let connection: MCPAppConnection
    let context: CallContext
    let arguments: [String: JSONValue]
    var target = ""
    var undo: JSONValue?

    init(runtime: Runtime, connection: MCPAppConnection, context: CallContext, arguments: [String: JSONValue]) {
        self.runtime = runtime
        self.connection = connection
        self.context = context
        self.arguments = arguments
    }

    var name: String { connection.name }
    func string(_ key: String) -> String? { arguments[key]?.stringValue.flatMap { $0.isEmpty ? nil : $0 } }
    func strings(_ key: String) -> [String] { (arguments[key]?.arrayValue ?? []).compactMap(\.stringValue) }

    /// Goes ahead if the app holds a grant covering `scope`; otherwise asks.
    /// "Allow Once" covers this call only.
    func require(_ capability: MCPCapability, scope: String = MCPScope.all, _ question: String,
                 detail: String? = nil, scopeButton: String? = "Always Allow") async throws {
        if await runtime.mcpAccess.allows(connection.id, session: context.session, capability, scope: scope) { return }
        let duration = try await runtime.askMCP(MCPPrompt(kind: .grant, connection: connection.id, client: name,
            question: "\(name) wants to \(question)", detail: detail, scopeButton: scopeButton), context: context)
        try await runtime.mcpAccess.grant(connection.id, session: context.session, capability, scope: scope, duration: duration)
    }

    /// Bulk actions (closing more than 5 tabs, editing more than 3 notes in
    /// a short time) always show what will change first, even when granted.
    func previewIfBulk(_ kind: String, limit: Int, items: [(id: String, label: String)], question: String, confirm: String) async throws {
        guard let window = await runtime.mcpAccess.bulk(connection.id, kind: kind, targets: items.map { $0.id + "\u{1F}" + $0.label }, limit: limit)
        else { return }
        _ = try await runtime.askMCP(MCPPrompt(kind: .preview, connection: connection.id, client: name,
            question: "\(name) wants to \(question)", items: window.map { String($0.split(separator: "\u{1F}", maxSplits: 1).last ?? "") },
            confirmButton: confirm), context: context)
        await runtime.mcpAccess.resetBulk(connection.id, kind: kind)
    }

    /// Asks the browser to do something in a regular (never private) window.
    func browser(_ kind: String, _ payload: [String: JSONValue] = [:]) async throws -> JSONValue {
        guard runtime.hasBrowserClients || runtime.browserCalls.responder != nil else {
            throw BridgeError(.badRequest, "Open a Lima window first.")
        }
        return try await runtime.browserCalls.call(runtime, kind: kind, payload: payload)
    }

    /// Runs a runtime method once the gate has allowed the call. Methods
    /// can't be reached by apps any other way.
    func method(_ method: String, _ params: [String: JSONValue]) async throws -> JSONValue {
        guard let handler = runtime.handler(method) else { throw BridgeError(.unknownMethod, method) }
        return try await handler(.object(params), CallContext(client: nil, origin: .browser))
    }
}

extension Runtime {
    /// Shows one permission sheet in Lima and waits for the answer.
    func askMCP(_ prompt: MCPPrompt, context: CallContext) async throws -> MCPGrant.Duration {
        if context.client != nil {
            try await requireExternalMCP()
            guard hasBrowserClients else { throw BridgeError(.notAuthorized, "Open a Lima window to answer.") }
        }
        let answer = try await mcpApprovals.request(self, prompt)
        // Revoked while the sheet was open: nothing goes ahead.
        if context.client != nil { try await requireExternalMCP() }
        guard await mcpAccess.connection(session: context.session) != nil else {
            throw BridgeError(.notAuthorized, "\(prompt.client)'s access to Lima is turned off.")
        }
        return answer
    }
}

// MARK: The gate

extension Runtime {
    /// What apps connected to Lima may call. Nothing else is reachable.
    static let mcpEntryMethods: Set<String> = ["host.hello", "host.identify", "host.ping", "mcp.tools", "mcp.tool"]

    func registerMCPTools() {
        register("mcp.tools") { _, context in
            guard context.origin == .mcp else { throw BridgeError(.badRequest, "for apps connected to Lima") }
            return .array(MCPTools.catalog.map(\.schema))
        }
        register("mcp.tool") { [unowned self] params, context in
            guard context.origin == .mcp else { throw BridgeError(.badRequest, "for apps connected to Lima") }
            guard let connection = await self.mcpAccess.connection(session: context.session) else {
                throw BridgeError(.notAuthorized, "This app's access to Lima is turned off.")
            }
            let name = try params.string("name")
            guard let tool = MCPTools.catalog.first(where: { $0.name == name }) else {
                throw BridgeError(.badRequest, "unknown tool \(name)")
            }
            let arguments = params?["arguments"]
            if let problem = MCPTools.validate(arguments, properties: tool.properties, required: tool.required) {
                throw BridgeError(.badRequest, "invalid arguments for \(name): \(problem)")
            }
            let call = MCPCall(runtime: self, connection: connection, context: context, arguments: arguments?.objectValue ?? [:])
            var entry = MCPActivityEntry(id: UUID().uuidString, connection: connection.id, at: MCPAccess.now(), tool: name,
                                         target: "", result: "done")
            do {
                let output = try await tool.run(call)
                entry.target = call.target
                entry.undo = call.undo
                await self.mcpAccess.log(entry)
                self.broadcast("mcp.activity", .object(["connection": .string(connection.id)]))
                return MCPTools.content(output)
            } catch {
                let failure = (error as? BridgeError) ?? BridgeError(.internalError, String(describing: error))
                entry.target = call.target
                entry.result = failure.code == .notAuthorized || failure.code == .deadlineExceeded ? "denied" : "failed"
                entry.detail = String(failure.message.prefix(300))
                await self.mcpAccess.log(entry)
                self.broadcast("mcp.activity", .object(["connection": .string(connection.id)]))
                throw failure
            }
        }
    }
}

enum MCPTools {
    /// Checks arguments against a tool's schema before anything runs.
    static func validate(_ arguments: JSONValue?, properties: [String: JSONValue], required: [String]) -> String? {
        if let arguments, arguments != .null, arguments.objectValue == nil { return "arguments must be an object" }
        let values = arguments?.objectValue ?? [:]
        for name in required {
            guard let value = values[name], value != .null else { return "missing required argument '\(name)'" }
            if value.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true { return "argument '\(name)' is empty" }
            if value.arrayValue?.isEmpty == true { return "argument '\(name)' is empty" }
        }
        for (name, value) in values where value != .null {
            guard let schema = properties[name] else { return "unknown argument '\(name)'" }
            switch schema["type"]?.stringValue {
            case "string":
                guard let text = value.stringValue else { return "argument '\(name)' must be a string" }
                if let choices = schema["enum"]?.arrayValue?.compactMap(\.stringValue), !choices.contains(text) {
                    return "argument '\(name)' must be one of \(choices.joined(separator: ", "))"
                }
            case "integer":
                guard let number = value.doubleValue, number.isFinite, number == number.rounded() else { return "argument '\(name)' must be a whole number" }
                if let minimum = schema["minimum"]?.doubleValue, number < minimum { return "argument '\(name)' must be at least \(Int(minimum))" }
                if let maximum = schema["maximum"]?.doubleValue, number > maximum { return "argument '\(name)' must be at most \(Int(maximum))" }
            case "boolean": if value.boolValue == nil { return "argument '\(name)' must be true or false" }
            case "array":
                guard let items = value.arrayValue, items.allSatisfy({ $0.stringValue != nil }) else { return "argument '\(name)' must be a list of strings" }
                if items.count > 200 { return "argument '\(name)' has more than 200 items" }
            default: break
            }
        }
        return nil
    }

    /// MCP tool result content: an image, or text.
    static func content(_ output: JSONValue) -> JSONValue {
        if output["type"]?.stringValue == "image", let png = output["png"]?.stringValue {
            return .object(["content": .array([.object(["type": .string("image"), "data": .string(png), "mimeType": .string("image/png")])])])
        }
        // A command's text result is just its text.
        let text = output.stringValue ?? (output["type"]?.stringValue == "text" ? output["text"]?.stringValue : nil) ?? String(decoding: (try? JSONEncoder().encode(output)) ?? Data(), as: UTF8.self)
        return .object(["content": .array([.object(["type": .string("text"), "text": .string(text)])])])
    }

    // MARK: Helpers

    static func string(_ description: String, _ choices: [String]? = nil) -> JSONValue {
        var schema: [String: JSONValue] = ["type": .string("string"), "description": .string(description)]
        if let choices { schema["enum"] = .array(choices.map(JSONValue.string)) }
        return .object(schema)
    }
    static func list(_ description: String) -> JSONValue {
        .object(["type": .string("array"), "items": .object(["type": .string("string")]), "description": .string(description)])
    }
    static let tabArgument = string("A tab id from tabs_list. Leave it out for the tab you're looking at.")

    /// A web address an app may open: http or https, never Lima's own
    /// pages, browser internals or the password manager.
    static func webURL(_ text: String) throws -> URL {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate = trimmed.contains("://") || trimmed.contains(":") && !trimmed.contains(".") ? trimmed : "https://" + trimmed
        guard let url = URL(string: candidate) else { throw BridgeError(.badRequest, "That isn't a web address.") }
        if let denial = MCPHardDenial.forURL(url) { throw denial.error }
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host?.isEmpty == false, url.user == nil, url.password == nil else {
            throw BridgeError(.notAuthorized, "Apps can open only web addresses.")
        }
        return url
    }

    /// "github.com/anthropics/…" for prompts and the log.
    static func short(_ url: String) -> String {
        guard let parsed = URL(string: url), let host = parsed.host else { return String(url.prefix(80)) }
        let path = parsed.path == "/" ? "" : parsed.path
        let full = MCPScope.normalizedHost(host) + path
        return full.count > 60 ? String(full.prefix(59)) + "…" : full
    }

    static func quoted(_ text: String) -> String { "“\(text.count > 60 ? String(text.prefix(59)) + "…" : text)”" }

    /// Tabs the browser describes, never one in a private window.
    static func tabs(_ value: JSONValue) -> [JSONValue] {
        (value["tabs"]?.arrayValue ?? []).filter { $0["private"]?.boolValue != true }
    }

    static func describeTab(_ call: MCPCall, _ id: String?) async throws -> JSONValue {
        let found = tabs(try await call.browser("mcp.tabs.describe", id.map { ["ids": .array([.string($0)])] } ?? [:]))
        guard let tab = found.first else { throw BridgeError(.badRequest, "There's no such tab in your regular windows.") }
        return tab
    }

    /// A page the app may read: on the web, and its site granted.
    static func readablePage(_ call: MCPCall, _ verb: String) async throws -> (tab: JSONValue, url: String) {
        let tab = try await describeTab(call, call.string("tab"))
        let address = tab["url"]?.stringValue ?? ""
        call.target = short(address)
        let url = try webURL(address)
        try await call.require(.pageRead, scope: MCPScope.site(url.host ?? ""), "\(verb) \(short(address))",
                               scopeButton: "Allow for This Site")
        return (tab, address)
    }

    // MARK: Notes

    /// Each note's folder path ("Notes/Recipes"), from the bookmark tree.
    static func noteFolders(_ call: MCPCall) async -> [String: String] {
        guard let outline = try? await call.browser("notesOutline") else { return [:] }
        var folders: [String: String] = [:]
        for folder in outline.arrayValue ?? [] {
            let path = folder["folder"]?.stringValue ?? "Notes"
            for note in folder["notes"]?.arrayValue ?? [] { if let id = note["id"]?.stringValue { folders[id] = path } }
        }
        return folders
    }

    /// Asks for one note, scoped to its folder.
    static func requireNote(_ call: MCPCall, _ capability: MCPCapability, id: String, folders: [String: String]? = nil) async throws -> (Note, String) {
        guard let note = try? await call.runtime.notes.get(id), note.trashedAt == nil else { throw BridgeError(.badRequest, "There's no note with that id.") }
        var known = folders
        if known == nil { known = await noteFolders(call) }
        let folder = known?[id] ?? "Notes"
        call.target = "note " + quoted(note.title)
        let verb = capability == .notesRead ? "read the note" : "change the note"
        try await call.require(capability, scope: MCPScope.folder(folder), "\(verb) \(quoted(note.title))",
                               detail: "In \(folder)", scopeButton: "Allow for This Folder")
        return (note, folder)
    }

    /// Notes the app may see in lists and search. With nothing granted it
    /// asks once to see them all.
    static func readableNotes(_ call: MCPCall) async throws -> (folders: [String: String], visible: (String) -> Bool) {
        let folders = await noteFolders(call)
        let access = call.runtime.mcpAccess, id = call.connection.id, session = call.context.session
        if await access.allows(id, session: session, .notesRead, scope: MCPScope.all) { return (folders, { _ in true }) }
        var allowed: Set<String> = []
        for path in Set(folders.values).union(["Notes"]) where await access.allows(id, session: session, .notesRead, scope: MCPScope.folder(path)) {
            allowed.insert(path)
        }
        if allowed.isEmpty {
            try await call.require(.notesRead, "see the list of your notes", scopeButton: "Allow for All Notes")
            return (folders, { _ in true })
        }
        return (folders, { allowed.contains(folders[$0] ?? "Notes") })
    }

    static func writeNote(_ call: MCPCall, id: String, markdown: (Note) -> String, verb: String) async throws -> JSONValue {
        let (note, _) = try await requireNote(call, .notesWrite, id: id)
        try await call.previewIfBulk("notes", limit: MCPAccess.bulkNotes, items: [(note.id, note.title)],
                                     question: "change several notes", confirm: "Allow Changes")
        let changed = try await call.runtime.notes.apply([.setMarkdown(markdown(note))], to: id, author: .agent("mcp:\(call.connection.id)"),
                                                          baseRevision: note.revision)
        call.undo = .object(["kind": .string("note"), "id": .string(id), "revision": .number(Double(changed.revision)),
                             "markdown": .string(note.markdown)])
        return .object(["id": .string(id), "title": .string(changed.title), "revision": .number(Double(changed.revision)), "verb": .string(verb)])
    }

    /// "Recipes" for "Notes/Recipes"; organize takes paths inside Notes.
    static func insideNotes(_ path: String) -> String {
        path == "Notes" ? "" : path.hasPrefix("Notes/") ? String(path.dropFirst(6)) : path
    }

    // MARK: Catalog

    static let catalog: [MCPToolDefinition] = tabTools + pageTools + organizeTools + noteTools + placesTools + utilityTools

    static let tabTools: [MCPToolDefinition] = [
        MCPToolDefinition(name: "tabs_list", description: "List the tabs in the user's current Lima window (id, title, address, folder). Private windows are never included.",
                          properties: [:], required: []) { call in
            call.target = "open tabs"
            try await call.require(.tabsRead, "see your open tabs")
            let list = tabs(try await call.browser("mcp.tabs.list"))
            return .array(list.map { tab in .object(tab.objectValue?.filter { $0.key != "private" } ?? [:]) })
        },
        MCPToolDefinition(name: "tabs_open", description: "Open a web address in a new tab (in the background unless background is false).",
                          properties: ["url": string("http or https address"), "background": .object(["type": .string("boolean")])], required: ["url"]) { call in
            let url = try webURL(call.string("url") ?? "")
            call.target = short(url.absoluteString)
            try await call.require(.tabsManage, "open \(short(url.absoluteString)) in a new tab")
            return try await call.browser("mcp.tabs.open", ["url": .string(url.absoluteString),
                                                           "background": .bool(call.arguments["background"]?.boolValue ?? true)])
        },
        MCPToolDefinition(name: "tabs_close", description: "Close tabs by id. Pinned tabs, the tab the user is on and tabs in a call stay open. Closing more than 5 tabs shows the user a preview first. The user can undo it.",
                          properties: ["ids": list("Tab ids from tabs_list")], required: ["ids"]) { call in
            let found = tabs(try await call.browser("mcp.tabs.describe", ["ids": .array(call.strings("ids").map(JSONValue.string))]))
            guard !found.isEmpty else { throw BridgeError(.badRequest, "None of those tabs are open in your regular windows.") }
            let items = found.map { (id: $0["id"]?.stringValue ?? "", label: ($0["title"]?.stringValue ?? "") + " — " + short($0["url"]?.stringValue ?? "")) }
            let first = found[0]["title"]?.stringValue ?? "a tab"
            call.target = found.count == 1 ? "tab " + quoted(first) : "\(found.count) tabs"
            try await call.require(.tabsManage, found.count == 1 ? "close the tab \(quoted(first))" : "close \(found.count) tabs")
            try await call.previewIfBulk("tabs.close", limit: MCPAccess.bulkTabs, items: items,
                                         question: "close these tabs", confirm: "Close Tabs")
            let result = try await call.browser("mcp.tabs.close", ["ids": .array(items.map { .string($0.id) })])
            if let run = result["run"]?.stringValue, (result["closed"]?.intValue ?? 0) > 0 {
                call.undo = .object(["kind": .string("cleanup"), "run": .string(run)])
            }
            return result
        },
        MCPToolDefinition(name: "tabs_switch", description: "Show a tab.", properties: ["tab": tabArgument], required: ["tab"]) { call in
            let tab = try await describeTab(call, call.string("tab"))
            call.target = "tab " + quoted(tab["title"]?.stringValue ?? "")
            try await call.require(.tabsManage, "switch to the tab \(quoted(tab["title"]?.stringValue ?? ""))")
            return try await call.browser("mcp.tabs.switch", ["id": tab["id"] ?? .null])
        },
        MCPToolDefinition(name: "tabs_move", description: "Move a tab into a folder (a folder id from folders_list). The user can undo it.",
                          properties: ["tab": tabArgument, "folder": string("Folder id from folders_list")], required: ["tab", "folder"]) { call in
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            call.target = "tab " + quoted(title)
            try await call.require(.tabsManage, "move the tab \(quoted(title)) into a folder")
            let result = try await call.browser("mcp.tabs.move", ["id": tab["id"] ?? .null, "folder": .string(call.string("folder") ?? "")])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            return result
        },
        MCPToolDefinition(name: "tabs_navigate", description: "Go to a web address in a tab, or go back, forward or reload.",
                          properties: ["tab": tabArgument, "action": string("go (default), back, forward or reload", ["go", "back", "forward", "reload"]),
                                       "url": string("For go: http or https address")], required: []) { call in
            let action = call.string("action") ?? "go"
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            var payload: [String: JSONValue] = ["id": tab["id"] ?? .null, "action": .string(action)]
            if action == "go" {
                guard let address = call.string("url") else { throw BridgeError(.badRequest, "go needs a url") }
                let url = try webURL(address)
                payload["url"] = .string(url.absoluteString)
                call.target = short(url.absoluteString)
                try await call.require(.navigation, "go to \(short(url.absoluteString))")
            } else {
                call.target = "tab " + quoted(title)
                try await call.require(.navigation, "\(action == "reload" ? "reload" : "go \(action) in") the tab \(quoted(title))")
            }
            return try await call.browser("mcp.tabs.navigate", payload)
        },
    ]

    static let pageTools: [MCPToolDefinition] = [
        MCPToolDefinition(name: "page_read", description: "Read a page's text: the whole text (default), the reader-view article, or the user's selection.",
                          properties: ["tab": tabArgument, "part": string("text, article or selection", ["text", "article", "selection"])], required: []) { call in
            let (tab, url) = try await readablePage(call, "read the page")
            return try await call.browser("mcp.page.read", ["id": tab["id"] ?? .null, "url": .string(url),
                                                           "part": .string(call.string("part") ?? "text")])
        },
        MCPToolDefinition(name: "page_screenshot", description: "A picture of the visible part of a page.", properties: ["tab": tabArgument], required: []) { call in
            let (tab, url) = try await readablePage(call, "take a picture of the page")
            let shot = try await call.browser("mcp.page.screenshot", ["id": tab["id"] ?? .null, "url": .string(url)])
            return .object(["type": .string("image"), "png": shot["png"] ?? .null])
        },
    ]

    static let organizeTools: [MCPToolDefinition] = [
        MCPToolDefinition(name: "folders_list", description: "The folders in the user's current Lima window.", properties: [:], required: []) { call in
            call.target = "folders"
            try await call.require(.organize, "see your tab folders")
            return try await call.browser("mcp.folders.list")
        },
        MCPToolDefinition(name: "folders_create", description: "Make a folder, optionally with tabs in it. The user can undo it.",
                          properties: ["name": string("Folder name"), "tabs": list("Tab ids to put in it")], required: ["name"]) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            call.target = "folder " + quoted(name)
            try await call.require(.organize, "make the folder \(quoted(name))")
            let result = try await call.browser("mcp.folders.create", ["name": .string(name), "ids": .array(call.strings("tabs").map(JSONValue.string))])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            else if let id = result["id"]?.stringValue { call.undo = .object(["kind": .string("folderCreate"), "id": .string(id)]) }
            return result
        },
        MCPToolDefinition(name: "folders_rename", description: "Rename a folder. The user can undo it.",
                          properties: ["folder": string("Folder id from folders_list"), "name": string("New name")], required: ["folder", "name"]) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            call.target = "folder " + quoted(name)
            try await call.require(.organize, "rename a folder to \(quoted(name))")
            let result = try await call.browser("mcp.folders.rename", ["id": .string(call.string("folder") ?? ""), "name": .string(name)])
            call.undo = .object(["kind": .string("folderRename"), "id": .string(call.string("folder") ?? ""), "name": result["from"] ?? .null, "now": .string(name)])
            return result
        },
        MCPToolDefinition(name: "cleanup_preview", description: "What Lima's Cleanup would do in the current window (duplicates, idle tabs, related tabs to group), with a key for each change. Changes nothing.",
                          properties: [:], required: []) { call in
            call.target = "Cleanup"
            try await call.require(.organize, "review Cleanup for your current window")
            return try await call.browser("mcp.cleanup.preview")
        },
        MCPToolDefinition(name: "cleanup_apply", description: "Apply Cleanup changes by key from cleanup_preview. Closing more than 5 tabs shows the user a preview first. The user can undo it.",
                          properties: ["keys": list("Change keys from cleanup_preview")], required: ["keys"]) { call in
            let keys = call.strings("keys").map(JSONValue.string)
            let plan = try await call.browser("mcp.cleanup.plan", ["keys": .array(keys)])
            let changes = plan["changes"]?.arrayValue ?? []
            guard !changes.isEmpty else { throw BridgeError(.badRequest, "Cleanup wouldn't make any of those changes now.") }
            call.target = "Cleanup, \(changes.count) change\(changes.count == 1 ? "" : "s")"
            try await call.require(.organize, "apply \(changes.count) Cleanup change\(changes.count == 1 ? "" : "s")")
            let closing = changes.filter { ["close", "archive"].contains($0["action"]?.stringValue ?? "") }
            try await call.previewIfBulk("tabs.close", limit: MCPAccess.bulkTabs,
                items: closing.map { (id: $0["key"]?.stringValue ?? "", label: $0["title"]?.stringValue ?? "") },
                question: "close these tabs with Cleanup", confirm: "Close Tabs")
            let result = try await call.browser("mcp.cleanup.apply", ["keys": .array(keys)])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            return result
        },
    ]

    static let noteTools: [MCPToolDefinition] = [
        MCPToolDefinition(name: "notes_search", description: "Search the user's notes.", properties: ["query": string("Words to find")], required: ["query"]) { call in
            call.target = "notes matching " + quoted(call.string("query") ?? "")
            let (_, visible) = try await readableNotes(call)
            let response = await call.runtime.search.search(call.string("query") ?? "", mode: .everything, limit: 30, source: "note",
                                                            notes: await call.runtime.notes.searchableIDs())
            let results = response.results.filter { $0.source == "note" && visible(String($0.key.dropFirst(5))) }
            return .array(results.map { .object(["id": .string(String($0.key.dropFirst(5))), "title": .string($0.title), "subtitle": .string($0.subtitle)]) })
        },
        MCPToolDefinition(name: "notes_list", description: "List the user's notes (id, title, excerpt, folder).", properties: [:], required: []) { call in
            call.target = "notes"
            let (folders, visible) = try await readableNotes(call)
            return .array(await call.runtime.notes.list().filter { !$0.trashed && visible($0.id) }.map { note in
                .object(["id": .string(note.id), "title": .string(note.title), "excerpt": .string(note.excerpt),
                         "folder": .string(folders[note.id] ?? "Notes"), "archived": .bool(note.archived)])
            })
        },
        MCPToolDefinition(name: "notes_folders", description: "Every note grouped by folder path (Notes, Notes/Recipes…).", properties: [:], required: []) { call in
            call.target = "note folders"
            let (_, visible) = try await readableNotes(call)
            let outline = try await call.browser("notesOutline")
            return .array((outline.arrayValue ?? []).map { folder in
                var object = folder.objectValue ?? [:]
                object["notes"] = .array((folder["notes"]?.arrayValue ?? []).filter { visible($0["id"]?.stringValue ?? "") })
                return .object(object)
            })
        },
        MCPToolDefinition(name: "notes_get", description: "A note's Markdown and details.", properties: ["id": string("Note id")], required: ["id"]) { call in
            let (note, folder) = try await requireNote(call, .notesRead, id: call.string("id") ?? "")
            return .object(["id": .string(note.id), "title": .string(note.title), "folder": .string(folder), "kind": .string(note.kind.rawValue),
                            "markdown": .string(note.markdown), "revision": .number(Double(note.revision)), "tags": .array(note.tags.map(JSONValue.string))])
        },
        MCPToolDefinition(name: "notes_related", description: "Notes related to a note: links, backlinks and suggestions.", properties: ["id": string("Note id")], required: ["id"]) { call in
            let (note, _) = try await requireNote(call, .notesRead, id: call.string("id") ?? "")
            return try await call.method("notes.related", ["id": .string(note.id)])
        },
        MCPToolDefinition(name: "notes_create", description: "Create a note, optionally in a folder path such as Recipes or Work/Clients.",
                          properties: ["title": string("Title"), "markdown": string("Markdown body"), "folder": string("Folder path inside Notes")], required: ["title"]) { call in
            let title = String((call.string("title") ?? "").prefix(200))
            let folder = call.string("folder").map { "Notes/" + insideNotes($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? "Notes"
            call.target = "note " + quoted(title)
            try await call.require(.notesWrite, scope: MCPScope.folder(folder), "add the note \(quoted(title))",
                                   detail: "In \(folder)", scopeButton: "Allow for This Folder")
            let note = try await call.runtime.notes.create(title: title, kind: .classic, markdown: call.string("markdown") ?? "")
            if folder != "Notes" { _ = try? await call.browser("notesOrganize", ["noteId": .string(note.id), "folder": .string(insideNotes(folder))]) }
            call.undo = .object(["kind": .string("noteCreate"), "id": .string(note.id), "revision": .number(Double(note.revision))])
            return .object(["id": .string(note.id), "title": .string(note.title), "folder": .string(folder)])
        },
        MCPToolDefinition(name: "notes_append", description: "Add Markdown to the end of a note. The user can undo it.",
                          properties: ["id": string("Note id"), "markdown": string("Markdown to add")], required: ["id", "markdown"]) { call in
            let addition = call.string("markdown") ?? ""
            return try await writeNote(call, id: call.string("id") ?? "", markdown: { $0.markdown.isEmpty ? addition : $0.markdown + "\n\n" + addition }, verb: "appended")
        },
        MCPToolDefinition(name: "notes_update", description: "Replace a note's whole Markdown. Read it with notes_get first and keep what you aren't changing. The user can undo it.",
                          properties: ["id": string("Note id"), "markdown": string("The note's new Markdown")], required: ["id", "markdown"]) { call in
            let markdown = call.arguments["markdown"]?.stringValue ?? ""
            return try await writeNote(call, id: call.string("id") ?? "", markdown: { _ in markdown }, verb: "updated")
        },
        MCPToolDefinition(name: "notes_organize", description: "Move a note into a folder path inside Notes (Recipes, Work/Clients), creating folders as needed. The user can undo it.",
                          properties: ["id": string("Note id"), "folder": string("Folder path")], required: ["id", "folder"]) { call in
            let folders = await noteFolders(call)
            let (note, from) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "", folders: folders)
            let to = "Notes/" + insideNotes((call.string("folder") ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            try await call.require(.notesWrite, scope: MCPScope.folder(to), "move the note \(quoted(note.title)) to \(to)",
                                   scopeButton: "Allow for This Folder")
            try await call.previewIfBulk("notes", limit: MCPAccess.bulkNotes, items: [(note.id, note.title)], question: "change several notes", confirm: "Allow Changes")
            let result = try await call.browser("notesOrganize", ["noteId": .string(note.id), "folder": .string(insideNotes(to))])
            if from != "Elsewhere" { call.undo = .object(["kind": .string("noteMove"), "id": .string(note.id), "folder": .string(insideNotes(from))]) }
            return result
        },
        MCPToolDefinition(name: "notes_archive", description: "Move a note to Notes/Archive. The user can undo it.", properties: ["id": string("Note id")], required: ["id"]) { call in
            let (note, _) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "")
            try await call.previewIfBulk("notes", limit: MCPAccess.bulkNotes, items: [(note.id, note.title)], question: "change several notes", confirm: "Allow Changes")
            let result = try await call.browser("notesArchive", ["noteId": .string(note.id)])
            call.undo = .object(["kind": .string("noteUnarchive"), "id": .string(note.id)])
            return result
        },
        MCPToolDefinition(name: "notes_unarchive", description: "Bring an archived note back to its folder.", properties: ["id": string("Note id")], required: ["id"]) { call in
            let (note, _) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "")
            let result = try await call.browser("notesUnarchive", ["noteId": .string(note.id)])
            call.undo = .object(["kind": .string("noteArchive"), "id": .string(note.id)])
            return result
        },
        MCPToolDefinition(name: "notes_link", description: "Record how two notes relate: references, relatedTopic, sameProject, derivedFrom, supersedes or contradicts.",
                          properties: ["from": string("Note id"), "to": string("Note id"),
                                       "kind": string("Relationship", ["references", "relatedTopic", "sameProject", "derivedFrom", "supersedes", "contradicts"])],
                          required: ["from", "to", "kind"]) { call in
            let folders = await noteFolders(call)
            let (from, _) = try await requireNote(call, .notesWrite, id: call.string("from") ?? "", folders: folders)
            let (to, _) = try await requireNote(call, .notesRead, id: call.string("to") ?? "", folders: folders)
            call.target = "notes " + quoted(from.title) + " and " + quoted(to.title)
            let relation = try await call.method("notes.link", ["from": .string(from.id), "to": .string(to.id), "kind": .string(call.string("kind") ?? "")])
            if let id = relation["id"]?.stringValue { call.undo = .object(["kind": .string("noteLink"), "id": .string(id)]) }
            return relation
        },
    ]

    static let placesTools: [MCPToolDefinition] = [
        MCPToolDefinition(name: "bookmarks_search", description: "Search the user's bookmarks (web addresses only).", properties: ["query": string("Words to find")], required: ["query"]) { call in
            call.target = "bookmarks matching " + quoted(call.string("query") ?? "")
            try await call.require(.bookmarks, "search your bookmarks")
            return try await call.browser("mcp.bookmarks.search", ["query": .string(call.string("query") ?? "")])
        },
        MCPToolDefinition(name: "bookmarks_add", description: "Bookmark a web address. The user can undo it.",
                          properties: ["url": string("http or https address"), "title": string("Title")], required: ["url"]) { call in
            let url = try webURL(call.string("url") ?? "")
            call.target = short(url.absoluteString)
            try await call.require(.bookmarks, "bookmark \(short(url.absoluteString))")
            let result = try await call.browser("mcp.bookmarks.add", ["url": .string(url.absoluteString), "title": .string(call.string("title") ?? "")])
            if let guid = result["guid"]?.stringValue { call.undo = .object(["kind": .string("bookmark"), "guid": .string(guid)]) }
            return result
        },
        MCPToolDefinition(name: "history_search", description: "Search pages the user visited (never private windows).", properties: ["query": string("Words to find")], required: ["query"]) { call in
            call.target = "history matching " + quoted(call.string("query") ?? "")
            try await call.require(.history, "search your history")
            return try await call.browser("mcp.history.search", ["query": .string(call.string("query") ?? "")])
        },
        MCPToolDefinition(name: "history_recently_closed", description: "Pages the user closed recently, newest first, with ids for history_reopen.", properties: [:], required: []) { call in
            call.target = "recently closed pages"
            try await call.require(.history, "see the pages you closed recently")
            let entries = try await call.runtime.store.all(BrowsingEntry.self, collection: Runtime.browsingCollection)
                .filter { $0.restoredAt == nil }.sorted { $0.at > $1.at }.prefix(50)
            return .array(entries.map { .object(["id": .string($0.id), "title": .string($0.title), "url": .string($0.url),
                                                 "closedAt": .number($0.at), "folder": $0.folder.map(JSONValue.string) ?? .null]) })
        },
        MCPToolDefinition(name: "history_reopen", description: "Reopen a recently closed page by id from history_recently_closed.", properties: ["id": string("Entry id")], required: ["id"]) { call in
            guard let entry = try await call.runtime.store.get(BrowsingEntry.self, collection: Runtime.browsingCollection, id: call.string("id") ?? "") else {
                throw BridgeError(.badRequest, "There's no recently closed page with that id.")
            }
            call.target = short(entry.url)
            try await call.require(.history, "reopen \(short(entry.url))")
            return try await call.browser("mcp.history.reopen", ["id": .string(entry.id)])
        },
        MCPToolDefinition(name: "clipboard_search", description: "Search text, links, code and colors the user copied (never images or files). Works only if they turned clipboard history on.",
                          properties: ["query": string("Words to find"), "kind": string("text, link, code or color", ["text", "link", "code", "color"])], required: []) { call in
            call.target = "clipboard history"
            try await call.require(.clipboard, "search your clipboard history")
            let entries = try await call.method("clipboard.list", ["query": .string(call.string("query") ?? ""), "kind": call.arguments["kind"] ?? .null, "limit": .number(30)])
            return .array((entries.arrayValue ?? []).filter { ["text", "link", "code", "color"].contains($0["kind"]?.stringValue ?? "") }.map { entry in
                var object = entry.objectValue ?? [:]
                object["image"] = nil
                if let text = object["text"]?.stringValue, text.count > 4000 { object["text"] = .string(String(text.prefix(4000)) + "…") }
                return .object(object)
            })
        },
    ]

    /// Light utilities from the command manifest, allowed by default.
    static let utilityTools: [MCPToolDefinition] = [
        ("calc", "lima_calc", "Calculator: arithmetic with + − × ÷ % ^ and parentheses.", ("Expression", true)),
        ("json.format", "lima_json_format", "Pretty-print JSON with sorted keys.", ("JSON", true)),
        ("uuid.generate", "lima_uuid_generate", "A random UUID.", nil),
        ("time.zones", "lima_time_zones", "The current time around the world, or in one city or zone.", ("City or zone", false)),
    ].map { (id: String, name: String, summary: String, input: (String, Bool)?) in
        MCPToolDefinition(name: name, description: summary,
                          properties: input.map { ["input": string($0.0)] } ?? [:], required: input?.1 == true ? ["input"] : []) { call in
            call.target = String((call.string("input") ?? "").prefix(80))
            try await call.require(.utilities, "use a utility")
            return try await call.runtime.capabilities.run(id, input: call.string("input") ?? "", runtime: call.runtime,
                                                          context: call.context, preauthorized: true)
        }
    }
}
