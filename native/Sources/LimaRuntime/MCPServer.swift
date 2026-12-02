import Foundation
import LimaProtocol

/// `lima-host mcp`: a stdio MCP server exposing Lima-owned resources to
/// external clients with access enabled in Settings.
///
/// Every call goes to the runtime with origin `mcp`, so mutations hit the
/// authorization policy and user grants. Tools
/// have stable names and versioned (`v1`) schemas.
public enum MCPServer {
    struct Tool: Sendable {
        var name: String
        var description: String
        var properties: [String: [String: String]]
        var required: [String]
        var structuredProperties: [String: JSONValue] = [:]
        var call: @Sendable (JSONValue?, RuntimeClient) throws -> JSONValue
    }

    /// Content tools (read/append data). Actions come from the capability
    /// manifest below, so there is no second list of Lima functions here.
    static let contentTools: [Tool] = [
        Tool(name: "lima_search", description: "Search Lima notes.",
             properties: ["query": ["type": "string"]], required: ["query"]) { args, client in
            let response = try client.call("search.query", params: .object(["query": args?["query"] ?? .string(""), "source": .string("note")]))
            let results = (response["results"]?.arrayValue ?? []).filter { $0["source"]?.stringValue == "note" }
            return .array(results)
        },
        Tool(name: "notes_list", description: "List notes (id, title, excerpt).", properties: [:], required: []) { _, client in
            try client.call("notes.list")
        },
        Tool(name: "notes_get", description: "Get a note's full content including canvas blocks.", properties: ["id": ["type": "string"]], required: ["id"]) { args, client in
            try client.call("notes.get", params: .object(["id": args?["id"] ?? .null]))
        },
        Tool(name: "notes_append", description: "Append Markdown to a note as an undoable edit. Requires notes:write.",
             properties: ["id": ["type": "string"], "markdown": ["type": "string"]], required: ["id", "markdown"]) { args, client in
            let id = args?["id"] ?? .null
            let note = try client.call("notes.get", params: .object(["id": id]))
            let existing = note["markdown"]?.stringValue ?? ""
            let addition = args?["markdown"]?.stringValue ?? ""
            let edits: JSONValue = .array([.object(["setMarkdown": .object(["_0": .string(existing.isEmpty ? addition : existing + "\n\n" + addition)])])])
            return try client.call("notes.apply", params: .object(["id": id, "edits": edits, "baseRevision": note["revision"] ?? .null, "author": .string("agent:mcp")]))
        },
        Tool(name: "notes_update", description: """
            Replace a note's whole Markdown as one undoable edit (the user can undo it in the note). Read it with notes_get first \
            and keep what you aren't changing. Supports calculator blocks and value blocks ({{name := 4}}, sliders {{n := 4 in 1..12}}, switches {{on := yes}}, choices {{size := m in s=1, m=2}}, results {{total = name * 2 as $}}). Requires notes:write.
            """,
             properties: ["id": ["type": "string"], "markdown": ["type": "string"]], required: ["id", "markdown"]) { args, client in
            let id = args?["id"] ?? .null
            let note = try client.call("notes.get", params: .object(["id": id]))
            let edits: JSONValue = .array([.object(["setMarkdown": .object(["_0": args?["markdown"] ?? .string("")])])])
            return try client.call("notes.apply", params: .object(["id": id, "edits": edits, "baseRevision": note["revision"] ?? .null, "author": .string("agent:mcp")]))
        },
        Tool(name: "clipboard_search", description: "Search the user's clipboard history (text, links, code and colors they copied; never images or files). Only works if they turned clipboard history on, and asks them first unless they granted clipboard:read.",
             properties: ["query": ["type": "string"], "kind": ["type": "string", "description": "text, link, code or color"]] as [String: [String: String]], required: []) { args, client in
            try client.call("clipboard.list", params: .object(["query": args?["query"] ?? .string(""), "kind": args?["kind"] ?? .null, "limit": .number(30)]))
        },
        Tool(name: "tabs_analyze", description: "Suggest how to tidy the user's tabs in the current browser window (duplicates, inactive tabs, related tabs for a folder, finished research, sign-in pages). Asks the user first; changes nothing.",
             properties: [:], required: []) { _, client in
            try client.call("tabs.analyze")
        },
        Tool(name: "tabs_propose_cleanup", description: "Open Lima's tab cleanup review for the user in a background tab. They see every proposed change and choose what to apply; you can't apply it yourself.",
             properties: [:], required: []) { _, client in
            try client.call("tabs.proposeCleanup")
        },
        Tool(name: "notes_find_related", description: "Notes related to a note: its [[links]], backlinks, stated relationships, and suggestions from shared links, tags and topics (found on the Mac; suggested ones are unconfirmed).",
             properties: ["id": ["type": "string"]], required: ["id"]) { args, client in
            try client.call("notes.related", params: .object(["id": args?["id"] ?? .null]))
        },
        Tool(name: "notes_link_resources", description: """
            Record how two notes relate: references, relatedTopic, sameProject, derivedFrom (from was made using to), supersedes (from replaces to) \
            or contradicts. Shown in both notes' Related section. Requires notes:write.
            """, properties: ["from": ["type": "string"], "to": ["type": "string"], "kind": ["type": "string"]], required: ["from", "to", "kind"]) { args, client in
            try client.call("notes.link", params: .object(["from": args?["from"] ?? .null, "to": args?["to"] ?? .null, "kind": args?["kind"] ?? .null]))
        },
        Tool(name: "notes_folders", description: "Every note grouped by folder path (Notes, Notes/Recipes…), including Notes/Archive.",
             properties: [:], required: []) { _, client in
            try client.call("notes.folders")
        },
        Tool(name: "notes_organize", description: """
            Move a note into a Notebook folder by path, creating folders as needed (e.g. "Recipes" or "Work/Clients"). Requires notes:write.
            """,
             properties: ["id": ["type": "string"], "folder": ["type": "string"]], required: ["id", "folder"]) { args, client in
            try client.call("notes.organize", params: .object(["id": args?["id"] ?? .null, "folder": args?["folder"] ?? .null]))
        },
        Tool(name: "notes_archive", description: "Archive a note the user no longer needs day to day: it moves to Notes/Archive and can be brought back with notes_unarchive. Requires notes:write.",
             properties: ["id": ["type": "string"]], required: ["id"]) { args, client in
            try client.call("notes.archive", params: .object(["id": args?["id"] ?? .null]))
        },
        Tool(name: "notes_unarchive", description: "Bring an archived note back to the folder it came from. Requires notes:write.",
             properties: ["id": ["type": "string"]], required: ["id"]) { args, client in
            try client.call("notes.unarchive", params: .object(["id": args?["id"] ?? .null]))
        },
    ]

    // The daemon also applies these rules to requests received directly over IPC.
    static let externalMethods: Set<String> = [
        "host.hello", "host.identify", "host.ping", "capabilities.list", "capabilities.run",
        "search.query", "notes.list", "notes.get", "notes.apply", "notes.related", "notes.link",
        "notes.folders", "notes.organize", "notes.archive", "notes.unarchive", "clipboard.list",
        "tabs.analyze", "tabs.proposeCleanup",
    ]

    static let externalCapabilities: Set<String> = [
        "note.new", "canvas.new", "calc", "json.format", "uuid.generate", "time.zones",
    ]

    /// Protocol versions this server implements, newest first. A client
    /// asking for another gets the newest (MCP lifecycle: version negotiation).
    static let protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"]

    /// One permission item, as workspace_request_permissions and scheduled
    /// tasks' preApprovals take it.
    static let permissionItems: JSONValue = .object([
                "type": .string("array"), "minItems": .number(1), "maxItems": .number(8),
                "items": .object([
                    "type": .string("object"), "required": .array([.string("id"), .string("request")]),
                    "properties": .object([
                        "id": .object(["type": .string("string"), "description": .string("Short id, e.g. push-branch")]),
                        "request": .object(["type": .string("string"), "description": .string("What you'll do, in one sentence.")]),
                        "detail": .object(["type": .string("string")]),
                        "kind": .object(["enum": .array([.string("approval"), .string("login"), .string("browser")])]),
                        "risk": .object(["enum": .array([.string("money"), .string("account"), .string("system")])]),
                        "url": .object(["type": .string("string"), "description": .string("Sign-in page, or the page a browser item starts on")]),
                        "paths": .object(["type": .string("string"), "description": .string("browser: comma-separated exact paths on that site")]),
                        "actions": .object(["type": .string("string"), "description": .string("browser: comma-separated click, type or scroll")]),
                    ]),
                ]),
             ])

    static func negotiate(_ requested: String?) -> String {
        requested.flatMap { protocolVersions.contains($0) ? $0 : nil } ?? protocolVersions[0]
    }

    /// Checks arguments against the tool's schema before anything runs: a
    /// missing required argument or a wrong type is the caller's error, not
    /// an empty success.
    static func validate(_ arguments: JSONValue?, for tool: Tool) -> String? {
        if let arguments, arguments != .null, arguments.objectValue == nil { return "arguments must be an object" }
        let values = arguments?.objectValue ?? [:]
        for name in tool.required {
            guard let value = values[name], value != .null else { return "missing required argument '\(name)'" }
            if value.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true { return "argument '\(name)' is empty" }
        }
        for (name, value) in values where value != .null {
            let expected = tool.properties[name]?["type"] ?? tool.structuredProperties[name]?["type"]?.stringValue
            switch expected {
            case "string": if value.stringValue == nil { return "argument '\(name)' must be a string" }
            case "number": if value.doubleValue?.isFinite != true { return "argument '\(name)' must be a number" }
            case "integer":
                guard let number = value.doubleValue, number.isFinite, number == number.rounded() else { return "argument '\(name)' must be a whole number" }
                if let minimum = tool.structuredProperties[name]?["minimum"]?.doubleValue, number < minimum { return "argument '\(name)' must be at least \(Int(minimum))" }
                if let maximum = tool.structuredProperties[name]?["maximum"]?.doubleValue, number > maximum { return "argument '\(name)' must be at most \(Int(maximum))" }
            case "boolean": if value.boolValue == nil { return "argument '\(name)' must be true or false" }
            default: break
            }
        }
        return nil
    }

    public static func run() -> Never {
        let session = UUID().uuidString
        let connect: @Sendable () throws -> RuntimeClient = { try RuntimeClient.connect(origin: .mcp, session: session) }
        let client: RuntimeClient
        do {
            client = try connect()
        } catch {
            FileHandle.standardError.write(Data("lima mcp: \(error)\n".utf8))
            exit(1)
        }
        let tools = contentTools + capabilityTools(client)
        // Tool calls run concurrently, each on its own runtime connection,
        // so one waiting on the user (an approval card) doesn't hold up
        // ping, other calls, or a cancellation.
        let output = NSLock()
        let inflight = Inflight()
        let calls = DispatchQueue(label: "lima.mcp.calls", attributes: .concurrent)
        @Sendable func respond(_ id: JSONValue, result: JSONValue? = nil, error: JSONValue? = nil) {
            var response: [String: JSONValue] = ["jsonrpc": .string("2.0"), "id": id]
            if let error { response["error"] = error } else { response["result"] = result ?? .object([:]) }
            guard let encoded = try? JSONEncoder().encode(JSONValue.object(response)) else { return }
            output.lock(); FileHandle.standardOutput.write(encoded + Data("\n".utf8)); output.unlock()
        }
        func failure(_ code: Int, _ message: String) -> JSONValue { .object(["code": .number(Double(code)), "message": .string(message)]) }

        while let line = readLine(strippingNewline: true) {
            guard let data = line.data(using: .utf8), let message = try? JSONDecoder().decode(JSONValue.self, from: data) else { continue }
            guard let method = message["method"]?.stringValue else { continue }
            guard let id = message["id"], id != .null else {
                // Notifications. A cancelled call stops and gets no response.
                if method == "notifications/cancelled", let target = message["params"]?["requestId"] { inflight.cancel(target) }
                continue
            }
            switch method {
            case "initialize":
                respond(id, result: .object([
                    "protocolVersion": .string(negotiate(message["params"]?["protocolVersion"]?.stringValue)),
                    "capabilities": .object(["tools": .object([:])]),
                    "serverInfo": .object(["name": .string("lima"), "version": .string(limaRuntimeVersion)])
                ]))
            case "ping":
                respond(id, result: .object([:]))
            case "tools/list":
                respond(id, result: .object(["tools": .array(tools.map { tool in
                    .object([
                        "name": .string(tool.name),
                        "description": .string(tool.description),
                        "inputSchema": .object([
                            "type": .string("object"),
                            "properties": .object(tool.properties.mapValues { JSONValue.object($0.mapValues(JSONValue.string)) }.merging(tool.structuredProperties) { _, structured in structured }),
                            "required": .array(tool.required.map(JSONValue.string))
                        ])
                    ])
                })]))
            case "tools/call":
                let name = message["params"]?["name"]?.stringValue ?? ""
                let arguments = message["params"]?["arguments"]
                guard let tool = tools.first(where: { $0.name == name }) else {
                    respond(id, error: failure(-32602, "unknown tool \(name)")); continue
                }
                if let problem = validate(arguments, for: tool) {
                    respond(id, error: failure(-32602, "invalid arguments for \(name): \(problem)")); continue
                }
                calls.async {
                    let connection: RuntimeClient
                    do { connection = try connect() } catch {
                        respond(id, result: .object(["isError": .bool(true), "content": .array([.object(["type": .string("text"), "text": .string("Lima's runtime is unavailable: \(error)")])])]))
                        return
                    }
                    inflight.start(id, connection)
                    defer { connection.disconnect() }
                    let result: JSONValue
                    do {
                        let output = try tool.call(arguments, connection)
                        let text = output.stringValue ?? String(decoding: (try? JSONEncoder().encode(output)) ?? Data(), as: UTF8.self)
                        result = .object(["content": .array([.object(["type": .string("text"), "text": .string(text)])])])
                    } catch let failure as BridgeError {
                        result = .object(["isError": .bool(true), "content": .array([.object(["type": .string("text"), "text": .string("\(failure.code.rawValue): \(failure.message)")])])])
                    } catch {
                        result = .object(["isError": .bool(true), "content": .array([.object(["type": .string("text"), "text": .string(String(describing: error))])])])
                    }
                    if inflight.finish(id) { respond(id, result: result) }
                }
            default:
                respond(id, error: failure(-32601, "method not found: \(method)"))
            }
        }
        // stdin closed: let calls in progress finish writing.
        calls.sync(flags: .barrier) {}
        exit(0)
    }

    /// Calls in progress, by JSON-RPC id, so a cancellation can stop one.
    final class Inflight: @unchecked Sendable {
        private let lock = NSLock()
        private var running: [String: RuntimeClient] = [:]
        private var cancelled: Set<String> = []
        private func key(_ id: JSONValue) -> String { String(decoding: (try? JSONEncoder().encode(id)) ?? Data(), as: UTF8.self) }
        func start(_ id: JSONValue, _ client: RuntimeClient) {
            lock.lock(); defer { lock.unlock() }
            if cancelled.contains(key(id)) { client.interrupt() } else { running[key(id)] = client }
        }
        func cancel(_ id: JSONValue) {
            lock.lock(); defer { lock.unlock() }
            cancelled.insert(key(id))
            running.removeValue(forKey: key(id))?.interrupt()
        }
        /// True if the call should be answered (it wasn't cancelled).
        func finish(_ id: JSONValue) -> Bool {
            lock.lock(); defer { lock.unlock() }
            running.removeValue(forKey: key(id))
            return cancelled.remove(key(id)) == nil
        }
    }
}

extension MCPServer {
    /// Creates tool definitions from the same capability manifest used by Lima.
    static func capabilityTools(_ client: RuntimeClient) -> [Tool] {
        guard let manifest = try? client.call("capabilities.list").decode(as: [CapabilityDefinition].self) else { return [] }
        return manifest.map { capability in
            Tool(name: "lima_" + capability.id.replacingOccurrences(of: ".", with: "_"),
                 description: "\(capability.title): \(capability.summary) (available in Lima)",
                 properties: capability.input.map { ["input": ["type": "string", "description": $0.placeholder]] } ?? [:],
                 required: capability.input?.required == true ? ["input"] : []) { args, client in
                try client.call("capabilities.run", params: .object(["id": .string(capability.id), "input": args?["input"] ?? .string("")]))
            }
        }
    }
}

enum ANSI {
    static func strip(_ text: String) -> String {
        text.replacingOccurrences(of: #"\x{1B}\[[0-9;?]*[ -/]*[@-~]|\x{1B}\][^\x{07}\x{1B}]*(\x{07}|\x{1B}\\)|\x{1B}[@-Z\\-_]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "\r", with: "")
    }
}
