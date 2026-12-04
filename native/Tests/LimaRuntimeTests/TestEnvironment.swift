import Foundation
import LimaAuthorization
@testable import LimaProtocol
@testable import LimaRuntime

/// Environment variables are process-wide and tests run in parallel, so set
/// shared per-process values exactly once instead of per test.
enum TestEnvironment {
    static let base: URL = {
        let base = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-tests-\(ProcessInfo.processInfo.processIdentifier)")
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        let key = base.appendingPathComponent("key")
        // Made here, once: tests opening runtimes in parallel would otherwise race to create it.
        if !FileManager.default.fileExists(atPath: key.path) {
            try? Data((0..<32).map { _ in UInt8.random(in: 0...255) }).write(to: key, options: [.atomic])
        }
        setenv("LIMA_KEY_FILE", key.path, 1)
        return base
    }()

    static func freshDirectory() -> URL {
        _ = base
        return URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-rt-\(UUID().uuidString)")
    }
}

/// Calls a method as `origin` would, without a socket.
func call(_ runtime: Runtime, _ method: String, _ params: [String: JSONValue] = [:], origin: ActionOrigin = .browser,
          session: String? = nil) async -> BridgeResponse {
    await runtime.handle(BridgeRequest(id: "t", method: method, params: .object(params)),
                         context: CallContext(client: nil, origin: origin, session: session))
}

/// Runs a call that may stop at a permission sheet, answers the first sheet
/// with `choice` (once, scope or deny), and returns the call's result with
/// the sheet that was shown (nil if none was).
func answering(_ runtime: Runtime, _ choice: String, remember: Bool = false,
               _ body: @escaping @Sendable () async -> BridgeResponse) async throws -> (BridgeResponse, JSONValue?) {
    let finished = MCPServer.Locked(false)
    let task = Task {
        let response = await body()
        finished.value = true
        return response
    }
    var prompt: JSONValue?
    for _ in 0..<100 where !finished.value {
        if let first = await runtime.mcpApprovals.list().first { prompt = first; break }
        try await Task.sleep(for: .milliseconds(20))
    }
    if let id = prompt?["id"]?.stringValue {
        await runtime.mcpApprovals.reply(runtime, id: id, choice: choice, remember: remember)
    }
    return (await task.value, prompt)
}

/// An app connected to Lima: its session is attached and its calls go
/// through the MCP gate, as `lima-host mcp` sends them.
struct TestApp: Sendable {
    let runtime: Runtime
    let session: String

    /// A program signed with a Developer ID, as Lima verifies one.
    static func signed(team: String = "TESTTEAM01", path: String = "/Applications/Test.app/Contents/MacOS/Test") -> MCPCallerIdentity {
        MCPCallerIdentity(path: path, identifier: "com.example.test", team: team)
    }

    /// `caller` is the program that started `lima-host mcp`: by default one
    /// Lima verifies, so the app's lasting sign-off applies.
    static func connect(_ runtime: Runtime, name: String = "Test Client", caller: MCPCallerIdentity? = signed()) async throws -> TestApp {
        let session = UUID().uuidString
        try await runtime.mcpAccess.attach(nil, session: session, name: name, caller: { caller })
        return TestApp(runtime: runtime, session: session)
    }

    func tool(_ name: String, _ arguments: [String: JSONValue] = [:]) async -> BridgeResponse {
        await call(runtime, "mcp.tool", ["name": .string(name), "arguments": .object(arguments)], origin: .mcp, session: session)
    }

    /// A call that must not ask: fails the test if a sheet appears.
    func quiet(_ name: String, _ arguments: [String: JSONValue] = [:]) async throws -> (BridgeResponse, JSONValue?) {
        try await answering(runtime, "deny") { await tool(name, arguments) }
    }

    static func text(_ response: BridgeResponse) -> String {
        response.result?["content"]?.arrayValue?.first?["text"]?.stringValue ?? ""
    }
}
