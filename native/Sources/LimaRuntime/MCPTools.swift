import Foundation
import LimaNotes
import LimaProtocol

/// What a tool promises a client about its effects (MCP tool annotations).
struct MCPToolHints: Sendable, Equatable {
    var readOnly = false
    var destructive = false
    var idempotent = false
    /// Talks to the open web (opens or reads web pages), not just Lima's own data.
    var openWorld = false

    static let read = MCPToolHints(readOnly: true, idempotent: true)
    static let readWeb = MCPToolHints(readOnly: true, idempotent: true, openWorld: true)
    static let change = MCPToolHints()
    static let changeAgain = MCPToolHints(idempotent: true)
    static let remove = MCPToolHints(destructive: true, idempotent: true)
}

/// One capability in Lima's typed registry: its name, whether it reads or
/// creates (`kind`, from the grant it needs), its input and output schemas
/// and its handler. MCP lists and runs these; Lima's own windows read the
/// same list for ⌘K and live note blocks (`capabilities.typed`). Every app
/// call goes through `mcp.tool`: hard denials, grants, guards and the
/// activity log are decided here, in the runtime, never in the MCP process
/// or the browser.
struct MCPToolDefinition: Sendable {
    var name: String
    /// The one grant this tool needs. A read tool can only ever ask for read
    /// grants, and only create tools may ask for `notes.write`.
    var grant: MCPCapability
    var kind: MCPCapability.Kind { grant.kind }
    var title: String
    var description: String
    var properties: [String: JSONValue]
    var required: [String]
    var hints: MCPToolHints
    /// JSON Schema of `structuredContent`. Tools with one always return it.
    var output: JSONValue?
    var run: @Sendable (MCPCall) async throws -> MCPResult

    init(name: String, grant: MCPCapability, title: String, description: String, properties: [String: JSONValue] = [:], required: [String] = [],
         hints: MCPToolHints, output: JSONValue? = nil, run: @escaping @Sendable (MCPCall) async throws -> MCPResult) {
        self.name = name
        self.grant = grant
        self.title = title
        self.description = description
        self.properties = properties
        self.required = required
        self.hints = hints
        self.output = output
        self.run = run
    }

    var inputSchema: JSONValue {
        .object(["type": .string("object"), "properties": .object(properties),
                 "required": .array(required.map(JSONValue.string)), "additionalProperties": .bool(false)])
    }

    var schema: JSONValue {
        var tool: [String: JSONValue] = [
            "name": .string(name), "title": .string(title), "description": .string(description), "inputSchema": inputSchema,
            "annotations": .object(["title": .string(title), "readOnlyHint": .bool(hints.readOnly), "destructiveHint": .bool(hints.destructive),
                                    "idempotentHint": .bool(hints.idempotent), "openWorldHint": .bool(hints.openWorld)]),
        ]
        if let output { tool["outputSchema"] = output }
        return .object(tool)
    }

    /// This capability as the typed registry lists it to Lima's windows.
    var registryEntry: JSONValue {
        var entry: [String: JSONValue] = ["name": .string(name), "title": .string(title), "description": .string(description),
                                          "kind": .string(kind.rawValue), "grant": .string(grant.rawValue), "grantLabel": .string(grant.label),
                                          "inputSchema": inputSchema]
        if let output { entry["outputSchema"] = output }
        return .object(entry)
    }
}

/// What a tool returns: a short summary for the model, the data as
/// `structuredContent`, and optionally a plain-text body (page or note text)
/// shown instead of the JSON in the text block.
struct MCPResult: Sendable {
    var summary: String
    var structured: [String: JSONValue]?
    var body: String?
    var png: String?

    init(_ summary: String, _ structured: [String: JSONValue]? = nil, body: String? = nil, png: String? = nil) {
        self.summary = summary
        self.structured = structured
        self.body = body
        self.png = png
    }
}

/// One call from an app as it passes the gate. Tools say what they touch
/// (`target`) and how to put it back (`undo`) for the activity log.
final class MCPCall: @unchecked Sendable {
    let runtime: Runtime
    let connection: MCPAppConnection
    let context: CallContext
    let tool: String
    let arguments: [String: JSONValue]
    /// What the tool may do: a read tool can't ask for notes.write or reach
    /// anything in the browser but reads (`MCPTools.browserReads`).
    let kind: MCPCapability.Kind
    /// Lima's own window ran it (a live note block): your click is the
    /// permission, and only read tools run this way.
    let local: Bool
    var target = ""
    var undo: JSONValue?

    init(runtime: Runtime, connection: MCPAppConnection, context: CallContext, tool: String = "", arguments: [String: JSONValue],
         kind: MCPCapability.Kind = .read, local: Bool = false) {
        self.runtime = runtime
        self.connection = connection
        self.context = context
        self.tool = tool
        self.arguments = arguments
        self.kind = kind
        self.local = local
    }

    var name: String { connection.name }
    func string(_ key: String) -> String? { arguments[key]?.stringValue.flatMap { $0.isEmpty ? nil : $0 } }
    func strings(_ key: String) -> [String] { (arguments[key]?.arrayValue ?? []).compactMap(\.stringValue) }
    func int(_ key: String, _ fallback: Int) -> Int { arguments[key]?.doubleValue.map { Int($0) } ?? fallback }
    func bool(_ key: String, _ fallback: Bool) -> Bool { arguments[key]?.boolValue ?? fallback }
    /// An ISO 8601 date or date-time argument, in milliseconds.
    func time(_ key: String) -> Double? { string(key).flatMap(MCPTools.time) }

    /// Goes ahead if the app holds a grant covering `scope`. An app you
    /// haven't signed off on asks once, for everything (the sign-off); after
    /// that nothing asks. A capability you revoked later is refused quietly.
    func require(_ capability: MCPCapability, scope: String = MCPScope.all, _ question: String,
                 detail: String? = nil, scopeButton: String? = nil) async throws {
        guard capability.kind == .read || kind == .create else {
            throw BridgeError(.notAuthorized, "\(tool) only reads, so it can't \(question).")
        }
        if local { return }
        if await runtime.mcpAccess.allows(connection.id, session: context.session, capability, scope: scope) { return }
        if await runtime.mcpAccess.signedOff(connection.id, session: context.session) {
            throw BridgeError(.notAuthorized, "The user turned off “\(capability.label)” for \(name) in Lima, so you can't \(question). "
                + "Tell them what you need; they can allow it again in Lima's Settings → Integrations.")
        }
        // A sign-off lasts while the app connects as the program its
        // developer signed. One Lima can't verify (a CLI run through node,
        // another signer) is allowed for this session only.
        let trust = await runtime.mcpAccess.trust(connection.id, session: context.session)
        let summary = MCPAccess.signOffSummary
        let can = (summary["can"]?.arrayValue ?? []).compactMap(\.stringValue)
        let never = (summary["never"]?.arrayValue ?? []).compactMap(\.stringValue)
        var opening = "It will work without asking again, and every action is listed in Settings → Integrations with Undo."
        if case .unverified(let reason) = trust {
            opening = reason + ", so this lasts until it disconnects and Lima asks again next time. Until then it works without asking, "
                + "and every action is listed in Settings → Integrations with Undo."
        }
        do {
            _ = try await runtime.askMCP(MCPPrompt(kind: .signoff, connection: connection.id, client: name,
                question: "\(name) wants to use Lima",
                detail: opening + " It can never: "
                    + never.map { $0.prefix(1).lowercased() + $0.dropFirst() }.joined(separator: "; ") + ".",
                items: can, confirmButton: trust.verified ? "Allow" : "Allow This Session"), context: context)
        } catch let refused as BridgeError where refused.code == .notAuthorized || refused.code == .deadlineExceeded {
            throw MCPTools.refusal(refused, asked: "to use Lima", capability: capability)
        }
        switch trust {
        case .verified(let caller):
            await runtime.mcpAccess.signOff(connection.id, name: name, signer: caller)
        case .unverified:
            if let session = context.session { await runtime.mcpAccess.signOffSession(connection.id, session: session) }
        }
        runtime.broadcast("mcp.access.changed", .object(["connection": .string(connection.id)]))
    }

    /// Asks the browser to do something in a regular (never private) window.
    func browser(_ kind: String, _ payload: [String: JSONValue] = [:]) async throws -> JSONValue {
        // Apps never control the browser: tools reach only what reads, and
        // create tools also the Notebook's own note moves.
        guard MCPTools.browserReads.contains(kind) || (self.kind == .create && MCPTools.browserNoteEdits.contains(kind)) else {
            throw BridgeError(.notAuthorized, "Apps connected to Lima can't change your browser.")
        }
        guard runtime.hasBrowserClients || runtime.browserCalls.responder != nil else {
            throw BridgeError(.badRequest, "Lima has no window open. Ask the user to open a Lima window, then try again.")
        }
        return try await runtime.browserCalls.call(runtime, kind: kind, payload: payload)
    }

    /// Runs a runtime method once the gate has allowed the call. Methods
    /// can't be reached by apps any other way.
    func method(_ method: String, _ params: [String: JSONValue]) async throws -> JSONValue {
        guard MCPTools.methodReads.contains(method) || (kind == .create && MCPTools.methodNoteEdits.contains(method)) else {
            throw BridgeError(.notAuthorized, "Apps connected to Lima can't use \(method).")
        }
        guard let handler = runtime.handler(method) else { throw BridgeError(.unknownMethod, method) }
        return try await handler(.object(params), CallContext(client: nil, origin: .browser))
    }
}

extension Runtime {
    /// Shows one permission sheet in Lima and waits for the answer.
    func askMCP(_ prompt: MCPPrompt, context: CallContext) async throws -> MCPGrant.Duration {
        if context.client != nil {
            try await requireExternalMCP()
            guard hasBrowserClients else { throw BridgeError(.notAuthorized, "Lima needs a window open to ask the user. Ask them to open Lima, then try again.") }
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
        // The typed capability registry, for Lima's own windows: every read
        // and create capability with its kind, grant and schemas. ⌘K and
        // live note blocks read this instead of keeping their own lists.
        register("capabilities.typed") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima's own windows list capabilities.") }
            return .array(MCPTools.catalog.map(\.registryEntry))
        }
        // Runs one read capability for you (a live note block's Refresh):
        // your click is the permission. Create capabilities never run here.
        register("capabilities.read") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you refresh Lima data in a note.") }
            let name = try params.string("name")
            guard let tool = MCPTools.tool(name), tool.kind == .read else {
                throw BridgeError(.badRequest, "\(name.prefix(80)) isn't something Lima can show in a note.")
            }
            let arguments = params?["arguments"] ?? .object([:])
            if let problem = MCPTools.validate(arguments, properties: tool.properties, required: tool.required) {
                throw BridgeError(.badRequest, problem)
            }
            let lima = MCPAppConnection(id: "lima", name: "Lima", enabled: true, firstSeen: 0, lastSeen: 0)
            let call = MCPCall(runtime: self, connection: lima, context: context, tool: name, arguments: arguments.objectValue ?? [:],
                               kind: .read, local: true)
            let output = try await tool.run(call)
            return .object(["summary": .string(output.summary), "data": output.structured.map(JSONValue.object) ?? .null,
                            "text": output.body.map(JSONValue.string) ?? .null])
        }
        register("mcp.tool") { [unowned self] params, context in
            guard context.origin == .mcp else { throw BridgeError(.badRequest, "for apps connected to Lima") }
            guard let connection = await self.mcpAccess.connection(session: context.session) else {
                throw BridgeError(.notAuthorized, "This app's access to Lima is turned off.")
            }
            let name = try params.string("name")
            // A client that keeps misbehaving (tools that don't exist, bad
            // arguments, too many calls) is paused for a while (its circuit
            // opens), then gets one call to show it's working again.
            try await self.mcpGuards.check(connection.id, name: connection.name)
            let misbehaved: (BridgeError) async -> BridgeError = { error in
                await self.mcpGuards.record(connection.id, ok: false)
                return error
            }
            if let removed = MCPTools.removedMessage(name) {
                await self.mcpAccess.log(MCPActivityEntry(id: UUID().uuidString, connection: connection.id, at: MCPAccess.now(), tool: String(name.prefix(80)),
                                                          target: "", result: "denied", detail: "Lima doesn't let apps control the browser."))
                self.broadcast("mcp.activity", .object(["connection": .string(connection.id)]))
                throw await misbehaved(BridgeError(.badRequest, removed))
            }
            guard let tool = MCPTools.tool(name) else {
                throw await misbehaved(BridgeError(.badRequest, "unknown tool \(name). Call tools/list for the tools Lima offers."))
            }
            let arguments = params?["arguments"]
            if let problem = MCPTools.validate(arguments, properties: tool.properties, required: tool.required) {
                throw await misbehaved(BridgeError(.badRequest, "invalid arguments for \(name): \(problem). See the tool's inputSchema."))
            }
            // A retried call with the same idempotency key gets its first
            // answer; otherwise the app's rate limit applies.
            let key = params.optionalString("idempotencyKey")
            let fingerprint = MCPGuards.fingerprint(name, arguments)
            if let key, let earlier = try await self.mcpGuards.replay(connection.id, key: key, fingerprint: fingerprint) { return earlier }
            do { try await self.mcpGuards.admit(connection.id, changes: tool.kind == .create) }
            catch let refused as BridgeError { throw await misbehaved(refused) }
            let call = MCPCall(runtime: self, connection: connection, context: context, tool: name, arguments: arguments?.objectValue ?? [:],
                               kind: tool.kind)
            var entry = MCPActivityEntry(id: UUID().uuidString, connection: connection.id, at: MCPAccess.now(), tool: name,
                                         target: "", result: "done")
            do {
                let output = try await tool.run(call)
                entry.target = call.target
                entry.undo = call.undo
                await self.mcpAccess.log(entry)
                self.broadcast("mcp.activity", .object(["connection": .string(connection.id)]))
                await self.mcpGuards.record(connection.id, ok: true)
                let content = MCPTools.content(output)
                if let key { await self.mcpGuards.remember(connection.id, key: key, fingerprint: fingerprint, result: content) }
                return content
            } catch {
                let failure = (error as? BridgeError) ?? BridgeError(.internalError, String(describing: error))
                entry.target = call.target
                entry.result = failure.code == .notAuthorized || failure.code == .deadlineExceeded ? "denied" : "failed"
                entry.detail = String(failure.message.prefix(300))
                // Refusals are the user's choice and a closed window isn't the
                // client's fault; a wrong id or argument again and again is.
                if failure.code == .badRequest, !failure.message.contains("no window open") { await self.mcpGuards.record(connection.id, ok: false) }
                await self.mcpAccess.log(entry)
                self.broadcast("mcp.activity", .object(["connection": .string(connection.id)]))
                throw failure
            }
        }
    }
}

enum MCPTools {
    static func tool(_ name: String) -> MCPToolDefinition? { catalog.first { $0.name == name } }

    /// Tools Lima 6.0 (and Lima 5) offered that controlled the browser or
    /// the Mac. Since 6.1 apps only read and create, so these are refused
    /// with a message that says why and what to do instead.
    static let removed: Set<String> = [
        "tabs_open", "tabs_close", "tabs_switch", "tabs_move", "tabs_navigate", "folders_create", "folders_rename",
        "cleanup_apply", "bookmarks_add", "timeline_reopen",
        // Lima 5
        "automation_run", "automation_list", "lima_media_playpause", "lima_media_next", "lima_media_previous", "lima_audio_output",
        "lima_audio_volume", "lima_screenshot_display", "lima_screenshot_region", "lima_screenshot_window", "lima_workspace_new",
        "tabs_propose_cleanup", "history_propose_restore", "tabs_analyze",
    ]

    static let readOnlyPromise = "Apps connected to Lima can read your tabs, pages, notes, bookmarks, history and Browsing Rewind, "
        + "and create or edit notes, canvases and research boards. They can't control the browser or your Mac."

    static func removedMessage(_ name: String) -> String? {
        guard removed.contains(name) else { return nil }
        return "removed tool \(name.prefix(80)): \(readOnlyPromise) Tell the user what to do in Lima instead. Call tools/list for the tools Lima offers."
    }

    /// Everything a tool can ask the browser for: reads only.
    static let browserReads: Set<String> = [
        "mcp.context", "mcp.tabs.list", "mcp.tabs.describe", "mcp.page.read", "mcp.page.screenshot", "mcp.folders.list",
        "mcp.cleanup.preview", "mcp.bookmarks.search", "mcp.history.search", "notesOutline", "utils.transform",
    ]
    /// The Notebook's own note moves, for create tools (each one undoable).
    static let browserNoteEdits: Set<String> = ["notesOrganize", "notesArchive", "notesUnarchive"]
    /// Runtime methods tools run once the gate allowed them.
    static let methodReads: Set<String> = ["notes.related", "clipboard.list"]
    static let methodNoteEdits: Set<String> = ["notes.link"]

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
            guard let schema = properties[name] else {
                return "unknown argument '\(name)' (expected \(properties.keys.sorted().joined(separator: ", ")))"
            }
            switch schema["type"]?.stringValue {
            case "string":
                guard let text = value.stringValue else { return "argument '\(name)' must be a string" }
                if let choices = schema["enum"]?.arrayValue?.compactMap(\.stringValue), !choices.contains(text) {
                    return "argument '\(name)' must be one of \(choices.joined(separator: ", "))"
                }
                if let maximum = schema["maxLength"]?.doubleValue, text.count > Int(maximum) { return "argument '\(name)' is longer than \(Int(maximum)) characters" }
                if schema["format"]?.stringValue == "date-time", time(text) == nil {
                    return "argument '\(name)' must be an ISO 8601 date or date-time, such as 2026-12-01 or 2026-12-01T09:00:00Z"
                }
            case "integer":
                guard let number = value.doubleValue, number.isFinite, number == number.rounded() else { return "argument '\(name)' must be a whole number" }
                if let minimum = schema["minimum"]?.doubleValue, number < minimum { return "argument '\(name)' must be at least \(Int(minimum))" }
                if let maximum = schema["maximum"]?.doubleValue, number > maximum { return "argument '\(name)' must be at most \(Int(maximum))" }
            case "boolean": if value.boolValue == nil { return "argument '\(name)' must be true or false" }
            case "number":
                guard let number = value.doubleValue, number.isFinite else { return "argument '\(name)' must be a number" }
                if let minimum = schema["minimum"]?.doubleValue, number < minimum { return "argument '\(name)' must be at least \(minimum)" }
                if let maximum = schema["maximum"]?.doubleValue, number > maximum { return "argument '\(name)' must be at most \(maximum)" }
            case "array":
                let objects = schema["items"]?["type"]?.stringValue == "object"
                guard let items = value.arrayValue else { return "argument '\(name)' must be a list" }
                let maximum = schema["maxItems"]?.doubleValue.map { Int($0) } ?? 200
                if items.count > maximum { return "argument '\(name)' has more than \(maximum) items" }
                if !objects {
                    guard items.allSatisfy({ $0.stringValue != nil }) else { return "argument '\(name)' must be a list of strings" }
                } else if let itemSchema = schema["items"] {
                    // Each item is checked like a tool's arguments, one level down.
                    let fields = itemSchema["properties"]?.objectValue ?? [:]
                    let needed = (itemSchema["required"]?.arrayValue ?? []).compactMap(\.stringValue)
                    for (index, item) in items.enumerated() {
                        guard item.objectValue != nil else { return "\(name)[\(index)] must be an object" }
                        if let problem = validate(item, properties: fields, required: needed) {
                            return "\(name)[\(index)]: " + problem.replacingOccurrences(of: "argument '", with: "'")
                        }
                    }
                }
            case "object":
                if value.objectValue == nil { return "argument '\(name)' must be an object" }
            default: break
            }
        }
        return nil
    }

    /// MCP tool result: a text block (summary, then the body or the data as
    /// JSON for clients that don't read `structuredContent`), or an image.
    static func content(_ result: MCPResult) -> JSONValue {
        var blocks: [JSONValue] = []
        if let png = result.png {
            blocks.append(.object(["type": .string("image"), "data": .string(png), "mimeType": .string("image/png")]))
            if !result.summary.isEmpty { blocks.append(.object(["type": .string("text"), "text": .string(result.summary)])) }
        } else {
            var text = result.summary
            if let body = result.body {
                if !body.isEmpty { text += text.isEmpty ? body : "\n\n" + body }
            } else if let structured = result.structured {
                text += "\n\n" + json(.object(structured))
            }
            blocks.append(.object(["type": .string("text"), "text": .string(text)]))
        }
        var output: [String: JSONValue] = ["content": .array(blocks)]
        if let structured = result.structured { output["structuredContent"] = .object(structured) }
        return .object(output)
    }

    static func json(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return String(decoding: (try? encoder.encode(value)) ?? Data(), as: UTF8.self)
    }

    /// What an app is told when the user said no (or didn't answer): what
    /// was refused, and that the user can still allow it.
    static func refusal(_ error: BridgeError, asked: String, capability: MCPCapability?) -> BridgeError {
        guard !error.message.contains("turned off"), !error.message.contains("open Lima") else { return error }
        let what = (" " + asked + " ").replacingOccurrences(of: " your ", with: " their ").trimmingCharacters(in: .whitespaces)
        let reason = error.code == .deadlineExceeded ? "Nobody answered in Lima in time, so you weren't allowed" : "The user didn't allow you"
        return BridgeError(error.code, "\(reason) \(what). If they want you to, they can connect you in Lima's Settings → Integrations, or allow it when Lima asks again: tell them what you need and try again.")
    }

    // MARK: Schema builders

    static func string(_ description: String, _ choices: [String]? = nil, default fallback: String? = nil,
                       examples: [String] = [], format: String? = nil, maxLength: Int? = nil) -> JSONValue {
        var schema: [String: JSONValue] = ["type": .string("string"), "description": .string(description)]
        if let choices { schema["enum"] = .array(choices.map(JSONValue.string)) }
        if let fallback { schema["default"] = .string(fallback) }
        if !examples.isEmpty { schema["examples"] = .array(examples.map(JSONValue.string)) }
        if let format { schema["format"] = .string(format) }
        if let maxLength { schema["maxLength"] = .number(Double(maxLength)) }
        return .object(schema)
    }
    static func integer(_ description: String, minimum: Int, maximum: Int, default fallback: Int) -> JSONValue {
        .object(["type": .string("integer"), "description": .string(description), "minimum": .number(Double(minimum)),
                 "maximum": .number(Double(maximum)), "default": .number(Double(fallback))])
    }
    static func boolean(_ description: String, default fallback: Bool) -> JSONValue {
        .object(["type": .string("boolean"), "description": .string(description), "default": .bool(fallback)])
    }
    static func list(_ description: String, maxItems: Int = 200, examples: [[String]] = []) -> JSONValue {
        var schema: [String: JSONValue] = ["type": .string("array"), "items": .object(["type": .string("string")]), "description": .string(description),
                                           "minItems": .number(1), "maxItems": .number(Double(maxItems))]
        if !examples.isEmpty { schema["examples"] = .array(examples.map { .array($0.map(JSONValue.string)) }) }
        return .object(schema)
    }
    static let tabArgument = string("A tab id from tabs_list, tabs_search or browser_context. Leave it out for the tab the user is looking at.")
    static func since(_ what: String) -> JSONValue {
        string("Only \(what) at or after this time: an ISO 8601 date or date-time.", examples: ["2026-12-01", "2026-12-01T09:00:00Z"], format: "date-time")
    }
    static func until(_ what: String) -> JSONValue {
        string("Only \(what) before this time: an ISO 8601 date or date-time.", examples: ["2026-12-02T17:00:00-05:00"], format: "date-time")
    }

    // Output schemas
    static func out(_ properties: [String: JSONValue], required: [String]) -> JSONValue {
        .object(["type": .string("object"), "properties": .object(properties), "required": .array(required.map(JSONValue.string))])
    }
    static func array(_ items: JSONValue) -> JSONValue { .object(["type": .string("array"), "items": items]) }
    static func type(_ name: String, nullable: Bool = false) -> JSONValue {
        .object(["type": nullable ? .array([.string(name), .string("null")]) : .string(name)])
    }

    // MARK: Pagination

    static func paging(limit fallback: Int = 50, maximum: Int = 200) -> [String: JSONValue] {
        ["cursor": string("nextCursor from the previous call, to get the next page. Leave it out for the first page."),
         "limit": integer("How many to return at most.", minimum: 1, maximum: maximum, default: fallback)]
    }
    static let pageOutput: [String: JSONValue] = [
        "total": type("integer"), "nextCursor": .object(["type": .array([.string("string"), .string("null")]),
                                                         "description": .string("Pass as cursor for the next page; null on the last page.")]),
    ]

    /// One page of `items`, by the call's cursor and limit.
    static func page(_ items: [JSONValue], _ call: MCPCall, limit fallback: Int = 50) throws -> (items: [JSONValue], fields: [String: JSONValue], range: String) {
        var start = 0
        if let cursor = call.string("cursor") {
            guard let offset = Int(cursor), offset >= 0, offset <= items.count else {
                throw BridgeError(.badRequest, "The cursor “\(cursor.prefix(40))” isn't valid any more. Call \(call.tool) again without a cursor.")
            }
            start = offset
        }
        let end = min(items.count, start + max(1, call.int("limit", fallback)))
        let next: JSONValue = end < items.count ? .string(String(end)) : .null
        let range = items.isEmpty ? "" : end - start == items.count ? "" : " (showing \(start + 1)–\(end))"
        return (Array(items[start..<end]), ["total": .number(Double(items.count)), "nextCursor": next], range)
    }

    static func plural(_ count: Int, _ word: String, _ words: String? = nil) -> String {
        "\(count) \(count == 1 ? word : words ?? word + "s")"
    }

    // MARK: Text

    /// A slice of long text by character offset, so a client can read a
    /// page or note in chunks.
    static func chunk(_ text: String, _ call: MCPCall, size fallback: Int) -> (text: String, fields: [String: JSONValue]) {
        let total = text.count
        let offset = min(max(0, call.int("offset", 0)), total)
        let size = max(1, call.int("max_chars", fallback))
        let start = text.index(text.startIndex, offsetBy: offset)
        let end = text.index(start, offsetBy: min(size, total - offset))
        let next: JSONValue = text.distance(from: text.startIndex, to: end) < total ? .number(Double(offset + text.distance(from: start, to: end))) : .null
        return (String(text[start..<end]), ["offset": .number(Double(offset)), "length": .number(Double(total)), "nextOffset": next])
    }
    static let chunkOutput: [String: JSONValue] = [
        "offset": type("integer"), "length": .object(["type": .string("integer"), "description": .string("Total length of the text in characters.")]),
        "nextOffset": .object(["type": .array([.string("integer"), .string("null")]), "description": .string("Pass as offset to read on; null at the end.")]),
    ]

    /// Up to `limit` places where `query` appears (case-insensitive), each
    /// with its character offset and the words around it.
    static func find(_ query: String, in text: String, limit: Int, context: Int = 80) -> (total: Int, matches: [JSONValue]) {
        var total = 0
        var matches: [JSONValue] = []
        var searchStart = text.startIndex
        while let range = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive], range: searchStart..<text.endIndex) {
            total += 1
            if matches.count < limit {
                let before = text.index(range.lowerBound, offsetBy: -context, limitedBy: text.startIndex) ?? text.startIndex
                let after = text.index(range.upperBound, offsetBy: context, limitedBy: text.endIndex) ?? text.endIndex
                let snippet = (before > text.startIndex ? "…" : "") + text[before..<after].replacingOccurrences(of: "\n", with: " ") + (after < text.endIndex ? "…" : "")
                matches.append(.object(["offset": .number(Double(text.distance(from: text.startIndex, to: range.lowerBound))), "snippet": .string(snippet)]))
            }
            searchStart = range.upperBound
            if total >= 10_000 { break }
        }
        return (total, matches)
    }

    /// The words around the first query word found in `text`, or its start.
    static func snippet(_ text: String, query: String, length: Int = 200) -> String {
        let words = query.split(whereSeparator: \.isWhitespace).map(String.init).filter { $0.count > 1 }
        let flat = text.replacingOccurrences(of: "\n", with: " ")
        for word in words {
            if let found = find(word, in: flat, limit: 1, context: length / 2).matches.first?["snippet"]?.stringValue { return found }
        }
        return flat.count > length ? String(flat.prefix(length)) + "…" : flat
    }

    // MARK: Time

    static func time(_ text: String) -> Double? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        for options: ISO8601DateFormatter.Options in [[.withInternetDateTime, .withFractionalSeconds], [.withInternetDateTime], [.withFullDate]] {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = options
            if options == [.withFullDate] { formatter.timeZone = .current }
            if let date = formatter.date(from: trimmed) { return date.timeIntervalSince1970 * 1000 }
        }
        return nil
    }
    static func iso(_ milliseconds: Double) -> JSONValue {
        let formatter = ISO8601DateFormatter()
        return .string(formatter.string(from: Date(timeIntervalSince1970: milliseconds / 1000)))
    }

    // MARK: Addresses

    /// A web address an app may open: http or https, never Lima's own
    /// pages, browser internals or the password manager.
    static func webURL(_ text: String) throws -> URL {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate = trimmed.contains("://") || trimmed.contains(":") && !trimmed.contains(".") ? trimmed : "https://" + trimmed
        guard let url = URL(string: candidate) else { throw BridgeError(.badRequest, "“\(trimmed.prefix(80))” isn't a web address. Use an http or https address.") }
        if let denial = MCPHardDenial.forURL(url) { throw denial.error }
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host?.isEmpty == false, url.user == nil, url.password == nil else {
            throw BridgeError(.notAuthorized, "Apps can open only http and https web addresses.")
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

    // MARK: Tabs

    /// Tabs the browser describes, never one in a private window.
    static func tabs(_ value: JSONValue) -> [JSONValue] {
        (value["tabs"]?.arrayValue ?? []).filter { $0["private"]?.boolValue != true }.map { tab in
            .object(tab.objectValue?.filter { $0.key != "private" } ?? [:])
        }
    }

    static func describeTab(_ call: MCPCall, _ id: String?) async throws -> JSONValue {
        let found = tabs(try await call.browser("mcp.tabs.describe", id.map { ["ids": .array([.string($0)])] } ?? [:]))
        guard let tab = found.first else {
            throw BridgeError(.badRequest, id.map { "No tab with id \($0) in the user's regular Lima windows. Call tabs_list to get current ids." }
                              ?? "The user isn't looking at a tab. Call tabs_list and pass a tab id.")
        }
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
        guard let note = try? await call.runtime.notes.get(id), note.trashedAt == nil else {
            throw BridgeError(.badRequest, "No note with id \(id.prefix(80)). Call notes_search or notes_list to get note ids.")
        }
        var known = folders
        if known == nil { known = await noteFolders(call) }
        let folder = known?[id] ?? "Notes"
        call.target = "note " + quoted(note.title)
        let verb = capability == .notesRead ? "read the note" : "change the note"
        try await call.require(capability, scope: MCPScope.folder(folder), "\(verb) \(quoted(note.title))",
                               detail: "In \(folder)", scopeButton: "Allow for This Folder")
        return (note, folder)
    }

    /// The note folders the app may already read, without asking: nil
    /// means every folder.
    static func grantedNoteFolders(_ call: MCPCall, folders: [String: String]) async -> Set<String>? {
        let access = call.runtime.mcpAccess, id = call.connection.id, session = call.context.session
        if await access.allows(id, session: session, .notesRead, scope: MCPScope.all) { return nil }
        var allowed: Set<String> = []
        for path in Set(folders.values).union(["Notes"]) where await access.allows(id, session: session, .notesRead, scope: MCPScope.folder(path)) {
            allowed.insert(path)
        }
        return allowed
    }

    /// Notes the app may see in lists and search. With nothing granted it
    /// asks once to see them all.
    static func readableNotes(_ call: MCPCall) async throws -> (folders: [String: String], visible: @Sendable (String) -> Bool) {
        let folders = await noteFolders(call)
        guard let allowed = await grantedNoteFolders(call, folders: folders) else { return (folders, { _ in true }) }
        if allowed.isEmpty {
            try await call.require(.notesRead, "see the list of your notes", scopeButton: "Allow for All Notes")
            return (folders, { _ in true })
        }
        return (folders, { allowed.contains(folders[$0] ?? "Notes") })
    }

    static func writeNote(_ call: MCPCall, id: String, revision: Int? = nil, markdown: (Note) -> String, verb: String) async throws -> MCPResult {
        let (note, folder) = try await requireNote(call, .notesWrite, id: id)
        if let revision, revision != note.revision {
            throw BridgeError(.badRequest, "The note \(quoted(note.title)) changed since revision \(revision) (it's at \(note.revision) now). Call notes_get to read it again.")
        }
        let changed = try await call.runtime.notes.apply([.setMarkdown(markdown(note))], to: id, author: .agent("mcp:\(call.connection.id)"),
                                                          baseRevision: note.revision)
        call.undo = .object(["kind": .string("note"), "id": .string(id), "revision": .number(Double(changed.revision)),
                             "markdown": .string(note.markdown)])
        return MCPResult("\(verb.capitalized) the note \(quoted(changed.title)). The user can undo it in Settings → Integrations.",
                         ["id": .string(id), "title": .string(changed.title), "folder": .string(folder), "revision": .number(Double(changed.revision))])
    }

    /// "Recipes" for "Notes/Recipes"; organize takes paths inside Notes.
    static func insideNotes(_ path: String) -> String {
        path == "Notes" ? "" : path.hasPrefix("Notes/") ? String(path.dropFirst(6)) : path
    }
}
