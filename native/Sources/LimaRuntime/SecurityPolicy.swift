import Foundation
import LimaAuthorization
import LimaProtocol

/// One gate for every caller that isn't Lima's own interface (outside MCP
/// tools, anything else on the socket), applied before a method runs. Individual handlers keep their own, narrower checks.
///
/// - Reads of personal content by outside tools need that MCP read grant
///   (Settings → Data & permissions); without it the user is asked.
/// - Actions that belong to the user (their screen, secrets, settings,
///   history, updates) are never refused outright: the user approves them
///   in a permission prompt with a short brief.
enum SecurityPolicy {
    struct Rule: Sendable {
        var question: String
        var risk: String
    }

    /// Outside tools (MCP) reading personal content need the matching grant.
    static let readScopes: [String: (scope: String, action: String)] = [
        "notes.list": ("notes:read", "read your notes"),
        "notes.get": ("notes:read", "read your notes"),
        "notes.folders": ("notes:read", "read your notes"),
        "research.document": ("notes:read", "read your research boards"),
        "search.query": ("search:read", "search your notes"),
    ]

    static let userOnly: [String: Rule] = {
        var rules: [String: Rule] = [:]
        func add(_ methods: [String], _ question: String, _ risk: String = "access") {
            for method in methods { rules[method] = Rule(question: question, risk: risk) }
        }
        add(["storage.exportRecoveryKey"], "export the recovery key for your encrypted Lima data", "system")
        add(["capture.take", "capture.list", "capture.ocr", "capture.discard", "capture.extract"], "capture or read screenshots of your screen")
        add(["system.openApp", "system.openSettings"], "open apps or System Settings", "system")
        add(["update.install", "update.rollback", "update.check", "update.moveToApplications"], "install, check or roll back Lima updates", "system")
        add(["search.select", "search.resetLearning", "search.rebuild", "search.indexTabs"], "change Lima Search's index", "system")
        add(["notes.migrateLegacy"], "import your Lima 4 notes", "system")
        add(["audio.setOutput"], "switch your audio output", "system")
        return rules
    }()

    static func check(_ method: String, context: CallContext, runtime: Runtime) async throws {
        guard context.origin != .browser else { return }
        if context.origin == .mcp, let read = readScopes[method] {
            try await runtime.requireMCPScope(read.scope, context: context, action: read.action)
        }
        if let rule = userOnly[method] {
            let caller = Runtime.callerName(context.origin)
            let asker = caller
            try await runtime.approveAction(context, question: "Let \(asker) \(rule.question)?",
                facts: [.init(label: "Asked by", value: asker), .init(label: "Lima method", value: method)],
                detail: "Only you can do this from Lima's own windows. Allow it once if you asked for it.", risk: rule.risk)
        }
    }
}

extension Runtime {
    /// Settings and personal data that only Lima's own interface can use.
    static func requireLocalSettings(_ context: CallContext) throws {
        guard context.origin == .browser else {
            throw BridgeError(.notAuthorized, "Only Lima’s browser interface can use this setting.")
        }
    }
}
