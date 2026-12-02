import Foundation
import LimaProtocol

/// Permission prompts are transient and belong to one inbound request.
actor MCPApprovals {
    private struct Pending {
        let prompt: JSONValue
        let result: CheckedContinuation<Runtime.ApprovalScope, Error>
        let deadline: Task<Void, Never>
    }

    private var requests: [String: Pending] = [:]

    func request(_ runtime: Runtime, question: String, facts: [WorkspacePrompts.Fact], detail: String?,
                 risk: String, allowSession: Bool) async throws -> Runtime.ApprovalScope {
        guard requests.count < 32 else { throw BridgeError(.badRequest, "Too many MCP permission requests are waiting.") }
        let id = UUID().uuidString
        let prompt: JSONValue = .object([
            "id": .string(id),
            "question": .string(String(question.prefix(1200))),
            "detail": detail.map { .string(String($0.prefix(1200))) } ?? .null,
            "facts": .array(facts.map { .object(["label": .string($0.label), "value": .string(String($0.value.prefix(400)))]) }),
            "risk": .string(risk),
            "allowSession": .bool(allowSession),
        ])
        return try await withCheckedThrowingContinuation { continuation in
            let deadline = Task { [weak runtime] in
                do { try await Task.sleep(for: .seconds(120)) } catch { return }
                finish(runtime, id: id, with: .failure(BridgeError(.deadlineExceeded, "The MCP permission request expired.")))
            }
            requests[id] = Pending(prompt: prompt, result: continuation, deadline: deadline)
            runtime.broadcast("mcp.permission.opened", prompt)
        }
    }

    func list() -> [JSONValue] { requests.values.map(\.prompt) }

    func reply(_ runtime: Runtime, id: String, allowed: Bool, session: Bool) {
        let scope: Runtime.ApprovalScope = session && requests[id]?.prompt["allowSession"]?.boolValue == true ? .task : .once
        let result: Result<Runtime.ApprovalScope, Error> = allowed ? .success(scope)
            : .failure(BridgeError(.notAuthorized, "Lima denied this MCP permission request."))
        finish(runtime, id: id, with: result)
    }

    func revokeAll(_ runtime: Runtime) {
        for id in Array(requests.keys) {
            finish(runtime, id: id, with: .failure(BridgeError(.notAuthorized, "External MCP access was turned off.")))
        }
    }

    private func finish(_ runtime: Runtime?, id: String, with result: Result<Runtime.ApprovalScope, Error>) {
        guard let pending = requests.removeValue(forKey: id) else { return }
        pending.deadline.cancel()
        runtime?.broadcast("mcp.permission.closed", .object(["id": .string(id)]))
        pending.result.resume(with: result)
    }
}

extension Runtime {
    func registerMCPApprovals() {
        register("mcp.permission.pending") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            return .array(await self.mcpApprovals.list())
        }
        register("mcp.permission.reply") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            await self.mcpApprovals.reply(self, id: try params.string("id"), allowed: params?["allowed"]?.boolValue == true,
                                          session: params?["session"]?.boolValue == true)
            return .null
        }
    }
}
