import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// Lima 6 removed built-in AI, workspaces, Spaces, the terminal, Image
/// Studio, dictation, activity recording and Messages. Nothing reachable
/// from the bridge, ⌘K's capability manifest or the MCP catalog may offer
/// them again; only the `legacy.*`/`migration.*` readers for old data stay.
/// ("Image", "context" and "activity" are ordinary words now: note images,
/// the page context MCP reads, MCP's activity log and Command History;
/// Gmail, Calendar and scheduled Automations came back in 6.1.)
private let retired = ["chat", "agent", "agents", "workspace", "workspaces", "orchestrator", "schedules", "terminal", "studio",
                       "vector", "animation", "dictation", "report", "reports", "briefing", "messages",
                       "companion", "autonomy", "quickask", "ask", "provider", "providers", "memory", "spaces"]

private func retiredWord(_ text: String) -> String? {
    let words = text.lowercased().split { !$0.isLetter }.map(String.init)
    return words.first { retired.contains($0) }
}

@Test(.timeLimit(.minutes(1))) func noRetiredFeatureIsReachableFromTheBridgeCommandsOrMCP() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    // Bridge methods: only the readers for old data mention old features.
    let offenders = runtime.methods.filter { method in
        guard let first = method.split(separator: ".").first.map(String.init), !["legacy", "migration"].contains(first) else { return false }
        return retired.contains(first) || retiredWord(method.split(separator: ".").dropFirst().joined(separator: " ")) != nil
            && !["support.report", "shortcuts.report"].contains(method)
    }
    #expect(offenders.isEmpty, "retired bridge methods: \(offenders)")
    #expect(runtime.methods.count > 100, "the inventory reads the real registry")

    // ⌘K's manifest.
    let capabilities = runtime.capabilities.definitions.compactMap { definition in
        retiredWord(definition.id).map { "\(definition.id) (\($0))" }
    }
    #expect(capabilities.isEmpty, "retired capabilities: \(capabilities)")

    // What connected apps see.
    let tools = MCPTools.catalog.map(\.name).filter { name in retiredWord(name.replacingOccurrences(of: "_", with: " ")) != nil }
    #expect(tools.isEmpty, "retired MCP tools: \(tools)")

    // Old method names answer "unknown", never half-work.
    for method in ["chat.send", "workspace.create", "agents.list", "context.record", "dictation.start", "image.generate", "terminal.open",
                   "schedules.list", "briefing.get", "messages.send"] {
        #expect(await call(runtime, method).error?.code == .unknownMethod, "\(method) still answers")
    }
}
