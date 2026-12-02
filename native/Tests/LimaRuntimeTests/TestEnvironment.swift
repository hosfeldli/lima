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
        setenv("LIMA_KEY_FILE", base.appendingPathComponent("key").path, 1)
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

/// Runs a call that should stop at an MCP permission prompt, answers it, and
/// returns the call's result with the prompt that was shown (nil if none was).
func answeringApproval(_ runtime: Runtime, approve: Bool, scope: String? = nil,
                       _ body: @escaping @Sendable () async -> BridgeResponse) async throws -> (BridgeResponse, JSONValue?) {
    let task = Task { await body() }
    var prompt: JSONValue?
    for _ in 0..<100 {
        if let first = await runtime.mcpApprovals.list().first { prompt = first; break }
        try await Task.sleep(for: .milliseconds(20))
    }
    if let id = prompt?["id"]?.stringValue {
        await runtime.mcpApprovals.reply(runtime, id: id, allowed: approve, session: scope == "task")
    }
    return (await task.value, prompt)
}
