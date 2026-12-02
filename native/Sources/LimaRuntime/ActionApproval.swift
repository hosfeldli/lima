import Foundation
import LimaAuthorization
import LimaProtocol

/// One labelled line in a permission prompt.
struct ApprovalFact: Sendable {
    var label: String
    var value: String
}

/// Whatever Lima's policy flags for an outside MCP client (a scope it hasn't
/// been granted, a capability marked risky) becomes a permission prompt in
/// Lima's window, and goes ahead only if the user allows it. Lima's own
/// interface is the user, so it needs no prompt. Every other caller is refused.
extension Runtime {
    enum ApprovalScope: String { case once, task }

    /// Asks the user and returns how far the approval reaches; throws a
    /// "declined" error the client can report if the user says no.
    @discardableResult
    func approveAction(_ context: CallContext, question: String, facts: [ApprovalFact], detail: String? = nil,
                       risk: String = "system", allowTask: Bool = false) async throws -> ApprovalScope {
        // The user acting in Lima's own interface is the approval.
        if context.origin == .browser { return .once }
        guard context.origin == .mcp else {
            throw BridgeError(.notAuthorized, "Only Lima's own windows and connected MCP clients can ask for this.")
        }
        if context.client != nil {
            try await requireExternalMCP()
            guard hasBrowserClients else { throw BridgeError(.notAuthorized, "Open a regular Lima window to review access.") }
        }
        let scope = try await mcpApprovals.request(self, question: question, facts: facts, detail: detail, risk: risk,
                                                   allowSession: allowTask && context.session != nil)
        if context.client != nil { try await requireExternalMCP() }
        return scope
    }

    static func callerName(_ origin: ActionOrigin) -> String {
        origin == .mcp ? "MCP connection" : "Another app"
    }

    /// An outside MCP client using a scope the user hasn't granted asks
    /// instead of failing. "Allow for this task" grants it until Lima quits.
    func requireMCPScope(_ scope: String, context: CallContext, action: String) async throws {
        guard context.origin == .mcp, !MCPGrants.shared.allows(scope: scope, session: context.session) else { return }
        let reach = try await approveAction(context, question: "Allow this MCP connection to \(action)?",
            facts: [.init(label: "Permission", value: scope)],
            risk: "access", allowTask: context.session != nil)
        if context.client != nil {
            try await requireExternalMCP()
        }
        // Session approval applies only to the requesting MCP connection.
        if reach == .task, let session = context.session { MCPGrants.shared.grant(scope, session: session) }
    }

    /// One plain sentence for a permission prompt.
    static func brief(_ kind: ActionKind, reasons: [String]) -> String {
        let summary: String = switch kind {
        case .destructiveSystemOperation: "It could delete or overwrite things on your Mac."
        case .modifyProtectedOSSettings: "It changes protected macOS settings."
        case .modifyOutsideProjectRoots: "It changes files outside the folders you chose."
        case .deleteLargeOrOverwriteImportant: "It deletes or overwrites important files."
        case .installProjectDependencies: "It installs software."
        case .remotePublish: "It publishes or pushes to a remote service."
        case .sendExternalMessage: "It sends a message on your behalf."
        case .accessCredentials: "It reads passwords, keys or other credentials."
        case .systemControl: "It controls your Mac."
        default: "Lima's safety policy flags it."
        }
        let detail = reasons.first.map { " (\($0))" } ?? ""
        return summary + detail
    }
}
