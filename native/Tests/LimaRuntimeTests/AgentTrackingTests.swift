import Foundation
import Testing
@testable import LimaAgentSupervisor
import LimaProtocol
@testable import LimaRuntime

@Test func providerTrackingAppearsInTheBrowserIndexActivityAndRewind() async throws {
    let (runtime, directory) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: directory) }
    let workspace = try #require(await call(runtime, "workspace.create", ["name": .string("Tracking fixture")]).result)
    let workspaceID = try #require(workspace["id"]?.stringValue)
    let chatID = try #require(workspace["conversationID"]?.stringValue)
    let event = ProviderAgentEvent(sessionID: "session", agentID: "child", name: "Reviewer", status: .completed,
        activity: AgentActivity(id: "write", kind: .file, title: "Write", resources: ["src/example.swift"]),
        discoversAgent: true)
    let registry = await runtime.conversations.agentRegistry
    #expect(await registry.apply([event], chatID: chatID, workspaceID: workspaceID, provider: .claude))

    let index = try #require(await call(runtime, "agents.list", ["chatID": .string(chatID)]).result?.arrayValue)
    #expect(index.contains { $0["id"]?.stringValue == chatID && $0["origin"]?.stringValue == "lima" })
    let child = try #require(index.first { $0["origin"]?.stringValue == "provider" })
    let childID = try #require(child["id"]?.stringValue)
    #expect(child["parentAgentID"]?.stringValue == chatID && child["status"]?.stringValue == "completed")
    let detail = try #require(await call(runtime, "agents.detail", ["id": .string(childID)]).result)
    #expect(detail["capabilities"]?["cancel"]?.boolValue == false && detail["canStopParent"]?.boolValue == false)
    #expect(await call(runtime, "agents.detail", ["id": .string(childID)], origin: .mcp, workspace: workspaceID).error?.code == .notAuthorized)
    let activity = try #require(await call(runtime, "agents.activity").result?.arrayValue)
    #expect(activity.contains { $0["agentID"]?.stringValue == childID && $0["chatID"]?.stringValue == chatID })
    let actions = try #require(await call(runtime, "journal.list", ["agentID": .string(childID)]).result?.arrayValue)
    let change = try #require(actions.first)
    #expect(actions.count == 1 && change["reversibility"]?.stringValue == "irreversible")
    let changeID = try #require(change["id"]?.stringValue)
    let inspection = try #require(await call(runtime, "journal.inspect", ["id": .string(changeID)]).result)
    #expect(inspection["before"] == .null && inspection["current"] == .null)
}

@Test func providerTrackingProcessInventoryReconcilesDetachedIdentities() async throws {
    let (runtime, folder) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: folder) }
    let ledger = ExecutionProcessLedger(store: runtime.store)
    await ledger.refresh(["chat": [getpid()]])
    let active = try #require(await ledger.processes(chatID: "chat").first(where: { $0.pid == getpid() }))
    #expect(active.type == "Provider")
    let reopened = ExecutionProcessLedger(store: runtime.store)
    await reopened.refresh([:])
    let detached = try #require(await reopened.processes(chatID: "chat").first(where: { $0.pid == getpid() }))
    #expect(detached.identity == active.identity)
    #expect(detached.type == "Detached supporting process")
}

@Test func providerTrackingRewindMatchesTheExactClaudeToolCall() async throws {
    let (runtime, directory) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: directory) }
    let workspace = try #require(await call(runtime, "workspace.create", ["name": .string("Checkpoint fixture"), "provider": .string("claude")]).result)
    let workspaceID = try #require(workspace["id"]?.stringValue)
    let chatID = try #require(workspace["conversationID"]?.stringValue)
    let path = try #require(workspace["directory"]?.stringValue)
    let file = URL(fileURLWithPath: path).appendingPathComponent("page.txt")
    try "before".write(to: file, atomically: true, encoding: .utf8)
    let registry = await runtime.conversations.agentRegistry
    let start = ProviderAgentEvent(sessionID: "session", agentID: "worker", name: "Reviewer", status: .working, discoversAgent: true)
    _ = await registry.apply([start], chatID: chatID, workspaceID: workspaceID, provider: .claude)
    let child = try #require(await registry.list(chatID: chatID).first)
    var fields: [String: JSONValue] = [
        "step": .string("file"), "path": .string("page.txt"), "phase": .string("before"),
        "session_id": .string("session"), "agent_id": .string("worker"), "tool_use_id": .string("tool-1"),
    ]
    #expect(await call(runtime, "journal.agentStep", fields, origin: .mcp, workspace: workspaceID).error == nil)
    try "after".write(to: file, atomically: true, encoding: .utf8)
    fields["phase"] = .string("after")
    fields["tool_use_id"] = .string("wrong")
    _ = await call(runtime, "journal.agentStep", fields, origin: .mcp, workspace: workspaceID)
    #expect(await runtime.journal.list().first?.afterHash == nil)
    fields["tool_use_id"] = .string("tool-1")
    _ = await call(runtime, "journal.agentStep", fields, origin: .mcp, workspace: workspaceID)
    let observed = ProviderAgentEvent(sessionID: "session", agentID: "worker",
        activity: AgentActivity(id: "PostToolUse:tool-1", kind: .file, title: "Edit", resources: ["page.txt"]))
    _ = await registry.apply([observed], chatID: chatID, workspaceID: workspaceID, provider: .claude)
    let actions = try #require(await call(runtime, "journal.list", ["agentID": .string(child.id)]).result?.arrayValue)
    #expect(actions.count == 1 && actions.first?["reversibility"]?.stringValue == "reversible")
    let id = try #require(actions.first?["id"]?.stringValue)
    let inspection = try #require(await call(runtime, "journal.inspect", ["id": .string(id)]).result)
    #expect(inspection["before"]?.stringValue == "before")
}
