import Foundation

public enum TrackedAgentStatus: String, Codable, Sendable {
    case discovered, queued, working, waiting, attention, paused, completed, failed, cancelled, disconnected

    var isTerminal: Bool { self == .completed || self == .failed || self == .cancelled }
}

public struct ProviderAgentEvent: Equatable, Sendable {
    public var sessionID: String
    public var agentID: String
    public var parentID: String?
    public var name: String?
    public var objective: String?
    public var status: TrackedAgentStatus?
    public var activity: AgentActivity?
    /// Only discovery events can create a record. Operations from unrecognized IDs stay unattributed.
    public var discoversAgent = false
}

public struct AgentActivity: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case message, tool, file }
    public var id: String
    public var kind: Kind
    public var title: String
    public var detail: String?
    public var resources: [String] = []
    public var timestamp: Double = Date().timeIntervalSince1970 * 1000
}

/// Translate only documented IDs and states. Provider process IDs and tool-call IDs never identify agents.
struct ProviderAgentEventParser: Sendable {
    let provider: CLIProvider
    private var rootSession: String?
    private var codexParents: [String: String] = [:]

    init(provider: CLIProvider) { self.provider = provider }

    mutating func parse(_ object: [String: Any]) -> [ProviderAgentEvent] {
        switch provider {
        case .claude: parseClaude(object)
        case .codex: parseCodex(object)
        case .opencode: parseOpenCode(object)
        }
    }

    private func parseClaude(_ object: [String: Any]) -> [ProviderAgentEvent] {
        guard let hook = object["hook_event_name"] as? String,
              let session = object["session_id"] as? String else { return [] }
        let id = object["agent_id"] as? String ?? ""
        switch hook {
        case "SessionStart", "SessionEnd", "TaskCreated", "TaskCompleted", "TeammateIdle":
            let taskID = object["task_id"] as? String ?? ""
            let teammate = object["teammate_name"] as? String
            let title = switch hook {
            case "SessionStart": "Claude session started"
            case "SessionEnd": "Claude session ended"
            case "TaskCreated": "Task created"
            case "TaskCompleted": "Task completed"
            default: "Teammate idle"
            }
            let eventID = object["event_id"] as? String ?? UUID().uuidString
            let activity = AgentActivity(id: hook + ":" + (taskID.isEmpty ? eventID : taskID), kind: .tool, title: title,
                detail: object["task_subject"] as? String ?? teammate)
            let discovered = hook == "TeammateIdle" && !id.isEmpty && teammate != nil
            return [ProviderAgentEvent(sessionID: session, agentID: id, parentID: object["parent_agent_id"] as? String,
                name: teammate, status: discovered ? .waiting : nil, activity: activity, discoversAgent: discovered)]
        case "SubagentStart", "SubagentStop":
            guard !id.isEmpty else { return [] }
            let stopped = hook == "SubagentStop"
            let message = (object["last_assistant_message"] as? String).flatMap { text in
                text.isEmpty ? nil : AgentActivity(id: "stop:" + text, kind: .message, title: "Final response", detail: text)
            }
            return [ProviderAgentEvent(sessionID: session, agentID: id, parentID: object["parent_agent_id"] as? String,
                                       name: object["agent_type"] as? String, status: stopped ? .completed : .working,
                                       activity: message, discoversAgent: true)]
        case "PreToolUse", "PostToolUse", "PostToolUseFailure":
            guard let call = object["tool_use_id"] as? String, let tool = object["tool_name"] as? String else { return [] }
            let path = (object["tool_input"] as? [String: Any])?["file_path"] as? String
            let modified = hook == "PostToolUse" && ["Edit", "MultiEdit", "Write", "NotebookEdit"].contains(tool)
            let outcome = hook == "PreToolUse" ? "Started" : hook == "PostToolUse" ? "Completed" : "Failed"
            let operation = AgentActivity(id: hook + ":" + call, kind: modified ? .file : .tool,
                                          title: tool, detail: outcome, resources: path.map { [$0] } ?? [])
            return [ProviderAgentEvent(sessionID: session, agentID: id, status: hook == "PreToolUse" && !id.isEmpty ? .working : nil,
                                       activity: operation)]
        default:
            return []
        }
    }

    private mutating func parseCodex(_ object: [String: Any]) -> [ProviderAgentEvent] {
        let appServer = object["method"] != nil
        let type = (object["method"] ?? object["type"]) as? String
        let payload = appServer ? object["params"] as? [String: Any] ?? [:] : object
        if type == "thread.started" {
            rootSession = payload["thread_id"] as? String
        } else if type == "thread/started", rootSession == nil {
            rootSession = (payload["thread"] as? [String: Any])?["id"] as? String
        }
        guard let session = rootSession else { return [] }
        let item = payload["item"] as? [String: Any] ?? [:]
        let itemType = item["type"] as? String
        if ["collab_tool_call", "collab_agent_tool_call", "collabToolCall", "collabAgentToolCall"].contains(itemType ?? "") {
            let sender = (item["sender_thread_id"] ?? item["senderThreadId"] ?? payload["threadId"]) as? String ?? session
            let tool = item["tool"] as? String
            let children = (item["receiver_thread_ids"] ?? item["receiverThreadIds"]) as? [String] ?? []
            let states = (item["agents_states"] ?? item["agentsStates"]) as? [String: [String: Any]] ?? [:]
            let created = (item["newThreadId"] ?? item["new_thread_id"]) as? String
            let receiver = item["receiverThreadId"] as? String
            let spawn = tool == "spawn_agent" || tool == "spawnAgent"
            let ids = Set(children + Array(states.keys) + [created, receiver].compactMap { $0 })
            return ids.sorted().compactMap { id in
                guard id != session, id != sender, !id.isEmpty else { return nil }
                if spawn || created == id { codexParents[id] = sender }
                let parent = codexParents[id]
                let state = (states[id]?["status"] ?? item["agentStatus"]) as? String
                let result = states[id]?["message"] as? String
                let activity = result.map { AgentActivity(id: "result:" + $0, kind: .message, title: "Agent response", detail: $0) }
                let status = Self.codexStatus(state) ?? ((spawn || created == id) ? .discovered : nil)
                return ProviderAgentEvent(sessionID: session, agentID: id, parentID: parent == session ? nil : parent,
                                          name: item["agent_nickname"] as? String,
                                          objective: spawn ? item["prompt"] as? String : nil, status: status,
                                          activity: activity, discoversAgent: spawn || created == id)
            }
        }
        let thread = payload["threadId"] as? String
        if type == "turn/started" || type == "turn/completed" {
            guard let thread, thread != session else { return [] }
            let turn = payload["turn"] as? [String: Any]
            return [ProviderAgentEvent(sessionID: session, agentID: thread,
                                       status: type == "turn/started" ? .working : Self.codexStatus(turn?["status"] as? String))]
        }
        guard type == "item/completed", let id = item["id"] as? String, let itemType else { return [] }
        let files = (item["changes"] as? [[String: Any]])?.compactMap { $0["path"] as? String } ?? []
        let kind: AgentActivity.Kind = itemType == "agentMessage" ? .message : itemType == "fileChange" && item["status"] as? String == "completed" ? .file : .tool
        guard ["agentMessage", "fileChange", "commandExecution", "mcpToolCall", "dynamicToolCall"].contains(itemType) else { return [] }
        let detail = (item["text"] ?? item["command"] ?? item["status"]) as? String
        guard thread != session else { return [] }
        return [ProviderAgentEvent(sessionID: session, agentID: thread ?? "",
                                   activity: AgentActivity(id: id, kind: kind, title: itemType, detail: detail, resources: files))]
    }

    private static func codexStatus(_ value: String?) -> TrackedAgentStatus? {
        switch value {
        case "pendingInit", "pending_init", "queued": .queued
        case "running", "inProgress", "in_progress": .working
        case "completed": .completed
        case "errored", "failed": .failed
        case "shutdown", "interrupted", "cancelled", "canceled": .cancelled
        case "notFound", "not_found": .disconnected
        default: nil
        }
    }

    private mutating func parseOpenCode(_ object: [String: Any]) -> [ProviderAgentEvent] {
        guard let session = object["sessionID"] as? String else { return [] }
        if rootSession == nil { rootSession = session }
        guard let rootSession, let part = object["part"] as? [String: Any] else { return [] }
        if part["tool"] as? String == "task",
           let state = part["state"] as? [String: Any],
           let metadata = state["metadata"] as? [String: Any],
           let child = (metadata["sessionId"] ?? metadata["sessionID"]) as? String, child != rootSession, child != session {
            let input = state["input"] as? [String: Any]
            let status: TrackedAgentStatus
            switch state["status"] as? String {
            case "running": status = .working
            case "completed": status = .completed
            case "error": status = .failed
            default: status = .discovered
            }
            // The task tool's aggregate output is not an individual child transcript.
            return [ProviderAgentEvent(sessionID: rootSession, agentID: child, parentID: session == rootSession ? nil : session,
                                       name: input?["description"] as? String, objective: input?["prompt"] as? String,
                                       status: status, discoversAgent: true)]
        }
        guard session != rootSession, let id = part["id"] as? String,
              part["type"] as? String == "text", let text = part["text"] as? String else { return [] }
        return [ProviderAgentEvent(sessionID: rootSession, agentID: session,
                                   activity: AgentActivity(id: id, kind: .message, title: "Agent response", detail: text))]
    }
}
