import Foundation
import LimaStorage
import LimaProtocol
import Testing
@testable import LimaAgentSupervisor

private func trackingEvents(in events: [AgentStreamEvent]) -> [ProviderAgentEvent] {
    events.flatMap { event in
        if case .providerAgents(let batch) = event { return batch }
        return []
    }
}

@Test func codexProviderTrackingKeepsChildRelationshipsAfterParentCompletes() throws {
    var parser = AgentEventParser(provider: .codex)
    _ = parser.parse(line: #"{"type":"thread.started","thread_id":"root"}"#)
    let spawn = parser.parse(line: #"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"spawn_agent","sender_thread_id":"root","receiver_thread_ids":["first"],"agents_states":{"first":{"status":"running"}},"prompt":"Check the build"}}"#)
    let first = try #require(trackingEvents(in: spawn).first)
    #expect(first.agentID == "first" && first.parentID == nil && first.status == .working)
    #expect(first.objective == "Check the build")
    let nested = parser.parse(line: #"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"spawn_agent","sender_thread_id":"first","receiver_thread_ids":["nested"],"agents_states":{}}}"#)
    #expect(trackingEvents(in: nested).first?.parentID == "first")
    #expect(trackingEvents(in: parser.parse(line: #"{"type":"turn.completed"}"#)).isEmpty)

    var resumed = AgentEventParser(provider: .codex)
    _ = resumed.parse(line: #"{"type":"thread.started","thread_id":"root"}"#)
    let wait = resumed.parse(line: #"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"wait","sender_thread_id":"root","receiver_thread_ids":["nested"],"agents_states":{"nested":{"status":"completed","message":"Verified"}}}}"#)
    let update = try #require(trackingEvents(in: wait).first)
    #expect(update.agentID == "nested" && update.status == .completed && !update.discoversAgent)
    #expect(update.activity?.detail == "Verified")
}

@Test func codexAppServerProviderTrackingAttributesOnlyIdentifiedChildOperations() throws {
    var parser = AgentEventParser(provider: .codex)
    _ = parser.parse(line: #"{"method":"thread/started","params":{"thread":{"id":"root"}}}"#)
    let spawn = parser.parse(line: #"{"method":"item/completed","params":{"threadId":"root","item":{"type":"collabToolCall","tool":"spawnAgent","senderThreadId":"root","newThreadId":"child","agentStatus":"running"}}}"#)
    #expect(trackingEvents(in: spawn).first?.agentID == "child")
    let edit = parser.parse(line: #"{"method":"item/completed","params":{"threadId":"child","item":{"id":"edit","type":"fileChange","status":"completed","changes":[{"path":"src/main.swift"}]}}}"#)
    let activity = try #require(trackingEvents(in: edit).first?.activity)
    #expect(activity.kind == .file && activity.resources == ["src/main.swift"])
    let command = parser.parse(line: #"{"method":"item/completed","params":{"threadId":"root","item":{"id":"c","type":"commandExecution","command":"swift test"}}}"#)
    #expect(trackingEvents(in: command).isEmpty)
}

@Test func openCodeProviderTrackingDoesNotConflateTaskOutputWithAChildTranscript() throws {
    var parser = AgentEventParser(provider: .opencode)
    _ = parser.parse(line: #"{"type":"step_start","sessionID":"ses_root"}"#)
    let task = parser.parse(line: #"{"type":"tool_use","sessionID":"ses_root","part":{"id":"p1","tool":"task","state":{"status":"running","metadata":{"sessionId":"ses_child"},"input":{"description":"Research"}}}}"#)
    #expect(trackingEvents(in: task).first?.status == .working)
    let message = parser.parse(line: #"{"type":"text","sessionID":"ses_child","part":{"id":"p2","type":"text","text":"Child only"}}"#)
    #expect(message.count == 1 && trackingEvents(in: message).first?.activity?.detail == "Child only")
    let result = parser.parse(line: #"{"type":"tool_use","sessionID":"ses_root","part":{"id":"p1","tool":"task","state":{"status":"completed","metadata":{"sessionId":"ses_child"},"output":"Aggregate tool response"}}}"#)
    let agent = try #require(trackingEvents(in: result).first)
    #expect(agent.status == .completed && agent.activity == nil)
}

@Test func claudeProviderTrackingReadsHooksAndKeepsChatSeparate() async throws {
    let cli = try fakeCLI("claude", script: """
    cat >/dev/null
    printf '%s\n' '{"type":"system","subtype":"init","session_id":"S1"}'
    printf '%s' '{"hook_event_name":"SubagentStart","session_id":"S1","agent_id":"helper","agent_type":"Explore"}' > "$LIMA_PROVIDER_AGENT_EVENTS/input.1.json"
    printf '%s' '{"hook_event_name":"PostToolUse","session_id":"S1","agent_id":"helper","tool_use_id":"write","tool_name":"Write","tool_input":{"file_path":"fixture.txt"}}' > "$LIMA_PROVIDER_AGENT_EVENTS/input.2.json"
    printf '%s' '{"hook_event_name":"SubagentStop","session_id":"S1","agent_id":"helper","agent_type":"Explore","last_assistant_message":"Child result"}' > "$LIMA_PROVIDER_AGENT_EVENTS/input.3.json"
    printf '%s\n' '{"type":"result","subtype":"success","result":"Parent result"}'
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: nil)
    _ = try await service.send(conversation.id, text: "Run the fixture")
    #expect(try await waitIdle(service, conversation.id).messages.last?.text == "Parent result")
    for _ in 0..<100 {
        if await service.agentRegistry.list(chatID: conversation.id).first?.status == .completed { break }
        try await Task.sleep(for: .milliseconds(20))
    }
    let agents = await service.agentRegistry.list(chatID: conversation.id)
    let child = try #require(agents.first)
    #expect(agents.count == 1 && child.status == .completed)
    #expect(child.parentAgentID == conversation.id)
    #expect(child.activity.contains { $0.kind == .file && $0.resources == ["fixture.txt"] })
    #expect(child.activity.contains { $0.kind == .message && $0.detail == "Child result" })
}

@Test func providerTrackingPersistsAndReconcilesStableIdentities() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("lima-registry-\(UUID())")
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try EncryptedStore(directory: folder, keyProvider: FileKeyProvider(url: folder.appendingPathComponent("key")))
    let registry = try await UniversalAgentRegistry(store: store)
    let note = AgentActivity(id: "edit", kind: .tool, title: "Read")
    let start = ProviderAgentEvent(sessionID: "session", agentID: "child", status: .working, activity: note, discoversAgent: true)
    #expect(await registry.apply([start], chatID: "chat", workspaceID: "workspace", provider: .codex))
    #expect(!(await registry.apply([start], chatID: "chat", workspaceID: "workspace", provider: .codex)))
    _ = await registry.apply([start], chatID: "other-chat", workspaceID: "other", provider: .codex)
    let original = try #require(await registry.list(chatID: "chat").first)
    let restored = try await UniversalAgentRegistry(store: store)
    let disconnected = try #require(await restored.get(original.id))
    #expect(disconnected.status == .disconnected && disconnected.activity == [note])
    let resumed = ProviderAgentEvent(sessionID: "session", agentID: "child", status: .completed)
    #expect(await restored.apply([resumed], chatID: "chat", workspaceID: nil, provider: .codex))
    #expect(await restored.get(original.id)?.status == .completed)
    #expect(await restored.list().count == 2)
}

@Test func codexProviderTrackingInventoryKeepsOnlyVerifiedDescendants() {
    let rows: [LimaProtocol.JSONValue] = [
        .object(["id": .string("grandchild"), "parentThreadId": .string("child")]),
        .object(["id": .string("unrelated"), "parentThreadId": .string("unrelated-root")]),
        .object(["id": .string("child"), "parentThreadId": .string("root"), "agentNickname": .string("Map reviewer")]),
        .object(["id": .string("missing-parent")]),
    ]
    let events = CodexAgentInventory.descendants(rows, root: "root")
    #expect(events.map(\.agentID) == ["child", "grandchild"])
    #expect(events.first?.name == "Map reviewer")
    #expect(events.last?.parentID == "child")
}

@Test func openCodeProviderTrackingLogsUseExecutionResultsAndPermissionEvents() throws {
    let data = #"""
    data: {"id":"1","type":"session.execution.started","data":{"sessionID":"ses_child"}}
    data: {"id":"2","type":"session.text.ended","data":{"sessionID":"ses_child","text":"Reviewed the mock workspace."}}
    data: {"id":"3","type":"session.text.ended","data":{"sessionID":"ses_another","text":"Outside scope"}}
    data: {"id":"4","type":"permission.asked","data":{"sessionID":"ses_child"}}
    """#
    let active = OpenCodeAgentServer.logEvents(Data(data.utf8), root: "ses_root", child: "ses_child", active: true)
    #expect(active.compactMap(\.activity?.detail) == ["Reviewed the mock workspace."])
    #expect(active.last?.status == .attention)
    let finished = data + "\n" + #"{"id":"5","type":"session.execution.interrupted","data":{"sessionID":"ses_child"}}"#
    let settled = OpenCodeAgentServer.logEvents(Data(finished.utf8), root: "ses_root", child: "ses_child", active: false)
    #expect(settled.last?.status == .cancelled)
}

@Test func claudeProviderTrackingTranscriptsRejectOtherPathsAndExtractAssistantMessages() throws {
    let temp = FileManager.default.temporaryDirectory
        .appendingPathComponent("tracking-transcript-" + UUID().uuidString).resolvingSymlinksInPath()
    defer { try? FileManager.default.removeItem(at: temp) }
    let projects = temp.appendingPathComponent("projects")
    let project = projects.appendingPathComponent("project")
    let childDirectory = project.appendingPathComponent("parent/subagents")
    try FileManager.default.createDirectory(at: childDirectory, withIntermediateDirectories: true)
    let transcript = childDirectory.appendingPathComponent("agent-child.jsonl")
    let main = project.appendingPathComponent("parent.jsonl")
    let contents = #"""
    {"type":"assistant","uuid":"m1","message":{"content":[{"type":"thinking","text":"private reasoning"},{"type":"text","text":"Visible reply"}]}}
    {"type":"user","uuid":"m2","message":{"content":[{"type":"text","text":"User text"}]}}
    """#
    try contents.write(to: transcript, atomically: true, encoding: .utf8)
    let events = ClaudeAgentHooks.transcript(main: main.path, child: transcript.path, session: "parent", agent: "child", projects: projects)
    #expect(events.count == 1 && events.first?.activity?.detail == "Visible reply")
    #expect(ClaudeAgentHooks.transcript(main: main.path, child: transcript.path, session: "another", agent: "child", projects: projects).isEmpty)
    let outside = temp.appendingPathComponent("outside")
    try contents.write(to: outside, atomically: true, encoding: .utf8)
    try FileManager.default.removeItem(at: transcript)
    try FileManager.default.createSymbolicLink(at: transcript, withDestinationURL: outside)
    #expect(ClaudeAgentHooks.transcript(main: main.path, child: transcript.path, session: "parent", agent: "child", projects: projects).isEmpty)
}

@Test func providerTrackingRetainsUnattributedEventsWithoutInventingAnAgent() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("lima-agent-unknown-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try EncryptedStore(directory: folder, keyProvider: FileKeyProvider(url: folder.appendingPathComponent("key")))
    let registry = try await UniversalAgentRegistry(store: store)
    let event = ProviderAgentEvent(sessionID: "thread", agentID: "", activity: AgentActivity(id: "tool-1", kind: .tool, title: "Read"))
    #expect(await registry.apply([event, event], chatID: "chat", workspaceID: nil, provider: .codex))
    #expect(await registry.list().isEmpty)
    let reopened = try await UniversalAgentRegistry(store: store)
    let group = try #require(await reopened.unattributed().first)
    #expect(group.chatID == "chat" && group.sessionID == "thread" && group.activity.count == 1)
}
