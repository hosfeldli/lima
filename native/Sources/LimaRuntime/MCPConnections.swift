import Foundation
import LimaProtocol
import LimaStorage
import Security

struct MCPConnection: Sendable, Codable {
    let id: String
    let name: String
    let endpoint: URL?
    let executable: URL?
    let arguments: [String]?
    let authenticated: Bool
    var pinned: [String]? = nil
    /// Signed in with OAuth (MCPOAuth): its tokens are in the Keychain.
    var oauth: Bool? = nil

    static func endpoint(_ text: String) throws -> URL {
        guard let parts = URLComponents(string: text), let url = parts.url,
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              parts.scheme == "https" || (parts.scheme == "http" && ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host))
        else { throw BridgeError(.badRequest, "Use an HTTPS MCP endpoint or a local loopback address.") }
        return url
    }
}

private enum MCPCredential {
    private static let service = "dev.lima.browser.mcp.connection"

    private static func query(_ id: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: id,
        ]
    }

    static func read(_ id: String) throws -> String {
        var options = query(id)
        options[kSecReturnData as String] = true
        options[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(options as CFDictionary, &value) == errSecSuccess,
              let data = value as? Data, let token = String(data: data, encoding: .utf8)
        else { throw BridgeError(.notAuthorized, "Lima could not read this connection’s credential from Keychain.") }
        return token
    }

    static func write(_ token: String, id: String) throws {
        var entry = query(id)
        let update = [kSecValueData as String: Data(token.utf8)]
        let status = SecItemUpdate(entry as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return }
        if status == errSecItemNotFound {
            entry.merge(update) { _, data in data }
            entry[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            if SecItemAdd(entry as CFDictionary, nil) == errSecSuccess { return }
        }
        throw BridgeError(.notAuthorized, "Lima could not save the credential to Keychain.")
    }

    static func remove(_ id: String) throws {
        let status = SecItemDelete(query(id) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw BridgeError(.notAuthorized, "Lima could not remove the credential from Keychain.")
        }
    }
}

private final class MCPNoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

actor MCPClient {
    /// 2026-07-28 is stateless: no handshake or session, and every request
    /// carries the version in `_meta`. Older servers start with `initialize`.
    static let modernVersion = "2026-07-28"
    static let versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
    private static let maximumResponseBytes = 1_000_000
    private let endpoint: URL?
    private let token: String?
    private let transport: URLSession?
    private let stdio: MCPStdio?
    private(set) var protocolVersion: String?
    private var sessionID: String?
    private var modern: Bool { protocolVersion == Self.modernVersion }

    init(endpoint: URL, token: String? = nil, timeout: TimeInterval = 60) {
        self.endpoint = endpoint
        self.token = token
        self.stdio = nil
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = min(25, timeout)
        config.timeoutIntervalForResource = timeout
        transport = URLSession(configuration: config, delegate: MCPNoRedirects(), delegateQueue: nil)
    }

    static var clientInfo: JSONValue { .object(["name": .string("Lima"), "version": .string(limaRuntimeVersion)]) }

    /// A modern request's `_meta`: version, identity and capabilities.
    static func modernMeta() -> [String: JSONValue] {
        ["io.modelcontextprotocol/protocolVersion": .string(modernVersion),
         "io.modelcontextprotocol/clientInfo": clientInfo,
         "io.modelcontextprotocol/clientCapabilities": .object([:])]
    }

    /// Starts talking to the server. Over HTTP Lima first asks
    /// `server/discover`; a server that answers with 2026-07-28 is used
    /// statelessly, anything else (an error, no answer) gets the handshake.
    func connect() async throws -> JSONValue {
        if stdio == nil, let discovered = try? await discover() { return discovered }
        return try await initialize()
    }

    private func discover() async throws -> JSONValue {
        let reply = try await exchange(method: "server/discover", params: ["_meta": .object(Self.modernMeta())], id: UUID().uuidString, probe: true)
        guard let result = reply["result"], reply["error"] == nil,
              result["supportedVersions"]?.arrayValue?.contains(.string(Self.modernVersion)) == true else {
            throw BridgeError(.badRequest, "The server doesn't speak MCP \(Self.modernVersion).")
        }
        protocolVersion = Self.modernVersion
        var info = result.objectValue ?? [:]
        info["protocolVersion"] = .string(Self.modernVersion)
        info["serverInfo"] = result["_meta"]?["io.modelcontextprotocol/serverInfo"] ?? info["serverInfo"] ?? .null
        return .object(info)
    }

    init(stdio: MCPStdio) {
        self.stdio = stdio
        endpoint = nil
        token = nil
        transport = nil
    }

    func initialize() async throws -> JSONValue {
        let info = try await call("initialize", [
            "protocolVersion": .string(Self.versions[0]),
            "capabilities": .object([:]),
            "clientInfo": Self.clientInfo,
        ])
        guard let version = info["protocolVersion"]?.stringValue, Self.versions.contains(version) else {
            throw BridgeError(.badRequest, "The server chose an MCP protocol version Lima does not support.")
        }
        protocolVersion = version
        _ = try await exchange(method: "notifications/initialized", params: [:], id: nil)
        return info
    }

    func call(_ method: String, _ params: [String: JSONValue] = [:], id: String = UUID().uuidString) async throws -> JSONValue {
        do {
            var params = params
            if modern {
                var meta = params["_meta"]?.objectValue ?? [:]
                meta.merge(Self.modernMeta()) { _, lima in lima }
                params["_meta"] = .object(meta)
            }
            let reply = try await exchange(method: method, params: params, id: id)
            if let error = reply["error"] {
                let code = error["code"]?.intValue
                let message = error["message"]?.stringValue.map { ": " + String($0.prefix(200)) } ?? ""
                throw BridgeError(.badRequest, "The MCP server rejected " + method + (code.map { " (\($0))" } ?? "") + message)
            }
            guard let result = reply["result"] else { throw BridgeError(.badRequest, "The MCP response has no result.") }
            // A 2026-07-28 server can pause a call to ask its client for
            // more input. Lima can't answer those yet.
            if result["resultType"]?.stringValue == "input_required" {
                throw BridgeError(.badRequest, "The MCP server asked for more input, which Lima can't give yet.")
            }
            return result
        } catch where Task.isCancelled {
            // Modern HTTP servers take a closed stream as the cancellation.
            if method != "initialize", stdio == nil, !modern {
                let cancellation = Task {
                    try? await self.exchange(method: "notifications/cancelled", params: ["requestId": .string(id)], id: nil)
                }
                _ = await cancellation.value
            }
            throw CancellationError()
        }
    }

    func list(_ method: String, key: String) async throws -> [JSONValue] {
        var items: [JSONValue] = []
        var seen = Set<String>()
        var cursor: String?
        repeat {
            let reply = try await call(method, cursor.map { ["cursor": .string($0)] } ?? [:])
            guard let page = reply[key]?.arrayValue else { throw BridgeError(.badRequest, "The MCP server did not return its \(key) list.") }
            items.append(contentsOf: page)
            guard items.count <= 500, seen.count < 20 else { throw BridgeError(.badRequest, "The MCP catalog is too large to display.") }
            cursor = reply["nextCursor"]?.stringValue
            if let cursor, !seen.insert(cursor).inserted { throw BridgeError(.badRequest, "The MCP server repeated a catalog page.") }
        } while cursor != nil
        return items
    }

    func close() async {
        if let stdio { await stdio.close(); return }
        guard let transport, let endpoint else { return }
        defer { transport.invalidateAndCancel() }
        if sessionID != nil {
            // A local timeout still ends the connection if the server does not accept DELETE.
            var request = requestFor("DELETE", to: endpoint)
            request.timeoutInterval = 3
            _ = try? await transport.bytes(for: request)
        }
    }

    private func requestFor(_ method: String, to endpoint: URL) -> URLRequest {
        var request = URLRequest(url: endpoint)
        request.httpMethod = method
        request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let protocolVersion { request.setValue(protocolVersion, forHTTPHeaderField: "MCP-Protocol-Version") }
        if let sessionID { request.setValue(sessionID, forHTTPHeaderField: "MCP-Session-Id") }
        return request
    }

    /// The headers a 2026-07-28 server routes by: the method, and for a
    /// call or read, what it names.
    static func routingHeaders(method: String, params: [String: JSONValue]) -> [String: String] {
        var headers = ["Mcp-Method": method]
        let name = method == "resources/read" ? params["uri"]?.stringValue : ["tools/call", "prompts/get"].contains(method) ? params["name"]?.stringValue : nil
        if let name, name.utf8.allSatisfy({ (0x20...0x7e).contains($0) }) { headers["Mcp-Name"] = name }
        return headers
    }

    private func exchange(method: String, params: [String: JSONValue], id: String?, probe: Bool = false) async throws -> JSONValue {
        var payload: [String: JSONValue] = ["jsonrpc": .string("2.0"), "method": .string(method), "params": .object(params)]
        if let id { payload["id"] = .string(id) }
        if let stdio { return try await stdio.exchange(.object(payload), id: id) }
        guard let transport, let endpoint else { throw BridgeError(.badRequest, "There is no MCP endpoint for this connection.") }
        var request = requestFor("POST", to: endpoint)
        if probe {
            request.setValue(Self.modernVersion, forHTTPHeaderField: "MCP-Protocol-Version")
            request.timeoutInterval = 8
        }
        if modern || probe {
            for (field, value) in Self.routingHeaders(method: method, params: params) { request.setValue(value, forHTTPHeaderField: field) }
        }
        if method == "notifications/cancelled" { request.timeoutInterval = 3 }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body = try JSONEncoder().encode(JSONValue.object(payload))
        guard body.count <= Self.maximumResponseBytes else { throw BridgeError(.badRequest, "The MCP request is too large.") }
        request.httpBody = body
        let (bytes, response) = try await transport.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeError(.badRequest, "The endpoint did not return an HTTP response.") }
        guard (200...299).contains(http.statusCode) else {
            let message = http.statusCode == 401 || http.statusCode == 403 ? "Sign in to it in Settings → Integrations, or check its token." : "Check the endpoint and server diagnostics."
            throw BridgeError(.badRequest, "The MCP server returned HTTP \(http.statusCode). \(message)")
        }
        if method == "initialize", let session = http.value(forHTTPHeaderField: "MCP-Session-Id") {
            guard (1...512).contains(session.utf8.count), session.utf8.allSatisfy({ (0x21...0x7e).contains($0) }) else {
                throw BridgeError(.badRequest, "The MCP server returned an invalid session ID.")
            }
            sessionID = session
        }
        guard let id else {
            guard http.statusCode == 202 else { throw BridgeError(.badRequest, "The MCP server did not accept the notification.") }
            return .null
        }
        let type = http.mimeType?.lowercased()
        if type == "text/event-stream" { return try await receiveEvent(bytes, id: id) }
        guard type == "application/json" else { throw BridgeError(.badRequest, "The MCP endpoint returned an unsupported response type.") }
        var data = Data()
        for try await byte in bytes {
            guard data.count < Self.maximumResponseBytes else { throw BridgeError(.badRequest, "The MCP response is too large.") }
            data.append(byte)
        }
        let reply = try JSONDecoder().decode(JSONValue.self, from: data)
        guard reply["id"]?.stringValue == id, reply["jsonrpc"]?.stringValue == "2.0" else {
            throw BridgeError(.badRequest, "The MCP reply did not match this request.")
        }
        return reply
    }

    private func receiveEvent(_ bytes: URLSession.AsyncBytes, id: String) async throws -> JSONValue {
        var line = Data()
        var event: [String] = []
        var count = 0
        for try await byte in bytes {
            count += 1
            guard count <= Self.maximumResponseBytes else { throw BridgeError(.badRequest, "The MCP event stream is too large.") }
            if byte != 10 { line.append(byte); continue }
            if line.last == 13 { line.removeLast() }
            if line.isEmpty {
                let data = Data(event.joined(separator: "\n").utf8)
                event.removeAll(keepingCapacity: true)
                if let reply = try? JSONDecoder().decode(JSONValue.self, from: data), reply["id"]?.stringValue == id,
                   reply["jsonrpc"]?.stringValue == "2.0" { return reply }
            } else if let text = String(data: line, encoding: .utf8), text.hasPrefix("data:") {
                let field = text.dropFirst(5)
                event.append(String(field.first == " " ? field.dropFirst() : field))
            }
            line.removeAll(keepingCapacity: true)
        }
        throw BridgeError(.badRequest, "The MCP event stream ended before the request completed.")
    }
}

actor MCPConnections {
    let store: EncryptedStore
    static let collection = "mcp-http-connections"
    private var calls: [String: (connection: String, task: Task<JSONValue, Error>)] = [:]
    private var revoking: Set<String> = []
    private var circuits: [String: MCPCircuit] = [:]
    private let tokens: MCPTokenStore
    private let fetch: MCPOAuth.Fetch
    /// Sign-ins waiting for their answer, by `state`.
    private var pending: [String: (sign: MCPOAuth.Pending, listener: MCPOAuthListener?)] = [:]
    /// Told when a sign-in finishes: the connection, and why it failed (or nil).
    private let onSignIn: (@Sendable (String, String?) -> Void)?

    init(store: EncryptedStore, tokens: MCPTokenStore = KeychainTokenStore(), fetch: @escaping MCPOAuth.Fetch = MCPOAuth.urlSessionFetch,
         onSignIn: (@Sendable (String, String?) -> Void)? = nil) {
        self.store = store
        self.tokens = tokens
        self.fetch = fetch
        self.onSignIn = onSignIn
    }

    // MARK: OAuth sign-in

    /// Starts signing in to a remote connection: finds its sign-in service,
    /// registers Lima if needed, and returns the page to open. The answer
    /// arrives at a one-time 127.0.0.1 listener (or `finishSignIn`).
    func signIn(_ id: String, clientID: String? = nil, listen: Bool = true) async throws -> JSONValue {
        guard let connection = try await store.get(MCPConnection.self, collection: Self.collection, id: id) else {
            throw BridgeError(.badRequest, "This MCP connection has been removed.")
        }
        guard let endpoint = connection.endpoint, endpoint.scheme == "https" else {
            throw BridgeError(.badRequest, "Only connections to HTTPS servers sign in. Local servers don't need it.")
        }
        for (state, waiting) in pending where waiting.sign.connection == id || Date().timeIntervalSince(waiting.sign.started) > MCPOAuth.pendingFor {
            waiting.listener?.close()
            pending[state] = nil
        }
        let (metadata, resource) = try await MCPOAuth.discover(endpoint: endpoint, fetch: fetch)
        let listener = listen ? try MCPOAuthListener() : nil
        let redirect = listener?.redirect ?? "http://127.0.0.1/callback"
        do {
            let client: String
            if let clientID = clientID?.trimmingCharacters(in: .whitespacesAndNewlines), !clientID.isEmpty { client = String(clientID.prefix(200)) }
            else { client = try await MCPOAuth.register(metadata, redirect: redirect, fetch: fetch) }
            let sign = MCPOAuth.Pending(connection: id, verifier: MCPOAuth.randomToken(bytes: 48), state: MCPOAuth.randomToken(),
                                        clientID: client, redirect: redirect, metadata: metadata, resource: resource, started: Date())
            pending[sign.state] = (sign, listener)
            if let listener {
                Task { [weak self] in
                    let answer = await withTaskGroup(of: [String: String]?.self) { group in
                        group.addTask { await listener.next() }
                        group.addTask { try? await Task.sleep(for: .seconds(MCPOAuth.pendingFor)); listener.close(); return nil }
                        let first = await group.next() ?? nil
                        group.cancelAll()
                        listener.close()
                        return first
                    }
                    guard let self, let answer else { return }
                    _ = try? await self.finishSignIn(state: answer["state"] ?? "", code: answer["code"], error: answer["error"])
                }
            }
            return .object(["authorizationURL": .string(MCPOAuth.authorizationURL(sign).absoluteString), "state": .string(sign.state),
                            "redirect": .string(redirect), "issuer": .string(metadata.issuer)])
        } catch {
            listener?.close()
            throw error
        }
    }

    /// The sign-in page's answer: exchanges the code (with the PKCE verifier)
    /// for tokens and keeps them in the Keychain.
    @discardableResult
    func finishSignIn(state: String, code: String?, error: String? = nil) async throws -> JSONValue {
        guard let waiting = pending.removeValue(forKey: state) else {
            throw BridgeError(.badRequest, "That sign-in isn't waiting any more. Start it again from Settings → Integrations.")
        }
        waiting.listener?.close()
        let id = waiting.sign.connection
        do {
            guard Date().timeIntervalSince(waiting.sign.started) <= MCPOAuth.pendingFor else {
                throw BridgeError(.badRequest, "The sign-in took too long. Start it again.")
            }
            if let error { throw BridgeError(.notAuthorized, "The server didn't sign you in: \(error.prefix(120)).") }
            guard let code, !code.isEmpty else { throw BridgeError(.badRequest, "The sign-in page didn't send a code.") }
            let signed = try await MCPOAuth.exchange(waiting.sign, code: code, fetch: fetch)
            try tokens.write(signed, id: id)
            if var connection = try await store.get(MCPConnection.self, collection: Self.collection, id: id) {
                connection.oauth = true
                try await store.put(connection, collection: Self.collection, id: id)
            }
            circuits[id] = nil
            onSignIn?(id, nil)
            return .object(["signedIn": .bool(true), "id": .string(id)])
        } catch {
            onSignIn?(id, (error as? BridgeError)?.message ?? String(describing: error))
            throw error
        }
    }

    func signOut(_ id: String) async throws {
        tokens.remove(id)
        if var connection = try await store.get(MCPConnection.self, collection: Self.collection, id: id) {
            connection.oauth = false
            try await store.put(connection, collection: Self.collection, id: id)
        }
    }

    /// A current access token for a signed-in connection, refreshed when
    /// it's about to expire.
    func accessToken(_ id: String) async throws -> String {
        guard var signed = tokens.read(id) else {
            throw BridgeError(.notAuthorized, "Sign in to this server again in Settings → Integrations.")
        }
        if !signed.fresh() {
            signed = try await MCPOAuth.refresh(signed, fetch: fetch)
            try tokens.write(signed, id: id)
        }
        return signed.accessToken
    }

    func pendingSignIn(_ state: String) -> MCPOAuth.Pending? { pending[state]?.sign }

    func list() async throws -> JSONValue {
        let connections = try await store.all(MCPConnection.self, collection: Self.collection)
        return try JSONValue.from(connections.sorted { $0.name < $1.name })
    }

    func save(_ params: JSONValue?) async throws -> JSONValue {
        let name = try params.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...80).contains(name.count) else { throw BridgeError(.badRequest, "Enter a connection name of 1–80 characters.") }
        let id = UUID().uuidString
        let connection: MCPConnection
        let token: String?
        if params.optionalString("transport") == "stdio" {
            let executable = try MCPStdio.executable(params.string("executable"))
            let arguments = try params.decode("arguments", as: [String].self)
            guard arguments.count <= 40, arguments.allSatisfy({ $0.utf8.count <= 512 && !$0.contains("\0") }) else {
                throw BridgeError(.badRequest, "Shorten the local server arguments.")
            }
            token = nil
            connection = MCPConnection(id: id, name: name, endpoint: nil, executable: executable, arguments: arguments, authenticated: false)
        } else {
            let endpoint = try MCPConnection.endpoint(params.string("endpoint"))
            token = params.optionalString("token")?.trimmingCharacters(in: .whitespacesAndNewlines)
            connection = MCPConnection(id: id, name: name, endpoint: endpoint, executable: nil, arguments: nil,
                                       authenticated: !(token ?? "").isEmpty)
        }
        let hasToken = connection.authenticated
        if let token, hasToken {
            guard token.utf8.count <= 4096, token.utf8.allSatisfy({ (0x21...0x7e).contains($0) }) else {
                throw BridgeError(.badRequest, "Enter a bearer token without spaces or newlines.")
            }
            try MCPCredential.write(token, id: id)
        }
        do { try await store.put(connection, collection: Self.collection, id: id) }
        catch { if hasToken { try? MCPCredential.remove(id) }; throw error }
        return try JSONValue.from(connection)
    }

    func pin(_ params: JSONValue?) async throws -> JSONValue {
        let id = try params.string("id")
        let tool = try params.string("name")
        guard !tool.isEmpty, tool.utf8.count <= 128,
              var connection = try await store.get(MCPConnection.self, collection: Self.collection, id: id),
              !revoking.contains(id) else {
            throw BridgeError(.badRequest, "The MCP tool or connection is unavailable.")
        }
        var pins = connection.pinned ?? []
        if params.bool("pinned", default: true) {
            if !pins.contains(tool) { pins.append(tool) }
        } else { pins.removeAll { $0 == tool } }
        guard pins.count <= 100 else { throw BridgeError(.badRequest, "Unpin an MCP tool before adding another.") }
        connection.pinned = pins
        try await store.put(connection, collection: Self.collection, id: id)
        return .array(pins.map(JSONValue.string))
    }

    func remove(_ id: String) async throws {
        guard revoking.insert(id).inserted else { return }
        for run in calls.values where run.connection == id { run.task.cancel() }
        do {
            guard let connection = try await store.get(MCPConnection.self, collection: Self.collection, id: id) else { return }
            if connection.authenticated { try MCPCredential.remove(id) }
            if connection.oauth == true { tokens.remove(id) }
            try await store.delete(collection: Self.collection, id: id)
        } catch {
            revoking.remove(id)
            throw error
        }
    }

    /// Runs one request on a fresh connection to the server: `inspect`
    /// (its catalog), `tool` (a call), `resource` (a read) or `diagnose`
    /// (each step, timed, for Settings and ⌘K). Arguments are checked
    /// against the tool's `inputSchema` first and `structuredContent`
    /// against its `outputSchema` after. A server that fails three times in
    /// a row is paused for a while (its circuit opens), so one misbehaving
    /// server can't hold up ⌘K or an automation.
    func run(_ method: String, params: JSONValue?) async throws -> JSONValue {
        let connectionID = try params.string("id")
        guard let connection = try await store.get(MCPConnection.self, collection: Self.collection, id: connectionID) else {
            throw BridgeError(.badRequest, "This MCP connection has been removed.")
        }
        guard !revoking.contains(connectionID) else { throw BridgeError(.notAuthorized, "This MCP connection is being removed.") }
        let requestID = params.optionalString("requestId") ?? UUID().uuidString
        guard calls[requestID] == nil else { throw BridgeError(.badRequest, "The MCP request is already running.") }
        if method != "diagnose" { try circuits[connectionID, default: MCPCircuit()].check(name: connection.name) }
        // 5 s to 5 min; 75 s unless the caller asks.
        let timeout = min(max(params?["timeout"]?.doubleValue ?? 75, 5), 300)
        let token = connection.oauth == true ? try await accessToken(connection.id)
            : try connection.authenticated ? MCPCredential.read(connection.id) : nil
        let client: MCPClient
        if let endpoint = connection.endpoint {
            client = MCPClient(endpoint: endpoint, token: token, timeout: timeout)
        } else if let executable = connection.executable {
            client = MCPClient(stdio: try MCPStdio(executable: executable, arguments: connection.arguments ?? []))
        } else { throw BridgeError(.badRequest, "This connection does not have an endpoint.") }
        let active = Task { () throws -> JSONValue in
            do {
                let output = try await Self.perform(method, client: client, params: params, requestID: requestID)
                await client.close()
                return output
            } catch {
                await client.close()
                throw error
            }
        }
        calls[requestID] = (connectionID, active)
        let timedOut = MCPServer.Locked(false)
        let deadline = Task {
            do { try await Task.sleep(for: .seconds(timeout)); timedOut.value = true; active.cancel() } catch {}
        }
        defer {
            deadline.cancel()
            calls.removeValue(forKey: requestID)
        }
        do {
            let output = try await active.value
            circuits[connectionID, default: MCPCircuit()].record(success: true)
            return output
        } catch is CancellationError {
            if timedOut.value {
                circuits[connectionID, default: MCPCircuit()].record(success: false)
                throw BridgeError(.deadlineExceeded, "\(connection.name) didn't answer within \(Int(timeout)) s.")
            }
            throw BridgeError(.badRequest, "Request cancelled.")
        } catch {
            if method != "diagnose" { circuits[connectionID, default: MCPCircuit()].record(success: false) }
            throw error
        }
    }

    private static func perform(_ method: String, client: MCPClient, params: JSONValue?, requestID: String) async throws -> JSONValue {
        switch method {
        case "diagnose":
            return await diagnose(client)
        case "inspect":
            let info = try await client.connect()
            let capabilities = info["capabilities"]
            let tools = capabilities?["tools"] == nil ? [] : try await client.list("tools/list", key: "tools")
            // Tools are what matter: a server whose resources or prompts
            // fail still shows its tools, with a warning.
            var warnings: [JSONValue] = []
            var resources: [JSONValue] = []
            var prompts: [JSONValue] = []
            if capabilities?["resources"] != nil {
                do { resources = try await client.list("resources/list", key: "resources") }
                catch { warnings.append(.string("Resources: " + MCPServer.errorText(error))) }
            }
            if capabilities?["prompts"] != nil {
                do { prompts = try await client.list("prompts/list", key: "prompts") }
                catch { warnings.append(.string("Prompts: " + MCPServer.errorText(error))) }
            }
            return .object(["server": info["serverInfo"] ?? .null, "version": info["protocolVersion"] ?? .null,
                            "tools": .array(tools), "resources": .array(resources), "prompts": .array(prompts),
                            "warnings": .array(warnings)])
        case "tool":
            let info = try await client.connect()
            let name = try params.string("name")
            let arguments = params?["arguments"] ?? .object([:])
            // The server's own description of the tool, to check against.
            let tool: JSONValue? = info["capabilities"]?["tools"] == nil ? nil
                : (try? await client.list("tools/list", key: "tools"))?.first { $0["name"]?.stringValue == name }
            if let schema = tool?["inputSchema"] {
                let problems = MCPSchema.problems(arguments, schema: schema)
                if !problems.isEmpty { throw BridgeError(.badRequest, "Check the inputs for \(name): " + problems.joined(separator: "; ") + ".") }
            }
            var output = try await client.call("tools/call", ["name": .string(name), "arguments": arguments], id: requestID)
            if let schema = tool?["outputSchema"], output["isError"]?.boolValue != true {
                if let structured = output["structuredContent"] {
                    let problems = MCPSchema.problems(structured, schema: schema)
                    if !problems.isEmpty, var object = output.objectValue {
                        object["schemaWarnings"] = .array(problems.map(JSONValue.string))
                        output = .object(object)
                    }
                } else if var object = output.objectValue {
                    object["schemaWarnings"] = .array([.string("The server described structured results but sent none.")])
                    output = .object(object)
                }
            }
            return output
        default:
            _ = try await client.connect()
            return try await client.call("resources/read", ["uri": .string(try params.string("uri"))], id: requestID)
        }
    }

    /// Each step of reaching the server, with what went wrong where.
    private static func diagnose(_ client: MCPClient) async -> JSONValue {
        var steps: [JSONValue] = []
        func step(_ name: String, _ body: () async throws -> String) async -> Bool {
            let started = Date()
            do {
                let detail = try await body()
                steps.append(.object(["step": .string(name), "ok": .bool(true), "detail": .string(detail),
                                      "ms": .number((Date().timeIntervalSince(started) * 1000).rounded())]))
                return true
            } catch {
                steps.append(.object(["step": .string(name), "ok": .bool(false), "detail": .string(MCPServer.errorText(error)),
                                      "ms": .number((Date().timeIntervalSince(started) * 1000).rounded())]))
                return false
            }
        }
        var info: JSONValue = .null
        let connected = await step("Connect") {
            info = try await client.connect()
            let server = info["serverInfo"]?["title"]?.stringValue ?? info["serverInfo"]?["name"]?.stringValue ?? "The server"
            return "\(server) speaks MCP \(info["protocolVersion"]?.stringValue ?? "?")"
        }
        if connected {
            for (key, method, label) in [("tools", "tools/list", "Tools"), ("resources", "resources/list", "Resources"), ("prompts", "prompts/list", "Prompts")] {
                guard info["capabilities"]?[key] != nil else {
                    steps.append(.object(["step": .string(label), "ok": .bool(true), "detail": .string("Not offered"), "ms": .number(0)]))
                    continue
                }
                _ = await step(label) {
                    let items = try await client.list(method, key: key)
                    if key == "tools" {
                        let unchecked = items.filter { $0["inputSchema"]?["type"]?.stringValue != "object" }.count
                        return "\(items.count) offered" + (unchecked > 0 ? ", \(unchecked) without a usable input schema" : "")
                    }
                    return "\(items.count) offered"
                }
            }
        }
        await client.close()
        return .object(["ok": .bool(steps.allSatisfy { $0["ok"]?.boolValue == true }), "steps": .array(steps),
                        "version": info["protocolVersion"] ?? .null, "server": info["serverInfo"] ?? .null])
    }

    func cancel(_ id: String) { calls[id]?.task.cancel() }

    /// Each connection's circuit, for Settings and diagnostics.
    func circuit(_ id: String) -> JSONValue { circuits[id, default: MCPCircuit()].state }
}

/// A connection's circuit breaker: closed while calls succeed; open for a
/// while after `threshold` failures in a row (one minute, doubling each
/// time it opens again, at most 15); then one trial call is let through.
struct MCPCircuit: Sendable {
    var threshold = 3
    private(set) var failures = 0
    private(set) var trips = 0
    private(set) var openUntil: Date?

    func check(name: String, now: Date = Date()) throws {
        guard let openUntil, openUntil > now else { return }
        let wait = Int(openUntil.timeIntervalSince(now).rounded(.up))
        throw BridgeError(.badRequest, "Lima paused \(name) after \(threshold) failed requests in a row. Try again in \(wait) s, or run Diagnose.")
    }

    mutating func record(success: Bool, now: Date = Date()) {
        if success { failures = 0; trips = 0; openUntil = nil; return }
        failures += 1
        guard failures >= threshold else { return }
        openUntil = now.addingTimeInterval(min(60 * pow(2, Double(trips)), 900))
        trips += 1
        failures = threshold - 1 // the trial call after the pause reopens it on failure
    }

    var state: JSONValue {
        .object(["failures": .number(Double(failures)), "pausedUntil": openUntil.map { .number($0.timeIntervalSince1970 * 1000) } ?? .null])
    }
}

extension Runtime {
    func registerMCPConnections() {
        let connections = MCPConnections(store: store, onSignIn: { [weak self] id, failure in
            self?.broadcast("mcp.connection.signedIn", .object(["id": .string(id), "error": failure.map(JSONValue.string) ?? .null]))
        })
        register("mcp.connection.list") { _, context in
            try Self.requireLocalSettings(context)
            return try await connections.list()
        }
        register("mcp.connection.add") { params, context in
            try Self.requireLocalSettings(context)
            return try await connections.save(params)
        }
        register("mcp.connection.pin") { params, context in
            try Self.requireLocalSettings(context)
            return try await connections.pin(params)
        }
        register("mcp.connection.remove") { params, context in
            try Self.requireLocalSettings(context)
            try await connections.remove(try params.string("id"))
            return .null
        }
        for method in ["inspect", "tool", "resource", "diagnose"] {
            register("mcp.connection." + method) { params, context in
                try Self.requireLocalSettings(context)
                return try await connections.run(method, params: params)
            }
        }
        // OAuth 2.1 sign-in for older connections to remote servers.
        register("mcp.connection.signIn") { params, context in
            try Self.requireLocalSettings(context)
            return try await connections.signIn(try params.string("id"), clientID: params.optionalString("clientId"))
        }
        register("mcp.connection.finishSignIn") { params, context in
            try Self.requireLocalSettings(context)
            return try await connections.finishSignIn(state: try params.string("state"), code: params.optionalString("code"), error: params.optionalString("error"))
        }
        register("mcp.connection.signOut") { params, context in
            try Self.requireLocalSettings(context)
            try await connections.signOut(try params.string("id"))
            return .null
        }
        register("mcp.connection.cancel") { params, context in
            try Self.requireLocalSettings(context)
            await connections.cancel(try params.string("requestId"))
            return .null
        }
    }
}
