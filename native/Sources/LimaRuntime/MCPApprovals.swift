import Foundation
import LimaProtocol

/// One question for the user about an app connected to Lima, shown in one
/// plain sheet: "Claude wants to read the page github.com/… · Allow Once /
/// Allow for This Site / Don't Allow".
struct MCPPrompt: Sendable {
    enum Kind: String, Sendable {
        /// Asks for a capability: Allow Once, Allow for This …, Don't Allow.
        case grant
        /// Shows a bulk action first: one confirm button and Don't Allow.
        case preview
        /// The one sign-off for an app: what it can and can never do, Allow
        /// and Don't Allow.
        case signoff
    }

    var kind: Kind
    var connection: String
    var client: String
    var question: String
    var detail: String? = nil
    /// What a preview will change, one line each.
    var items: [String] = []
    /// "Allow for This Site", "Allow for This Folder", "Always Allow"; nil
    /// offers only Allow Once.
    var scopeButton: String? = nil
    /// A preview's confirm button, such as "Close 8 Tabs".
    var confirmButton: String? = nil
}

/// Permission prompts are transient and belong to one inbound request.
actor MCPApprovals {
    private struct Pending {
        let prompt: JSONValue
        let connection: String
        let result: CheckedContinuation<MCPGrant.Duration, Error>
        let deadline: Task<Void, Never>
    }

    private var requests: [String: Pending] = [:]

    /// Waits for the user's answer: once, session or always. Don't Allow throws.
    func request(_ runtime: Runtime, _ prompt: MCPPrompt) async throws -> MCPGrant.Duration {
        guard requests.count < 32 else { throw BridgeError(.badRequest, "Too many requests are waiting for your answer in Lima.") }
        let id = UUID().uuidString
        let payload: JSONValue = .object([
            "id": .string(id),
            "kind": .string(prompt.kind.rawValue),
            "connection": .string(prompt.connection),
            "client": .string(String(prompt.client.prefix(60))),
            "question": .string(String(prompt.question.prefix(600))),
            "detail": prompt.detail.map { .string(String($0.prefix(600))) } ?? .null,
            "items": .array(prompt.items.prefix(40).map { .string(String($0.prefix(200))) }),
            "more": .number(Double(max(0, prompt.items.count - 40))),
            "scopeButton": prompt.scopeButton.map(JSONValue.string) ?? .null,
            "confirmButton": prompt.confirmButton.map(JSONValue.string) ?? .null,
        ])
        return try await withCheckedThrowingContinuation { continuation in
            let deadline = Task { [weak runtime] in
                do { try await Task.sleep(for: .seconds(120)) } catch { return }
                finish(runtime, id: id, with: .failure(BridgeError(.deadlineExceeded, "Nobody answered in Lima, so it wasn't allowed.")))
            }
            requests[id] = Pending(prompt: payload, connection: prompt.connection, result: continuation, deadline: deadline)
            runtime.broadcast("mcp.permission.opened", payload)
        }
    }

    func list() -> [JSONValue] { requests.values.map(\.prompt) }

    /// `choice` is once, scope or deny; `remember` makes a scope answer last
    /// beyond this session.
    func reply(_ runtime: Runtime, id: String, choice: String, remember: Bool) {
        guard let pending = requests[id] else { return }
        let scoped = pending.prompt["kind"]?.stringValue == "grant" && pending.prompt["scopeButton"]?.stringValue != nil
        let signoff = pending.prompt["kind"]?.stringValue == "signoff"
        let result: Result<MCPGrant.Duration, Error> = switch choice {
        case "once": .success(signoff ? .always : .once)
        case "scope" where scoped: .success(remember ? .always : .session)
        default: .failure(BridgeError(.notAuthorized, "The request wasn't allowed in Lima."))
        }
        finish(runtime, id: id, with: result)
    }

    /// Ends the prompts of one app (nil: every app).
    func revoke(_ runtime: Runtime, connection: String? = nil) {
        for (id, pending) in requests where connection == nil || pending.connection == connection {
            finish(runtime, id: id, with: .failure(BridgeError(.notAuthorized, "Access to Lima was turned off.")))
        }
    }

    private func finish(_ runtime: Runtime?, id: String, with result: Result<MCPGrant.Duration, Error>) {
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
            await self.mcpApprovals.reply(self, id: try params.string("id"), choice: params.optionalString("choice") ?? "deny",
                                          remember: params?["remember"]?.boolValue == true)
            return .null
        }
    }
}
