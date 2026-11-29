import Foundation
import LimaAgentSupervisor
import LimaProtocol

private struct AgentIndexRow: Encodable {
    var id: String
    var rootChatID: String
    var parentAgentID: String?
    var workspaceID: String?
    var workspaceName: String?
    var name: String
    var chatTitle: String
    var provider: CLIProvider
    var origin: String
    var status: TrackedAgentStatus
    var tracking: String
    var executionMode: String
    var lastActivityAt: Double
}

private struct AgentTimelineRow: Encodable {
    var id: String
    var agentID: String
    var agentName: String
    var chatID: String?
    var sessionID: String?
    var timestamp: Double
    var kind: String
    var title: String
    var detail: String?
}

extension Runtime {
    func monitorExecutionProcesses() {
        Task { [weak self] in
            while !Task.isCancelled {
                guard let delay = await self?.refreshExecutionProcesses() else { return }
                try? await Task.sleep(for: .seconds(delay))
            }
        }
    }

    func sampleExecutionProcesses() async {
        await executionProcesses.refresh(await conversations.activeProcessRoots())
    }

    private func refreshExecutionProcesses() async -> Int {
        await sampleExecutionProcesses()
        return await executionProcesses.hasProcesses ? 2 : 10
    }

    func registerAgentTracking() {
        register("agents.list") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Agent tracking is available in Lima's interface.") }
            return try JSONValue.from(await self.agentIndex(chatID: params.optionalString("chatID"),
                                                          providerOnly: params?["providerOnly"]?.boolValue == true))
        }
        register("agents.activity") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Agent activity is available in Lima's interface.") }
            let limit = params.limit("limit", default: 200, maximum: 600)
            let provider = await self.conversations.agentRegistry.list()
            let native = await self.attributeProviderCheckpoints(self.journal.list(limit: limit))
            let nativeRows = native.map { action in
                AgentTimelineRow(id: action.id, agentID: action.agent, agentName: action.agentName,
                    timestamp: action.at, kind: action.kind, title: action.summary, detail: action.result)
            }
            let providerRows = provider.flatMap { agent in
                agent.activity.map { event in
                    AgentTimelineRow(id: agent.id + ":" + event.id, agentID: agent.id, agentName: agent.name,
                        chatID: agent.rootChatID, sessionID: agent.providerSessionID, timestamp: event.timestamp,
                        kind: event.kind.rawValue, title: event.title, detail: event.kind == .message ? nil : event.detail)
                }
            }
            let unknown = await self.conversations.agentRegistry.unattributed().flatMap { group in
                group.activity.map { event in
                    AgentTimelineRow(id: group.id + ":" + event.id, agentID: group.id,
                        agentName: "Unattributed provider activity", chatID: group.chatID, sessionID: group.sessionID,
                        timestamp: event.timestamp, kind: event.kind.rawValue, title: event.title,
                        detail: event.kind == .message ? nil : event.detail)
                }
            }
            return try JSONValue.from(Array((nativeRows + providerRows + unknown).sorted { $0.timestamp > $1.timestamp }.prefix(limit)))
        }
        register("agents.processes") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Process details are available in Lima's interface.") }
            let chatID = try params.string("chatID")
            _ = try await self.conversations.get(chatID)
            await self.executionProcesses.refresh(await self.conversations.activeProcessRoots())
            return try JSONValue.from(await self.executionProcesses.processes(chatID: chatID))
        }
        register("agents.detail") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Agent details are available in Lima's interface.") }
            let id = try params.string("id")
            guard let agent = await self.conversations.agentRegistry.get(id) else {
                throw BridgeError(.badRequest, "This provider agent is no longer available.")
            }
            let parent = try await self.conversations.get(agent.rootChatID)
            let running = await self.conversations.isObserving(chatID: parent.id, provider: agent.provider, sessionID: agent.providerSessionID)
            let canStopChild = await self.conversations.canInterruptProviderAgent(agent) &&
                [.working, .attention, .waiting].contains(agent.status)
            let capabilities: [String: JSONValue] = [
                "observeLifecycle": .bool(true),
                "observeMessages": .bool(agent.activity.contains { $0.kind == .message }),
                "observeTools": .bool(agent.activity.contains { $0.kind == .tool }),
                "observeFileChanges": .bool(agent.activity.contains { $0.kind == .file }),
                "sendInstructions": .bool(false), "pause": .bool(false), "cancel": .bool(canStopChild), "resume": .bool(false)
            ]
            return .object(["agent": try JSONValue.from(agent), "chatTitle": .string(parent.title),
                            "capabilities": .object(capabilities),
                            "canStopParent": .bool(running && Self.interruptibleAgentStatus.contains(agent.status))])
        }
        register("agents.refresh") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Agent tracking is available in Lima's interface.") }
            let id = try params.string("id")
            guard let agent = await self.conversations.agentRegistry.get(id) else {
                throw BridgeError(.badRequest, "This provider agent is no longer available.")
            }
            await self.conversations.refreshAgentInventory(agent.rootChatID)
            return .null
        }
        register("agents.stopChild") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only the user can stop this agent.") }
            let id = try params.string("id")
            guard let agent = await self.conversations.agentRegistry.get(id),
                  [.working, .waiting, .attention].contains(agent.status),
                  await self.conversations.interruptProviderAgent(agent) else {
                throw BridgeError(.badRequest, "The child session is no longer running on Lima's provider server.")
            }
            return .null
        }
        register("agents.stopParent") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only the user can stop this run.") }
            let id = try params.string("id")
            guard let agent = await self.conversations.agentRegistry.get(id),
                  Self.interruptibleAgentStatus.contains(agent.status),
                  await self.conversations.stopObservedRun(chatID: agent.rootChatID, provider: agent.provider, sessionID: agent.providerSessionID) else {
                throw BridgeError(.badRequest, "The originating run is no longer active.")
            }
            if let workspaceID = agent.workspaceID { await self.workspacePrompts.clear(self, workspace: workspaceID) }
            return .null
        }
    }

    private static let interruptibleAgentStatus: Set<TrackedAgentStatus> = [.working, .queued, .attention, .discovered]

    private func agentIndex(chatID: String?, providerOnly: Bool) async -> [AgentIndexRow] {
        let chats = await conversations.list()
        let byChat = Dictionary(uniqueKeysWithValues: chats.map { ($0.id, $0) })
        let workspaces = Dictionary(uniqueKeysWithValues: await workspaces.list().map { ($0.id, $0) })
        let children = await conversations.agentRegistry.list(chatID: chatID)
        let helpersInherit = await autonomySettings().helpers
        func executionMode(for chat: ConversationSummary) -> String {
            if chat.autonomous == true { return "autonomous" }
            guard helpersInherit else { return "standard" }
            var parentID = chat.workspaceID.flatMap { workspaces[$0]?.parentID }
            for _ in 0..<3 {
                guard let id = parentID, let workspace = workspaces[id] else { break }
                if let parentChat = workspace.conversationID, byChat[parentChat]?.autonomous == true { return "autonomous" }
                parentID = workspace.parentID
            }
            return "standard"
        }
        func chain(for chat: ConversationSummary) -> (root: String, parent: String?) {
            var parentID = chat.workspaceID.flatMap { workspaces[$0]?.parentID }
            let parent = parentID.flatMap { workspaces[$0]?.conversationID }
            var root = chat.id
            var seen = Set<String>()
            while let id = parentID, seen.insert(id).inserted, let workspace = workspaces[id] {
                root = workspace.conversationID ?? root
                parentID = workspace.parentID
            }
            return (root, parent)
        }
        var rows: [AgentIndexRow] = children.compactMap { child in
            guard let chat = byChat[child.rootChatID] else { return nil }
            return AgentIndexRow(id: child.id, rootChatID: child.rootChatID, parentAgentID: child.parentAgentID,
                workspaceID: child.workspaceID, workspaceName: child.workspaceID.flatMap { workspaces[$0]?.name },
                name: child.name, chatTitle: chat.title, provider: child.provider, origin: "provider", status: child.status,
                tracking: "partial", executionMode: executionMode(for: chat),
                lastActivityAt: child.lastActivityAt)
        }
        if !providerOnly {
            for chat in chats where chatID == nil || chat.id == chatID {
                let hierarchy = chain(for: chat)
                let workspace = chat.workspaceID.flatMap { workspaces[$0] }
                let task = if let workspace { await orchestrator.activeTask(forWorkspace: workspace.id) } else { nil as OrchestratedTask? }
                let status: TrackedAgentStatus
                switch task?.state {
                case .blocked: status = .attention
                case .waiting: status = .waiting
                case .queued, .accepted, .planned: status = .queued
                case .paused: status = .paused
                case .running, .verifying: status = .working
                default:
                    if chat.running || chat.lastStatus == .streaming { status = .working }
                    else if chat.lastErrorKind == .cancelled { status = .cancelled }
                    else if chat.lastStatus == .failed { status = .failed }
                    else { status = chat.lastStatus == .complete ? .completed : .discovered }
                }
                rows.append(AgentIndexRow(id: chat.id, rootChatID: hierarchy.root, parentAgentID: hierarchy.parent,
                    workspaceID: chat.workspaceID, workspaceName: workspace?.name, name: workspace?.name ?? chat.title,
                    chatTitle: chat.title, provider: chat.provider, origin: "lima", status: status, tracking: "full",
                    executionMode: executionMode(for: chat), lastActivityAt: chat.updatedAt))
            }
        }
        return rows.sorted { ($0.lastActivityAt, $0.id) > ($1.lastActivityAt, $1.id) }
    }

    func attributeProviderCheckpoints(_ actions: [JournalAction]) async -> [JournalAction] {
        guard actions.contains(where: { $0.providerCheckpoint != nil }) else { return actions }
        let agents = await conversations.agentRegistry.list().filter { $0.provider == .claude }
        return actions.map { action in
            guard let checkpoint = action.providerCheckpoint, let observed = agents.first(where: {
                $0.rootChatID == checkpoint.chatID && $0.providerSessionID == checkpoint.sessionID && $0.providerAgentID == checkpoint.agentID
            }) else { return action }
            var attributed = action
            attributed.agent = observed.id
            attributed.agentName = observed.name
            return attributed
        }
    }

    func observedProviderChanges(taskID: String?, checkpoints: [JournalAction] = []) async -> [JournalAction] {
        let agents = await conversations.agentRegistry.list()
        let workspaces = Dictionary(uniqueKeysWithValues: await workspaces.list().map { ($0.id, $0) })
        return agents.flatMap { agent -> [JournalAction] in
            let workspace = agent.workspaceID.flatMap { workspaces[$0] }
            let scope = workspace?.parentID ?? agent.workspaceID ?? agent.rootChatID
            guard taskID == nil || taskID == scope else { return [] }
            return agent.activity.filter { $0.kind == .file }.flatMap { event in
                event.resources.compactMap { path in
                    if agent.provider == .claude, event.id.hasPrefix("PostToolUse:"),
                       let workspace, checkpoints.contains(where: { entry in
                           guard let step = entry.providerCheckpoint else { return false }
                           let location = URL(fileURLWithPath: path.hasPrefix("/") ? path : workspace.directory + "/" + path)
                           return step.chatID == agent.rootChatID && step.sessionID == agent.providerSessionID &&
                               step.agentID == agent.providerAgentID && event.id == "PostToolUse:" + step.toolID &&
                               location.standardizedFileURL.resolvingSymlinksInPath().path == entry.resource.id
                       }) { return nil }
                    return JournalAction(id: "observed:" + ActivityJournal.hash(agent.id + "\n" + event.id + "\n" + path),
                        at: event.timestamp, taskId: scope, agent: agent.id, agentName: agent.name,
                        kind: "file.change", summary: event.title, resource: .init(type: "file", id: path, title: path),
                        result: "Observed from provider. No recovery snapshot is available.", reversibility: .irreversible)
                }
            }
        }
    }
}
