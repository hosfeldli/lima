import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

// MARK: Lima's own server: both protocol eras

@Test func serverSpeaksBothProtocolEras() throws {
    // Legacy: `initialize` agrees a version; a modern or unknown version
    // gets the newest legacy one.
    #expect(MCPServer.negotiate("2025-11-25") == "2025-11-25")
    #expect(MCPServer.negotiate("2024-11-05") == "2024-11-05")
    #expect(MCPServer.negotiate("2026-07-28") == "2025-11-25")
    #expect(MCPServer.negotiate("1999-01-01") == "2025-11-25")

    // Modern: the version rides in `_meta` on every request.
    let meta = { (version: String) -> JSONValue in .object(["_meta": .object([MCPServer.metaVersion: .string(version)])]) }
    #expect(MCPServer.requestVersion(nil).version == nil && MCPServer.requestVersion(nil).error == nil)
    #expect(MCPServer.requestVersion(meta("2026-07-28")).version == "2026-07-28")
    let refused = try #require(MCPServer.requestVersion(meta("1900-01-01")).error)
    #expect(refused["code"] == .number(-32022))
    #expect(refused["data"]?["requested"] == .string("1900-01-01"))
    #expect(refused["data"]?["supported"]?.arrayValue?.contains(.string("2025-11-25")) == true)

    // server/discover lists every version, Lima's capabilities and identity.
    let discovered = MCPServer.discover()
    #expect(discovered["resultType"] == .string("complete"))
    #expect(discovered["supportedVersions"]?.arrayValue?.first == .string("2026-07-28"))
    #expect(discovered["capabilities"]?["tools"] != nil)
    #expect(discovered["_meta"]?[MCPServer.metaServerInfo]?["name"] == .string("lima"))
    #expect(discovered["ttlMs"]?.doubleValue != nil && discovered["cacheScope"] == .string("private"))

    // Modern results are complete, cacheable for a while (lists) or not at
    // all (reads), and carry the server's identity. Legacy ones are unchanged.
    let list = MCPServer.finish(.object(["tools": .array([])]), method: "tools/list", version: "2026-07-28")
    #expect(list["resultType"] == .string("complete") && list["ttlMs"] == .number(300_000) && list["cacheScope"] == .string("private"))
    #expect(list["_meta"]?[MCPServer.metaServerInfo] != nil)
    let read = MCPServer.finish(.object(["contents": .array([])]), method: "resources/read", version: "2026-07-28")
    #expect(read["ttlMs"] == .number(0))
    let legacy = MCPServer.finish(.object(["tools": .array([])]), method: "tools/list", version: "2025-11-25")
    #expect(legacy["resultType"] == nil && legacy["ttlMs"] == nil)

    // 2025-11-25 and later keep structured content; the oldest two don't.
    let result: JSONValue = .object(["content": .array([]), "structuredContent": .object(["a": .number(1)])])
    #expect(MCPServer.callResult(result, version: "2025-11-25")["structuredContent"] != nil)
    #expect(MCPServer.callResult(result, version: "2026-07-28")["structuredContent"] != nil)
    #expect(MCPServer.callResult(result, version: "2024-11-05")["structuredContent"] == nil)

    // Idempotency keys come from `_meta` and must be short printable text.
    #expect(MCPServer.idempotencyKey(.object(["_meta": .object(["dev.lima/idempotencyKey": .string("abc-1")])])) == "abc-1")
    #expect(MCPServer.idempotencyKey(.object(["_meta": .object(["idempotencyKey": .string("k")])])) == "k")
    #expect(MCPServer.idempotencyKey(.object(["_meta": .object(["idempotencyKey": .string("has space")])])) == nil)
    #expect(MCPServer.idempotencyKey(.object(["_meta": .object(["idempotencyKey": .string(String(repeating: "x", count: 200))])])) == nil)
}

/// Drives `lima-host mcp`'s own loop through a pipe, as a modern client would.
@Test func modernClientNeedsNoHandshake() throws {
    let host = try #require(limaHostExecutable(), "lima-host is built")
    let process = Process()
    process.executableURL = host
    process.arguments = ["mcp"]
    let input = Pipe(), output = Pipe()
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()
    defer { process.terminate() }
    func send(_ object: JSONValue) throws -> JSONValue {
        input.fileHandleForWriting.write(try JSONEncoder().encode(object) + Data("\n".utf8))
        var line = Data()
        while true {
            let byte = output.fileHandleForReading.readData(ofLength: 1)
            if byte.isEmpty || byte == Data("\n".utf8) { break }
            line.append(byte)
        }
        return try JSONDecoder().decode(JSONValue.self, from: line)
    }
    let meta: JSONValue = .object([MCPServer.metaVersion: .string("2026-07-28"),
                                   MCPServer.metaClientInfo: .object(["name": .string("Probe"), "version": .string("1")])])
    let discovered = try send(.object(["jsonrpc": .string("2.0"), "id": .number(1), "method": .string("server/discover"), "params": .object(["_meta": meta])]))
    #expect(discovered["result"]?["supportedVersions"]?.arrayValue?.contains(.string("2026-07-28")) == true)
    let prompts = try send(.object(["jsonrpc": .string("2.0"), "id": .number(2), "method": .string("prompts/list"), "params": .object(["_meta": meta])]))
    #expect(prompts["result"]?["resultType"] == .string("complete"))
    #expect(prompts["result"]?["prompts"]?.arrayValue?.isEmpty == false)
    let stale = try send(.object(["jsonrpc": .string("2.0"), "id": .number(3), "method": .string("prompts/list"),
                                  "params": .object(["_meta": .object([MCPServer.metaVersion: .string("2030-01-01")])])]))
    #expect(stale["error"]?["code"] == .number(-32022))
    // A legacy client in the same process still gets its handshake.
    let legacy = try send(.object(["jsonrpc": .string("2.0"), "id": .number(4), "method": .string("initialize"),
                                   "params": .object(["protocolVersion": .string("2025-06-18"), "capabilities": .object([:]),
                                                      "clientInfo": .object(["name": .string("Old"), "version": .string("1")])])]))
    #expect(legacy["result"]?["protocolVersion"] == .string("2025-06-18"))
}

func limaHostExecutable() -> URL? {
    // The test bundle sits beside the products of the same build.
    var directory = Bundle(for: TestBundleMarker.self).bundleURL.deletingLastPathComponent()
    for _ in 0..<3 {
        let candidate = directory.appendingPathComponent("lima-host")
        if FileManager.default.isExecutableFile(atPath: candidate.path) { return candidate }
        directory.deleteLastPathComponent()
    }
    return nil
}

final class TestBundleMarker {}

// MARK: Guards on apps' calls

@Test func rateLimitsSlowARunawayAppAndRefill() async throws {
    let guards = MCPGuards(limits: .init(burst: 5, perMinute: 60, writeBurst: 2, writesPerMinute: 6, replayFor: 600))
    let start = Date(timeIntervalSince1970: 1_000)
    try await guards.admit("app", changes: true, now: start)
    try await guards.admit("app", changes: true, now: start)
    // The third write in the same instant waits; reads still go through.
    await #expect(throws: BridgeError.self) { try await guards.admit("app", changes: true, now: start) }
    try await guards.admit("app", changes: false, now: start)
    try await guards.admit("app", changes: false, now: start)
    try await guards.admit("app", changes: false, now: start)
    do { try await guards.admit("app", changes: false, now: start); Issue.record("the sixth call should wait") }
    catch let error as BridgeError { #expect(error.message.contains("Wait 1 s")) }
    // Another app has its own buckets.
    try await guards.admit("other", changes: true, now: start)
    // Ten seconds later a write has refilled (6 a minute).
    try await guards.admit("app", changes: true, now: start.addingTimeInterval(10))
}

@Test func idempotencyKeysReplayTheFirstAnswer() async throws {
    let guards = MCPGuards()
    let first = MCPGuards.fingerprint("notes_create", .object(["title": .string("A")]))
    let second = MCPGuards.fingerprint("notes_create", .object(["title": .string("B")]))
    #expect(first == MCPGuards.fingerprint("notes_create", .object(["title": .string("A")])))
    #expect(try await guards.replay("app", key: "k1", fingerprint: first) == nil)
    await guards.remember("app", key: "k1", fingerprint: first, result: .string("note 1"))
    #expect(try await guards.replay("app", key: "k1", fingerprint: first) == .string("note 1"))
    await #expect(throws: BridgeError.self) { try await guards.replay("app", key: "k1", fingerprint: second) }
    // Keys belong to one app, and expire.
    #expect(try await guards.replay("other", key: "k1", fingerprint: first) == nil)
    #expect(try await guards.replay("app", key: "k1", fingerprint: first, now: Date().addingTimeInterval(601)) == nil)
}

@Test func aClientThatKeepsFailingIsPausedThenTriedAgain() async throws {
    let guards = MCPGuards(limits: .init(tripAfter: 3, firstPause: 30, longestPause: 120))
    let start = Date(timeIntervalSince1970: 1_000)
    for _ in 0..<2 { await guards.record("app", ok: false, now: start) }
    try await guards.check("app", name: "Claude", now: start)
    // A success in between starts the count again.
    await guards.record("app", ok: true, now: start)
    for _ in 0..<2 { await guards.record("app", ok: false, now: start) }
    try await guards.check("app", name: "Claude", now: start)
    // The third failure in a row opens the circuit for 30 s, with a clear message.
    await guards.record("app", ok: false, now: start)
    do { try await guards.check("app", name: "Claude", now: start.addingTimeInterval(1)); Issue.record("should be paused") }
    catch let error as BridgeError { #expect(error.message.hasPrefix("Lima paused calls from Claude for 29 s")) }
    #expect(await guards.pausedUntil("app", now: start) == start.addingTimeInterval(30))
    // Other apps aren't affected.
    try await guards.check("other", name: "Cursor", now: start)
    // After the pause one trial call goes through; failing it pauses twice as long.
    try await guards.check("app", name: "Claude", now: start.addingTimeInterval(31))
    await guards.record("app", ok: false, now: start.addingTimeInterval(31))
    #expect(await guards.pausedUntil("app", now: start.addingTimeInterval(31)) == start.addingTimeInterval(91))
    // …up to the longest pause. A trial that works closes the circuit.
    try await guards.check("app", name: "Claude", now: start.addingTimeInterval(92))
    await guards.record("app", ok: true, now: start.addingTimeInterval(92))
    try await guards.check("app", name: "Claude", now: start.addingTimeInterval(93))
    #expect(await guards.pausedUntil("app", now: start.addingTimeInterval(93)) == nil)
    // Turning the app off and on forgets it all.
    for _ in 0..<3 { await guards.record("app", ok: false, now: start.addingTimeInterval(100)) }
    await guards.forget("app")
    try await guards.check("app", name: "Claude", now: start.addingTimeInterval(101))
}

@Test(.timeLimit(.minutes(1))) func misbehavingAppsArePausedAtTheGate() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    FakeBrowser().install(on: runtime)
    let app = try await TestApp.connect(runtime)
    // Twelve calls in a row with arguments the schema refuses…
    for _ in 0..<12 { _ = try await app.quiet("notes_get", ["nope": .bool(true)]) }
    // …and even a good call waits, saying why and for how long.
    let (paused, sheet) = try await app.quiet("utils_calculate", ["input": .string("1+1")])
    #expect(sheet == nil && paused.error?.message.contains("Lima paused calls from Test Client") == true)
    let listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "test-client" })
    #expect(listed["pausedUntil"]?.doubleValue != nil)
    // Off and on in Settings clears it.
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("test-client"), "enabled": .bool(false)])
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("test-client"), "enabled": .bool(true)])
    let fresh = try await TestApp.connect(runtime)
    #expect(try await fresh.quiet("utils_calculate", ["input": .string("1+1")]).0.ok)
}

@Test(.timeLimit(.minutes(1))) func repeatedCallsWithOneKeyActOnce() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let browser = FakeBrowser()
    browser.install(on: runtime)
    let app = try await TestApp.connect(runtime)
    for capability in [MCPCapability.notesRead, .notesWrite] {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .session)
    }
    let arguments: JSONValue = .object(["title": .string("Once"), "markdown": .string("Body")])
    let params: [String: JSONValue] = ["name": .string("notes_create"), "arguments": arguments, "idempotencyKey": .string("retry-1")]
    let first = await call(runtime, "mcp.tool", params, origin: .mcp, session: app.session)
    let again = await call(runtime, "mcp.tool", params, origin: .mcp, session: app.session)
    #expect(first.ok && again.ok, "\(String(describing: first.error))")
    #expect(first.result == again.result)
    let notes = await runtime.notes.list()
    #expect(notes.filter { $0.title == "Once" }.count == 1)
}

// MARK: JSON Schema for other servers' tools

@Test func schemaChecksNestedArgumentsAndResults() throws {
    let schema: JSONValue = .object([
        "type": .string("object"), "additionalProperties": .bool(false), "required": .array([.string("city"), .string("days")]),
        "$defs": .object(["unit": .object(["type": .string("string"), "enum": .array([.string("c"), .string("f")])])]),
        "properties": .object([
            "city": .object(["type": .string("string"), "minLength": .number(2)]),
            "days": .object(["type": .string("integer"), "minimum": .number(1), "maximum": .number(14)]),
            "unit": .object(["$ref": .string("#/$defs/unit")]),
            "stops": .object(["type": .string("array"), "maxItems": .number(3),
                              "items": .object(["type": .string("object"), "required": .array([.string("name")]),
                                                "properties": .object(["name": .object(["type": .string("string")]),
                                                                       "at": .object(["type": .array([.string("string"), .string("null")]), "format": .string("date")])])])]),
            "contact": .object(["anyOf": .array([.object(["type": .string("string"), "format": .string("email")]), .object(["type": .string("null")])])]),
        ]),
    ])
    let good: JSONValue = .object(["city": .string("Oslo"), "days": .number(3), "unit": .string("c"),
                                   "stops": .array([.object(["name": .string("A"), "at": .string("2026-12-03")]), .object(["name": .string("B"), "at": .null])]),
                                   "contact": .string("a@b.co")])
    #expect(MCPSchema.problems(good, schema: schema).isEmpty)
    let bad: JSONValue = .object(["city": .string("O"), "days": .number(2.5), "unit": .string("k"), "extra": .bool(true),
                                  "stops": .array([.object(["at": .string("soon")])]), "contact": .number(4)])
    let problems = MCPSchema.problems(bad, schema: schema, limit: 20)
    for expected in ["city must be at least 2", "days must be a whole number", "unit must be one of", "unexpected field “extra”",
                     "stops[0] needs “name”", "stops[0].at must be a valid date", "contact doesn't match"] {
        #expect(problems.contains { $0.contains(expected) }, "\(expected) in \(problems)")
    }
    #expect(MCPSchema.problems(.object([:]), schema: schema).contains { $0.contains("needs “city”") })
    // Keywords Lima doesn't know never block a call.
    #expect(MCPSchema.problems(.string("x"), schema: .object(["x-custom": .bool(true)])).isEmpty)
}

@Test func circuitPausesAFailingServerThenTriesAgain() throws {
    var circuit = MCPCircuit()
    let start = Date(timeIntervalSince1970: 0)
    circuit.record(success: false, now: start)
    circuit.record(success: false, now: start)
    try circuit.check(name: "Flaky", now: start)
    circuit.record(success: false, now: start)
    #expect(throws: BridgeError.self) { try circuit.check(name: "Flaky", now: start.addingTimeInterval(30)) }
    // After a minute one trial call goes through; failing again pauses it longer.
    try circuit.check(name: "Flaky", now: start.addingTimeInterval(61))
    circuit.record(success: false, now: start.addingTimeInterval(61))
    #expect(throws: BridgeError.self) { try circuit.check(name: "Flaky", now: start.addingTimeInterval(61 + 100)) }
    try circuit.check(name: "Flaky", now: start.addingTimeInterval(61 + 121))
    // A success closes it.
    circuit.record(success: true)
    try circuit.check(name: "Flaky", now: start.addingTimeInterval(61 + 122))
    #expect(circuit.failures == 0)
}

// MARK: Lima as a client of other servers

/// A small MCP server in Python: stdio (legacy handshake) or HTTP (the
/// stateless 2026-07-28 era with server/discover).
private let fixtureServer = #"""
import json, sys, http.server
TOOLS = [
  {"name": "add", "inputSchema": {"type": "object", "required": ["a", "b"], "properties": {"a": {"type": "number"}, "b": {"type": "number"}}},
   "outputSchema": {"type": "object", "required": ["sum"], "properties": {"sum": {"type": "number"}}}},
  {"name": "wrong", "inputSchema": {"type": "object"}, "outputSchema": {"type": "object", "required": ["sum"], "properties": {"sum": {"type": "number"}}}},
  {"name": "fail", "inputSchema": {"type": "object"}},
]
def answer(message):
    method, params = message.get("method"), message.get("params") or {}
    if method == "server/discover":
        if "--modern" not in sys.argv: return {"error": {"code": -32601, "message": "Method not found"}}
        return {"result": {"resultType": "complete", "supportedVersions": ["2026-07-28"], "capabilities": {"tools": {}},
                           "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "Fixture", "version": "1"}}, "ttlMs": 0, "cacheScope": "private"}}
    if method == "initialize":
        return {"result": {"protocolVersion": "2025-11-25", "capabilities": {"tools": {}}, "serverInfo": {"name": "Fixture", "version": "1"}}}
    if "--modern" in sys.argv and (params.get("_meta") or {}).get("io.modelcontextprotocol/protocolVersion") != "2026-07-28":
        return {"error": {"code": -32022, "message": "Unsupported protocol version"}}
    if method == "tools/list": return {"result": {"tools": TOOLS}}
    if method == "tools/call":
        name, args = params["name"], params.get("arguments") or {}
        if name == "add":
            total = args["a"] + args["b"]
            return {"result": {"content": [{"type": "text", "text": str(total)}], "structuredContent": {"sum": total}}}
        if name == "wrong": return {"result": {"content": [{"type": "text", "text": "x"}], "structuredContent": {"sum": "x"}}}
        return {"error": {"code": -32603, "message": "broken"}}
    return {"error": {"code": -32601, "message": "Method not found"}}
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_POST(self):
        message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if "id" not in message:
            self.send_response(202); self.end_headers(); return
        if "--modern" in sys.argv and self.headers.get("Mcp-Method") != message["method"]:
            self.send_response(400); self.end_headers(); return
        body = json.dumps({"jsonrpc": "2.0", "id": message["id"], **answer(message)}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
if "--http" in sys.argv:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    print(server.server_port, flush=True)
    server.serve_forever()
else:
    for line in sys.stdin:
        message = json.loads(line)
        if "id" in message:
            print(json.dumps({"jsonrpc": "2.0", "id": message["id"], **answer(message)}), flush=True)
"""#

private func writeFixture(_ dir: URL) throws -> URL {
    let script = dir.appendingPathComponent("fixture_mcp.py")
    try fixtureServer.write(to: script, atomically: true, encoding: .utf8)
    return script
}

private func python() throws -> String {
    try #require(["/usr/bin/python3", "/opt/homebrew/bin/python3"].first { FileManager.default.isExecutableFile(atPath: $0) })
}

@Test(.timeLimit(.minutes(1))) func otherServersAreCheckedDiagnosedAndPaused() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let script = try writeFixture(dir)
    let added = try #require(await call(runtime, "mcp.connection.add", ["name": .string("Fixture"), "transport": .string("stdio"),
        "executable": .string(try python()), "arguments": .array([.string("-I"), .string(script.path)])]).result)
    let id = try #require(added["id"])

    let diagnosis = try #require(await call(runtime, "mcp.connection.diagnose", ["id": id]).result)
    #expect(diagnosis["ok"] == .bool(true), "\(diagnosis)")
    #expect(diagnosis["steps"]?.arrayValue?.first?["detail"]?.stringValue?.contains("2025-11-25") == true)

    let sum = try #require(await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("add"),
        "arguments": .object(["a": .number(2), "b": .number(3)])]).result)
    #expect(sum["structuredContent"]?["sum"] == .number(5))
    #expect(sum["schemaWarnings"] == nil)

    // Bad arguments stop before the server sees them.
    let refused = await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("add"), "arguments": .object(["a": .string("two")])])
    #expect(refused.error?.message.contains("needs “b”") == true, "\(String(describing: refused.error))")
    #expect(refused.error?.message.contains("a must be a number") == true)
    // A result that doesn't match its schema still arrives, with a warning.
    let wrong = try #require(await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("wrong"), "arguments": .object([:])]).result)
    #expect(wrong["schemaWarnings"]?.arrayValue?.isEmpty == false)

    // Three failures in a row pause the server; diagnosis still runs.
    for _ in 0..<3 { #expect(await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("fail"), "arguments": .object([:])]).error != nil) }
    let paused = await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("add"), "arguments": .object(["a": .number(1), "b": .number(1)])])
    #expect(paused.error?.message.contains("paused") == true, "\(String(describing: paused.error))")
    #expect(await call(runtime, "mcp.connection.diagnose", ["id": id]).result?["ok"] == .bool(true))
}

@Test(.timeLimit(.minutes(1))) func statelessServersAreReachedWithoutAHandshake() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let script = try writeFixture(dir)
    let server = Process()
    server.executableURL = URL(fileURLWithPath: try python())
    server.arguments = ["-I", script.path, "--http", "--modern"]
    let output = Pipe()
    server.standardOutput = output
    try server.run()
    defer { server.terminate() }
    var portLine = Data()
    while true {
        let byte = output.fileHandleForReading.readData(ofLength: 1)
        if byte.isEmpty || byte == Data("\n".utf8) { break }
        portLine.append(byte)
    }
    let port = try #require(Int(String(decoding: portLine, as: UTF8.self)))
    let added = try #require(await call(runtime, "mcp.connection.add", ["name": .string("Modern"), "endpoint": .string("http://127.0.0.1:\(port)/mcp")]).result)
    let id = try #require(added["id"])
    let inspected = try #require(await call(runtime, "mcp.connection.inspect", ["id": id]).result)
    #expect(inspected["version"] == .string("2026-07-28"))
    #expect(inspected["tools"]?.arrayValue?.count == 3)
    let sum = try #require(await call(runtime, "mcp.connection.tool", ["id": id, "name": .string("add"),
        "arguments": .object(["a": .number(4), "b": .number(5)])]).result)
    #expect(sum["structuredContent"]?["sum"] == .number(9))
}
