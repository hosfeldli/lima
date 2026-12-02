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
    private static let versions = ["2025-11-25", "2025-06-18", "2025-03-26"]
    private static let maximumResponseBytes = 1_000_000
    private let endpoint: URL?
    private let token: String?
    private let transport: URLSession?
    private let stdio: MCPStdio?
    private var protocolVersion: String?
    private var sessionID: String?

    init(endpoint: URL, token: String? = nil) {
        self.endpoint = endpoint
        self.token = token
        self.stdio = nil
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 60
        transport = URLSession(configuration: config, delegate: MCPNoRedirects(), delegateQueue: nil)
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
            "clientInfo": .object(["name": .string("Lima"), "version": .string(limaRuntimeVersion)]),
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
            let reply = try await exchange(method: method, params: params, id: id)
            if reply["error"] != nil {
                let code = reply["error"]?["code"]?.intValue
                throw BridgeError(.badRequest, "The MCP server rejected " + method + (code.map { " (\($0))." } ?? "."))
            }
            guard let result = reply["result"] else { throw BridgeError(.badRequest, "The MCP response has no result.") }
            return result
        } catch where Task.isCancelled {
            if method != "initialize", stdio == nil {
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

    private func exchange(method: String, params: [String: JSONValue], id: String?) async throws -> JSONValue {
        var payload: [String: JSONValue] = ["jsonrpc": .string("2.0"), "method": .string(method), "params": .object(params)]
        if let id { payload["id"] = .string(id) }
        if let stdio { return try await stdio.exchange(.object(payload), id: id) }
        guard let transport, let endpoint else { throw BridgeError(.badRequest, "There is no MCP endpoint for this connection.") }
        var request = requestFor("POST", to: endpoint)
        if method == "notifications/cancelled" { request.timeoutInterval = 3 }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body = try JSONEncoder().encode(JSONValue.object(payload))
        guard body.count <= Self.maximumResponseBytes else { throw BridgeError(.badRequest, "The MCP request is too large.") }
        request.httpBody = body
        let (bytes, response) = try await transport.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeError(.badRequest, "The endpoint did not return an HTTP response.") }
        guard (200...299).contains(http.statusCode) else {
            let message = http.statusCode == 401 || http.statusCode == 403 ? "Check the MCP credential." : "Check the endpoint and server diagnostics."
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

private actor MCPConnections {
    let store: EncryptedStore
    private static let collection = "mcp-http-connections"
    private var calls: [String: (connection: String, task: Task<JSONValue, Error>)] = [:]
    private var revoking: Set<String> = []

    init(store: EncryptedStore) { self.store = store }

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
            try await store.delete(collection: Self.collection, id: id)
        } catch {
            revoking.remove(id)
            throw error
        }
    }

    func run(_ method: String, params: JSONValue?) async throws -> JSONValue {
        let connectionID = try params.string("id")
        guard let connection = try await store.get(MCPConnection.self, collection: Self.collection, id: connectionID) else {
            throw BridgeError(.badRequest, "This MCP connection has been removed.")
        }
        guard !revoking.contains(connectionID) else { throw BridgeError(.notAuthorized, "This MCP connection is being removed.") }
        let requestID = params.optionalString("requestId") ?? UUID().uuidString
        guard calls[requestID] == nil else { throw BridgeError(.badRequest, "The MCP request is already running.") }
        let token = try connection.authenticated ? MCPCredential.read(connection.id) : nil
        let client: MCPClient
        if let endpoint = connection.endpoint {
            client = MCPClient(endpoint: endpoint, token: token)
        } else if let executable = connection.executable {
            client = MCPClient(stdio: try MCPStdio(executable: executable, arguments: connection.arguments ?? []))
        } else { throw BridgeError(.badRequest, "This connection does not have an endpoint.") }
        let active = Task { () throws -> JSONValue in
            do {
                let info = try await client.initialize()
                let output: JSONValue
                if method == "inspect" {
                    let capabilities = info["capabilities"]
                    let tools = try await capabilities?["tools"] == nil ? [] : client.list("tools/list", key: "tools")
                    let resources = try await capabilities?["resources"] == nil ? [] : client.list("resources/list", key: "resources")
                    output = .object(["server": info["serverInfo"] ?? .null, "version": info["protocolVersion"] ?? .null,
                                      "tools": .array(tools), "resources": .array(resources)])
                } else if method == "tool" {
                    let name = try params.string("name")
                    output = try await client.call("tools/call", ["name": .string(name), "arguments": params?["arguments"] ?? .object([:])], id: requestID)
                } else {
                    output = try await client.call("resources/read", ["uri": .string(try params.string("uri"))], id: requestID)
                }
                await client.close()
                return output
            } catch {
                await client.close()
                throw error
            }
        }
        calls[requestID] = (connectionID, active)
        let deadline = Task {
            do { try await Task.sleep(for: .seconds(75)); active.cancel() } catch {}
        }
        defer {
            deadline.cancel()
            calls.removeValue(forKey: requestID)
        }
        do { return try await active.value }
        catch is CancellationError { throw BridgeError(.badRequest, "Request cancelled.") }
    }

    func cancel(_ id: String) { calls[id]?.task.cancel() }
}

extension Runtime {
    func registerMCPConnections() {
        let connections = MCPConnections(store: store)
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
        for method in ["inspect", "tool", "resource"] {
            register("mcp.connection." + method) { params, context in
                try Self.requireLocalSettings(context)
                return try await connections.run(method, params: params)
            }
        }
        register("mcp.connection.cancel") { params, context in
            try Self.requireLocalSettings(context)
            await connections.cancel(try params.string("requestId"))
            return .null
        }
    }
}
