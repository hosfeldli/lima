import Foundation
import LimaProtocol

/// `lima-host mcp`: the stdio MCP server apps use to connect to Lima.
///
/// It only translates JSON-RPC. The tool catalog, hard denials, grants,
/// bulk previews and the activity log all live in the runtime behind
/// `mcp.tools` and `mcp.tool` (MCPTools), so this process can't widen what
/// an app may do. Each session belongs to the app named in `initialize`.
public enum MCPServer {
    /// Protocol versions this server implements, newest first. A client
    /// asking for another gets the newest (MCP lifecycle: version negotiation).
    static let protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"]

    static func negotiate(_ requested: String?) -> String {
        requested.flatMap { protocolVersions.contains($0) ? $0 : nil } ?? protocolVersions[0]
    }

    /// The app's name from `initialize`: its title, else its name.
    static func clientName(_ params: JSONValue?) -> String? {
        let info = params?["clientInfo"]
        return (info?["title"]?.stringValue ?? info?["name"]?.stringValue).map { String($0.prefix(60)) }
    }

    public static func run() -> Never {
        let session = UUID().uuidString
        let name = Locked<String?>(nil)
        let watching = Locked(false)
        let connect: @Sendable () throws -> RuntimeClient = {
            try RuntimeClient.connect(origin: .mcp, session: session, clientName: name.value)
        }
        /// One connection held for the session: when Lima ends it (the app
        /// was turned off, or apps can no longer connect), this exits.
        @Sendable func watch() throws {
            try watching.update { started in
                guard !started else { return }
                let client = try connect()
                started = true
                Thread.detachNewThread {
                    var byte: UInt8 = 0
                    while true {
                        let count = read(client.fd, &byte, 1)
                        if count < 0 && errno == EINTR { continue }
                        if count <= 0 { exit(0) }
                    }
                }
            }
        }
        // Tool calls run concurrently, each on its own runtime connection,
        // so one waiting for the user's answer doesn't hold up ping, other
        // calls, or a cancellation.
        let output = NSLock()
        let inflight = Inflight()
        let calls = DispatchQueue(label: "lima.mcp.calls", attributes: .concurrent)
        @Sendable func respond(_ id: JSONValue, result: JSONValue? = nil, error: JSONValue? = nil) {
            var response: [String: JSONValue] = ["jsonrpc": .string("2.0"), "id": id]
            if let error { response["error"] = error } else { response["result"] = result ?? .object([:]) }
            guard let encoded = try? JSONEncoder().encode(JSONValue.object(response)) else { return }
            output.lock(); FileHandle.standardOutput.write(encoded + Data("\n".utf8)); output.unlock()
        }
        @Sendable func failure(_ code: Int, _ message: String) -> JSONValue { .object(["code": .number(Double(code)), "message": .string(message)]) }
        @Sendable func errorText(_ error: Error) -> String {
            (error as? BridgeError).map { "\($0.code.rawValue): \($0.message)" } ?? String(describing: error)
        }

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
                name.value = clientName(message["params"]) ?? name.value
                respond(id, result: .object([
                    "protocolVersion": .string(negotiate(message["params"]?["protocolVersion"]?.stringValue)),
                    "capabilities": .object(["tools": .object([:])]),
                    "serverInfo": .object(["name": .string("lima"), "version": .string(limaRuntimeVersion)])
                ]))
            case "ping":
                respond(id, result: .object([:]))
            case "tools/list", "tools/call":
                let params: JSONValue = method == "tools/list" ? .null
                    : .object(["name": message["params"]?["name"] ?? .null, "arguments": message["params"]?["arguments"] ?? .null])
                calls.async {
                    let connection: RuntimeClient
                    do {
                        try watch()
                        connection = try connect()
                    } catch {
                        respond(id, error: failure(-32603, "Lima isn't available: \(errorText(error))"))
                        return
                    }
                    inflight.start(id, connection)
                    defer { connection.disconnect() }
                    var result: JSONValue?
                    var rpcError: JSONValue?
                    do {
                        if method == "tools/list" {
                            result = .object(["tools": try connection.call("mcp.tools")])
                        } else {
                            result = try connection.call("mcp.tool", params: params)
                        }
                    } catch let failed as BridgeError where failed.code == .badRequest
                                && (failed.message.hasPrefix("unknown tool") || failed.message.hasPrefix("invalid arguments")) {
                        rpcError = failure(-32602, failed.message)
                    } catch {
                        result = .object(["isError": .bool(true), "content": .array([.object(["type": .string("text"), "text": .string(errorText(error))])])])
                    }
                    if inflight.finish(id) { respond(id, result: result, error: rpcError) }
                }
            default:
                respond(id, error: failure(-32601, "method not found: \(method)"))
            }
        }
        // stdin closed: let calls in progress finish writing.
        calls.sync(flags: .barrier) {}
        exit(0)
    }

    final class Locked<Value>: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: Value
        init(_ value: Value) { stored = value }
        var value: Value {
            get { lock.withLock { stored } }
            set { lock.withLock { stored = newValue } }
        }
        /// Reads and changes the value while holding the lock.
        func update(_ body: (inout Value) throws -> Void) rethrows {
            lock.lock(); defer { lock.unlock() }
            try body(&stored)
        }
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

enum ANSI {
    static func strip(_ text: String) -> String {
        text.replacingOccurrences(of: #"\x{1B}\[[0-9;?]*[ -/]*[@-~]|\x{1B}\][^\x{07}\x{1B}]*(\x{07}|\x{1B}\\)|\x{1B}[@-Z\\-_]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "\r", with: "")
    }
}
