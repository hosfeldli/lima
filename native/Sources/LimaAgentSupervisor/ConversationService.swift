import Foundation
import LimaStorage

public struct ChatMessage: Codable, Equatable, Sendable {
    public enum Role: String, Codable, Sendable { case user, assistant }
    public enum Status: String, Codable, Sendable { case complete, streaming, failed, queued }

    public var id: String
    public var role: Role
    public var text: String
    public var createdAt: Double
    public var status: Status
    public var error: AgentFailure?
    public var tools: [String]
    public var progress: AgentProgress? = nil
    /// A short note shown above the reply, e.g. that Lima switched providers.
    public var notice: String? = nil
    /// The reply's tool steps with what they changed: one per `tools` entry.
    public var steps: [ChatStep]? = nil
    /// Files the user attached to this message.
    public var attachments: [ChatAttachment]? = nil
    public var provider: CLIProvider? = nil
    public var model: String? = nil
    public var effort: String? = nil
    public var reportedModel: String? = nil
    var recovered: Bool? = nil
    /// Files this reply changed outside the chat's working folder.
    public var outside: [String]? = nil
    /// Out of usage or credit: when Lima retries this reply by itself (ms
    /// since 1970), and how many automatic retries came before it.
    public var retryAt: Double? = nil
    public var autoRetries: Int? = nil
}

/// How far one run may go before Lima stops it and says so.
public struct RunLimits: Codable, Equatable, Sendable {
    public var maxSteps: Int
    public var maxMinutes: Int
    public init(maxSteps: Int = 250, maxMinutes: Int = 45) {
        self.maxSteps = min(max(maxSteps, 10), 2000)
        self.maxMinutes = min(max(maxMinutes, 2), 600)
    }
}

/// Paths a reply's edit tools touched that lie outside `folder`.
public func changesOutside(_ tools: [String], folder: String) -> [String] {
    let editing = ["edit", "write", "multiedit", "notebookedit", "apply_patch", "file_change", "patch", "create", "delete", "move", "rename"]
    let root = URL(fileURLWithPath: folder).standardizedFileURL.path
    var found: [String] = []
    for entry in tools {
        let name = entry.split(separator: ":", maxSplits: 1).first.map { $0.lowercased().trimmingCharacters(in: .whitespaces) } ?? ""
        guard editing.contains(where: { name.hasSuffix($0) }) else { continue }
        for match in entry.matches(of: /(?:^|[\s"'(])((?:\/|~\/)[^\s"'),]+)/) {
            var path = String(match.1)
            if path.hasPrefix("~/") { path = NSHomeDirectory() + path.dropFirst(1) }
            let clean = URL(fileURLWithPath: path).standardizedFileURL.path
            if clean != root, !clean.hasPrefix(root + "/"), !clean.hasPrefix("/tmp/"), !clean.hasPrefix("/private/tmp/"), !found.contains(clean) {
                found.append(clean)
            }
        }
    }
    return Array(found.prefix(20))
}

/// One tool call in a reply, with lines it added/removed and images it saw.
public struct ChatStep: Codable, Equatable, Sendable {
    public var tool: String
    public var added: Int? = nil
    public var removed: Int? = nil
    /// Media IDs, read with `media(_:id:)`.
    public var images: [String]? = nil
}

/// A file the user dropped or pasted into the composer.
public struct ChatAttachment: Codable, Equatable, Sendable {
    public var name: String
    public var path: String
    public var size: Int
    public var type: String

    public init(name: String, path: String, size: Int, type: String) {
        self.name = name; self.path = path; self.size = size; self.type = type
    }
}

public struct Conversation: Codable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var provider: CLIProvider
    public var model: String?
    public var cliSessionID: String?
    public var workingDirectory: String
    public var messages: [ChatMessage]
    public var createdAt: Double
    public var updatedAt: Double
    /// Set for a workspace's agent conversation.
    public var workspaceID: String?
    public var mascot: ChatMascot? = nil
    /// Reasoning effort for this chat's turns (low, medium, high; nil = CLI default).
    public var effort: String? = nil
    var inheritedContext: String? = nil
    /// A Companion request thread: lives in the Companion window only.
    public var companion: Bool? = nil
    /// Orchestrator tasks this Companion thread handed off.
    public var taskIDs: [String]? = nil
    /// Autonomous mode: standing authorization for this chat, set only by
    /// the user (Lima enforces it; the agent can't change it).
    public var autonomous: Bool? = nil
    public var autonomousSince: Double? = nil
}

public enum ChatMascot: String, Codable, Sendable {
    case classic, builder, explorer, artist, analyst, chef, traveler

    public static func suggested(for text: String) -> Self {
        let words = Set(text.lowercased().split { !$0.isLetter }.map(String.init))
        if !words.isDisjoint(with: ["recipe", "recipes", "cook", "cooking", "bake", "baking", "meal", "ingredients"]) { return .chef }
        if !words.isDisjoint(with: ["travel", "trip", "itinerary", "flight", "flights", "vacation", "hotel", "hotels"]) { return .traveler }
        if !words.isDisjoint(with: ["research", "sources", "compare", "investigate", "browse"]) { return .explorer }
        if !words.isDisjoint(with: ["chart", "data", "analyze", "report", "statistics"]) { return .analyst }
        if !words.isDisjoint(with: ["design", "art", "draw", "write", "story"]) { return .artist }
        if !words.isDisjoint(with: ["build", "code", "fix", "debug", "terminal", "test"]) { return .builder }
        return .classic
    }
}

public struct ConversationSummary: Codable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var provider: CLIProvider
    public var updatedAt: Double
    public var running: Bool
    public var workspaceID: String?
    public var lastStatus: ChatMessage.Status?
    public var lastMessageID: String? = nil
    public var lastCreatedAt: Double? = nil
    public var lastErrorKind: AgentFailureKind?
    public var lastProgress: AgentProgress?
    public var mascot: ChatMascot? = nil
    public var companion: Bool? = nil
    public var taskIDs: [String]? = nil
    public var createdAt: Double? = nil
    public var autonomous: Bool? = nil
    /// Companion threads: the latest reply, shortened, for the chat list.
    public var preview: String? = nil
    public var lastResult: String? = nil
}

public enum ConversationEvent: Sendable {
    case updated(Conversation)
    case delta(conversationID: String, messageID: String, text: String)
}

public enum ConversationError: Error, CustomStringConvertible {
    case notFound(String)
    case messageNotFound(String)
    case notEditable(String)

    public var description: String {
        switch self {
        case .notFound(let id): "conversation \(id) not found"
        case .messageNotFound(let id): "message \(id) not found"
        case .notEditable(let reason): reason
        }
    }
}

/// Persistent, encrypted AI conversations over the CLI adapters.
///
/// A CLI failure becomes an error on the affected assistant message only;
/// the conversation, drafts and earlier messages stay intact and the turn
/// can be retried or edited (spec v1 §3.5, v2 §5.5). A message sent while a
/// turn is running is queued (runs next, in order) unless it's sent to
/// interrupt: then the running reply stops, keeps what it wrote, and the new
/// message runs at once, ahead of anything still queued.
public actor ConversationService {
    /// How a message sent during a reply is handled.
    public enum SendMode: String, Sendable { case queue, interrupt }

    public static let collection = "conversations"

    private let store: EncryptedStore
    private let discovery: CLIDiscovery
    private var conversations: [String: Conversation] = [:]
    private var running: [String: AgentRun] = [:]
    private var queues: [String: [String]] = [:] // conversationID → queued user message IDs
    private var activeReply: [String: String] = [:] // conversationID → the reply the running CLI writes to
    private let emit: @Sendable (ConversationEvent) -> Void
    /// Where tool images are kept, per conversation (set by the runtime).
    private var mediaDirectory: URL?
    public func setMediaDirectory(_ url: URL) { mediaDirectory = url }
    /// Supplies per-conversation CLI extras (workspace MCP config, preamble).
    public typealias RunConfigurator = @Sendable (Conversation) async -> (arguments: [String], environment: [String: String], preamble: String?, sandbox: AgentSandbox?)
    private var configurator: RunConfigurator?
    /// Picks the provider to continue with when one hits its usage limit:
    /// given the provider that failed and those already tried this turn,
    /// returns a ready provider, or nil to surface the failure as usual.
    public typealias Failover = @Sendable (_ failed: CLIProvider, _ tried: Set<CLIProvider>) async -> CLIProvider?
    private var failover: Failover?
    private var tried: [String: Set<CLIProvider>] = [:] // conversationID → providers that hit a limit this turn
    /// How long to wait before the nth automatic retry when the provider
    /// didn't say when its limit resets (seconds): 15 min, doubling to 2 h.
    private var autoRetryDelay: @Sendable (Int) -> Double = { attempt in min(900 * pow(2, Double(attempt)), 7200) }
    public static let maxAutoRetries = 12
    public func setAutoRetryDelay(_ delay: @escaping @Sendable (Int) -> Double) { autoRetryDelay = delay }

    public private(set) var limits = RunLimits()
    public func setLimits(_ limits: RunLimits) { self.limits = limits }

    /// Stops a run that reached a limit; the reply keeps its work and says why.
    private func stopForLimit(_ id: String, replyID: String, reason: String) async {
        guard activeReply[id] == replyID, let run = running[id],
              let reply = conversations[id]?.messages.first(where: { $0.id == replyID }) else { return }
        activeReply[id] = nil
        run.cancel()
        let note = "\n\n_Lima stopped this run: \(reason) Send “continue” to keep going, or raise the limit in Settings → AI providers._"
        try? await finishTurn(id, replyID: replyID, result: .completed(text: reply.text + note))
    }

    public func setRunConfigurator(_ configurator: @escaping RunConfigurator) { self.configurator = configurator }
    public func setFailover(_ failover: Failover?) { self.failover = failover }

    public init(store: EncryptedStore, discovery: CLIDiscovery = CLIDiscovery(), emit: @escaping @Sendable (ConversationEvent) -> Void) async throws {
        self.store = store
        self.discovery = discovery
        self.emit = emit
        for var conversation in try await store.all(Conversation.self, collection: Self.collection) {
            // A runtime restart interrupts streaming turns; surface that as a
            // recoverable failure instead of a message stuck "streaming".
            for index in conversation.messages.indices where conversation.messages[index].status == .streaming {
                conversation.messages[index].status = .failed
                conversation.messages[index].error = AgentFailure(.processCrashed, "Interrupted when Lima's runtime restarted. Retry to continue.")
            }
            conversations[conversation.id] = conversation
        }
        // Replies waiting out a usage limit keep their retry across restarts.
        let waiting = conversations.values.flatMap { conversation in
            conversation.messages.compactMap { message in message.retryAt.map { (conversation.id, message.id, $0) } }
        }
        if !waiting.isEmpty { Task { for (id, reply, at) in waiting { await self.scheduleAutoRetry(id, replyID: reply, at: at) } } }
    }

    public func list() -> [ConversationSummary] {
        conversations.values.sorted { $0.updatedAt > $1.updatedAt }.map { conversation in
            let reply = conversation.messages.last { $0.role == .assistant }
            let settled = conversation.messages.last { $0.role == .assistant && $0.status == .complete }
            return ConversationSummary(id: conversation.id, title: conversation.title, provider: conversation.provider,
                updatedAt: conversation.updatedAt, running: running[conversation.id] != nil, workspaceID: conversation.workspaceID,
                lastStatus: reply?.status, lastMessageID: reply?.id, lastCreatedAt: reply?.createdAt,
                lastErrorKind: reply?.error?.kind, lastProgress: reply?.progress, mascot: conversation.mascot,
                companion: conversation.companion, taskIDs: conversation.taskIDs, createdAt: conversation.createdAt, autonomous: conversation.autonomous,
                preview: conversation.companion == true ? reply.map { Self.preview($0.text) } : nil,
                lastResult: settled.map { Self.preview($0.text, limit: 160) })
        }
    }

    /// One line for a reply: its lima-report's summary when it has one,
    /// otherwise its prose without code blocks, so lists never show raw JSON.
    static func preview(_ text: String, limit: Int = 120) -> String {
        var summary: String?
        if let start = text.range(of: "```lima-report") {
            let body = text[start.upperBound...].drop { $0 != "\n" }.dropFirst()
            let json = body.range(of: "\n```").map { body[..<$0.lowerBound] } ?? body
            if let data = String(json).data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let value = object["summary"] as? String, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                summary = value
            }
        }
        let prose = text.replacingOccurrences(of: #"```[\s\S]*?(```|$)"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"[#*_`>|]+"#, with: "", options: .regularExpression)
        let flat = (summary ?? prose).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat.count > limit ? String(flat.prefix(limit - 1)) + "…" : flat
    }

    public func get(_ id: String) throws -> Conversation {
        guard let conversation = conversations[id] else { throw ConversationError.notFound(id) }
        return conversation
    }

    public func create(provider: CLIProvider, model: String?, workingDirectory: String?, workspaceID: String? = nil, title: String? = nil,
                       companion: Bool = false, inherit parent: Conversation? = nil) async throws -> Conversation {
        let now = Self.now()
        var conversation = Conversation(
            id: UUID().uuidString, title: title ?? "New conversation", provider: provider, model: model, cliSessionID: nil,
            workingDirectory: workingDirectory ?? NSHomeDirectory(), messages: [], createdAt: now, updatedAt: now, workspaceID: workspaceID
        )
        if let parent {
            conversation.effort = parent.effort
            let context = parent.messages.filter { $0.status == .complete && !$0.text.isEmpty }.suffix(8).map {
                "\($0.role == .user ? "User" : "Assistant"): \(String($0.text.prefix(900)))"
            }.joined(separator: "\n\n")
            if !context.isEmpty { conversation.inheritedContext = context }
        }
        if companion { conversation.companion = true }
        try await save(conversation)
        return conversation
    }

    public func delete(_ id: String) async throws {
        running[id]?.cancel()
        conversations[id] = nil
        try await store.delete(collection: Self.collection, id: id)
    }

    /// Changing provider or model never breaks the conversation: the next
    /// turn starts a fresh CLI session with the transcript as context.
    public func rename(_ id: String, title: String) async throws -> Conversation {
        var conversation = try get(id)
        conversation.title = title
        try await save(conversation)
        return conversation
    }

    /// Switches the provider or model, effective immediately: a reply that is
    /// still streaming restarts on the new choice (with the transcript as
    /// context) and says so; otherwise the next turn uses it.
    /// Changes how hard the model thinks from the next turn on; the CLI
    /// session carries on (effort is a per-run flag).
    public func setAutonomous(_ id: String, _ on: Bool, now: Double = Date().timeIntervalSince1970 * 1000) async throws -> Conversation {
        var conversation = try get(id)
        conversation.autonomous = on ? true : nil
        conversation.autonomousSince = on ? (conversation.autonomousSince ?? now) : nil
        try await save(conversation)
        return conversation
    }

    /// Clears Autonomous mode from every chat (Revoke all, or not remembered
    /// across restarts). Returns the chats it was cleared from.
    public func revokeAllAutonomy() async throws -> [String] {
        var cleared: [String] = []
        for var conversation in conversations.values where conversation.autonomous == true {
            conversation.autonomous = nil
            conversation.autonomousSince = nil
            try await save(conversation)
            cleared.append(conversation.id)
        }
        return cleared
    }

    public func setEffort(_ id: String, effort: String?) async throws -> Conversation {
        var conversation = try get(id)
        conversation.effort = effort.flatMap { AgentCommandLine.efforts.contains($0) ? $0 : nil }
        try await save(conversation)
        return conversation
    }

    public func configure(_ id: String, provider: CLIProvider, model: String?) async throws -> Conversation {
        var conversation = try get(id)
        let changed = conversation.provider != provider || conversation.model != model
        if changed { conversation.cliSessionID = nil }
        conversation.provider = provider
        conversation.model = model
        if changed, let run = running[id],
           let replyIndex = conversation.messages.lastIndex(where: { $0.role == .assistant && $0.status == .streaming }),
           let userID = conversation.messages[..<replyIndex].last(where: { $0.role == .user })?.id {
            // The old run's late events find no reply to update and are dropped.
            running[id] = nil
            conversation.messages.remove(at: replyIndex)
            try await save(conversation)
            run.cancel()
            let label = model.map { $0 == "default" ? "" : " (\($0))" } ?? ""
            try await startTurn(id, userMessageID: userID, notice: "Restarted this reply on \(Self.providerName(provider))\(label).")
            return try get(id)
        }
        try await save(conversation)
        return conversation
    }

    public func setMascot(_ id: String, to mascot: ChatMascot) async throws -> Conversation {
        var conversation = try get(id)
        guard conversation.mascot != mascot else { return conversation }
        conversation.mascot = mascot
        try await save(conversation)
        return conversation
    }

    public func send(_ id: String, text: String, mode: SendMode = .queue, attachments: [ChatAttachment] = []) async throws -> Conversation {
        var conversation = try get(id)
        if conversation.mascot == nil { conversation.mascot = ChatMascot.suggested(for: text) }
        let busy = running[id] != nil || conversation.messages.contains { $0.status == .streaming }
        var message = ChatMessage(id: UUID().uuidString, role: .user, text: text, createdAt: Self.now(),
                                  status: busy ? .queued : .complete, error: nil, tools: [])
        if !attachments.isEmpty { message.attachments = attachments }
        conversation.messages.append(message)
        if conversation.title == "New conversation" { conversation.title = Self.title(from: text) }
        try await save(conversation)
        if !busy || (running[id] == nil && activeReply[id] == nil) {
            try await startTurn(id, userMessageID: message.id)
        }
        else if mode == .interrupt { return try await interrupt(id, messageID: message.id) }
        else { queues[id, default: []].append(message.id) }
        return try get(id)
    }

    /// Runs a queued message now. A reply in progress stops and keeps its
    /// partial text, marked interrupted; the message moves ahead of anything
    /// else still queued, so the transcript reads in the order things ran.
    public func interrupt(_ id: String, messageID: String) async throws -> Conversation {
        var conversation = try get(id)
        guard conversation.messages.contains(where: { $0.id == messageID && $0.role == .user && $0.status == .queued }) else {
            throw ConversationError.messageNotFound(messageID)
        }
        queues[id]?.removeAll { $0 == messageID }
        let run = running.removeValue(forKey: id)
        if activeReply[id] != nil {
            // The stopped run's late events find no active reply and are dropped.
            if let replyID = activeReply.removeValue(forKey: id),
               let replyIndex = conversation.messages.firstIndex(where: { $0.id == replyID }) {
                if conversation.messages[replyIndex].text.isEmpty && conversation.messages[replyIndex].tools.isEmpty {
                    conversation.messages.remove(at: replyIndex) // nothing written yet
                } else {
                    conversation.messages[replyIndex].status = .failed
                    conversation.messages[replyIndex].progress = nil
                    conversation.messages[replyIndex].error = AgentFailure(.cancelled, "Interrupted by your next message.")
                }
            }
        }
        run?.cancel()
        guard let index = conversation.messages.firstIndex(where: { $0.id == messageID }) else { throw ConversationError.messageNotFound(messageID) }
        let message = conversation.messages.remove(at: index)
        let position = conversation.messages.firstIndex { $0.role == .user && $0.status == .queued } ?? conversation.messages.endIndex
        conversation.messages.insert(message, at: position)
        try await save(conversation)
        try await startTurn(id, userMessageID: messageID)
        return try get(id)
    }

    /// Takes a queued message back out before it runs.
    public func unqueue(_ id: String, messageID: String) async throws -> Conversation {
        var conversation = try get(id)
        guard let index = conversation.messages.firstIndex(where: { $0.id == messageID && $0.role == .user && $0.status == .queued }) else {
            throw ConversationError.messageNotFound(messageID)
        }
        conversation.messages.remove(at: index)
        queues[id]?.removeAll { $0 == messageID }
        try await save(conversation)
        return conversation
    }

    /// Adds a finished message without running a turn: a Companion thread
    /// records its request and what Lima did, so a later follow-up has the
    /// whole exchange as context. Optionally links handed-off tasks.
    public func record(_ id: String, role: ChatMessage.Role, text: String, taskIDs: [String] = []) async throws -> Conversation {
        guard running[id] == nil else { throw ConversationError.notEditable("Wait for the reply to finish") }
        var conversation = try get(id)
        let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20_000))
        if !trimmed.isEmpty {
            conversation.messages.append(ChatMessage(id: UUID().uuidString, role: role, text: trimmed, createdAt: Self.now(),
                                                     status: .complete, error: nil, tools: []))
            if role == .user, conversation.title == "New conversation" { conversation.title = Self.title(from: trimmed) }
        }
        if !taskIDs.isEmpty { conversation.taskIDs = Array(Set((conversation.taskIDs ?? []) + taskIDs)).sorted() }
        // The next CLI turn starts fresh with this transcript as context.
        conversation.cliSessionID = nil
        try await save(conversation)
        return conversation
    }

    private func scheduleAutoRetry(_ id: String, replyID: String, at: Double) {
        Task {
            let delay = max(at / 1000 - Date().timeIntervalSince1970, 0)
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            await self.autoRetry(id, replyID: replyID, at: at)
        }
    }

    /// Runs a scheduled retry, unless the reply was retried, edited, deleted
    /// or a new turn started meanwhile; a busy chat tries again shortly.
    private func autoRetry(_ id: String, replyID: String, at: Double) async {
        guard let conversation = conversations[id],
              let reply = conversation.messages.first(where: { $0.id == replyID }),
              reply.status == .failed, let scheduled = reply.retryAt, abs(scheduled - at) < 1000 else { return }
        guard running[id] == nil, conversation.messages.last(where: { $0.role == .assistant })?.id == replyID else {
            if running[id] != nil { scheduleAutoRetry(id, replyID: replyID, at: (Date().timeIntervalSince1970 + 60) * 1000) }
            return
        }
        _ = try? await retry(id, assistantMessageID: replyID)
    }

    /// Stops an automatic retry; the reply stays failed for a manual retry.
    public func cancelAutoRetry(_ id: String, messageID: String) async throws -> Conversation {
        var conversation = try get(id)
        guard let index = conversation.messages.firstIndex(where: { $0.id == messageID }) else { throw ConversationError.messageNotFound(messageID) }
        conversation.messages[index].retryAt = nil
        try await save(conversation)
        return conversation
    }

    /// Retry the turn that produced a failed assistant message.
    public func retry(_ id: String, assistantMessageID: String) async throws -> Conversation {
        let conversation = try get(id)
        guard running[id] == nil, !conversation.messages.contains(where: { $0.status == .streaming }) else {
            throw ConversationError.notEditable("Wait for the current reply to finish before retrying.")
        }
        guard let index = conversation.messages.firstIndex(where: {
            $0.id == assistantMessageID && $0.role == .assistant && $0.status == .failed
        }) else { throw ConversationError.messageNotFound(assistantMessageID) }
        guard let userIndex = conversation.messages[..<index].lastIndex(where: { $0.role == .user }) else {
            throw ConversationError.notEditable("no user message precedes this reply")
        }
        let reply = conversation.messages[index]
        try await startTurn(id, userMessageID: conversation.messages[userIndex].id, retrying: reply)
        return try get(id)
    }

    /// Edit a user message: later turns are discarded and the conversation
    /// continues from the edited message in a fresh CLI session.
    public func edit(_ id: String, messageID: String, text: String) async throws -> Conversation {
        guard running[id] == nil else { throw ConversationError.notEditable("Stop the running reply before editing") }
        var conversation = try get(id)
        guard let index = conversation.messages.firstIndex(where: { $0.id == messageID && $0.role == .user }) else {
            throw ConversationError.messageNotFound(messageID)
        }
        conversation.messages[index].text = text
        conversation.messages.removeSubrange((index + 1)...)
        conversation.cliSessionID = nil
        try await save(conversation)
        try await startTurn(id, userMessageID: messageID)
        return try get(id)
    }

    /// Stops the reply. Queued messages leave the transcript unsent and are
    /// returned, so the interface can put them back in the composer.
    @discardableResult
    public func cancel(_ id: String) async -> [String] {
        queues[id] = nil
        guard var conversation = conversations[id] else { return [] }
        let queued = conversation.messages.filter { $0.role == .user && $0.status == .queued }
        var stoppingStartup = false
        if let run = running[id] { run.cancel() }
        else if let replyID = activeReply.removeValue(forKey: id),
                let index = conversation.messages.firstIndex(where: { $0.id == replyID }) {
            conversation.messages[index].status = .failed
            conversation.messages[index].error = AgentFailure(.cancelled, "Cancelled before the agent started.")
            stoppingStartup = true
        }
        guard stoppingStartup || !queued.isEmpty else { return [] }
        conversation.messages.removeAll { $0.role == .user && $0.status == .queued }
        try? await save(conversation)
        return queued.map(\.text)
    }

    /// One-shot Quick Ask: no conversation, no tools, low effort.
    public func quickAsk(provider: CLIProvider, model: String?, prompt: String, onDelta: @escaping @Sendable (String) -> Void) async -> Result<String, AgentFailure> {
        var provider = provider
        var model = model
        var tried: Set<CLIProvider> = []
        while true {
            let result = await quickAskOnce(provider: provider, model: model, prompt: prompt, onDelta: onDelta)
            guard case .failure(let failure) = result, failure.kind == .rateLimited, let failover else { return result }
            tried.insert(provider)
            guard let next = await failover(provider, tried), !tried.contains(next) else { return result }
            provider = next
            model = nil
        }
    }

    private func quickAskOnce(provider: CLIProvider, model: String?, prompt: String, onDelta: @escaping @Sendable (String) -> Void) async -> Result<String, AgentFailure> {
        guard let executable = await executable(for: provider) else {
            return .failure(AgentFailure(.missingExecutable, "\(provider.rawValue) CLI is not installed"))
        }
        let request = AgentRunRequest(provider: provider, prompt: prompt, model: model, workingDirectory: FileManager.default.temporaryDirectory, mode: .quickAsk)
        let run = AgentRun(request: request, executable: executable, searchPath: discovery.searchPaths)
        let deadline = Task {
            try? await Task.sleep(for: .seconds(45))
            if !Task.isCancelled { run.cancel() }
        }
        defer { deadline.cancel() }
        var text = ""
        for await event in run.events {
            switch event {
            case .delta(let chunk): text += chunk; onDelta(chunk)
            case .completed(let final): return .success(final.isEmpty ? text : final)
            case .failed(let failure): return .failure(failure)
            default: break
            }
        }
        return text.isEmpty ? .failure(AgentFailure(.unknown, "no response")) : .success(text)
    }

    // MARK: Media and attachments

    static let mediaTypes = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"]

    private func saveMedia(_ data: Data, type: String, conversationID: String) -> String? {
        guard let mediaDirectory, let ext = Self.mediaTypes[type], data.count <= 12_000_000 else { return nil }
        let folder = mediaDirectory.appendingPathComponent(conversationID, isDirectory: true)
        let id = "\(UUID().uuidString).\(ext)"
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try data.write(to: folder.appendingPathComponent(id), options: [.atomic])
            return id
        } catch { return nil }
    }

    /// A tool image's bytes and type, for the chat view and the viewer.
    public func media(_ conversationID: String, id: String) throws -> (data: Data, type: String) {
        _ = try get(conversationID)
        guard let mediaDirectory, id.range(of: #"^[0-9A-F-]{36}\.(png|jpg|gif|webp)$"#, options: .regularExpression) != nil else {
            throw ConversationError.messageNotFound(id)
        }
        let url = mediaDirectory.appendingPathComponent(conversationID).appendingPathComponent(id)
        guard let data = try? Data(contentsOf: url) else { throw ConversationError.messageNotFound(id) }
        let ext = url.pathExtension
        return (data, Self.mediaTypes.first { $0.value == ext }?.key ?? "image/png")
    }

    /// Where a conversation's attachments go: inside its working directory
    /// for a workspace (the agent's sandbox), Lima's media folder otherwise.
    public func attachmentDirectory(_ conversationID: String) throws -> URL {
        let conversation = try get(conversationID)
        if conversation.workspaceID != nil {
            return URL(fileURLWithPath: conversation.workingDirectory).appendingPathComponent(".lima-attachments", isDirectory: true)
        }
        guard let mediaDirectory else { throw ConversationError.notEditable("Attachments aren't available.") }
        return mediaDirectory.appendingPathComponent(conversationID).appendingPathComponent("attachments", isDirectory: true)
    }

    /// The text a CLI receives for a message with attachments.
    static func withAttachments(_ text: String, _ attachments: [ChatAttachment]?) -> String {
        guard let attachments, !attachments.isEmpty else { return text }
        let list = attachments.map { "- \($0.path) (\($0.type), \($0.size) bytes)" }.joined(separator: "\n")
        return "\(text)\n\nAttached files (read them from these paths):\n\(list)"
    }

    // MARK: Turn execution

    private func startTurn(_ id: String, userMessageID: String, notice: String? = nil, retrying: ChatMessage? = nil, recovered: Bool = false) async throws {
        if notice == nil { tried[id] = nil }
        var conversation = try get(id)
        if let retrying {
            conversation.messages.removeAll { $0.id == retrying.id }
            conversation.cliSessionID = nil
        }
        guard let userIndex = conversation.messages.firstIndex(where: { $0.id == userMessageID }) else { return }
        conversation.messages[userIndex].status = .complete
        var reply = ChatMessage(id: UUID().uuidString, role: .assistant, text: "", createdAt: Self.now(), status: .streaming, error: nil, tools: [])
        reply.notice = notice
        let provider = retrying?.provider ?? conversation.provider
        let model = retrying?.provider != nil ? retrying?.model : conversation.model
        let effort = retrying?.provider != nil ? retrying?.effort : conversation.effort
        reply.provider = provider
        reply.model = model
        reply.effort = effort
        reply.autoRetries = retrying?.retryAt != nil ? retrying?.autoRetries : nil
        if recovered { reply.recovered = true }
        conversation.messages.insert(reply, at: userIndex + 1)
        activeReply[id] = reply.id
        do { try await save(conversation) }
        catch {
            if activeReply[id] == reply.id { activeReply[id] = nil }
            throw error
        }

        guard activeReply[id] == reply.id else { return }
        guard let executable = await executable(for: provider) else {
            guard activeReply[id] == reply.id else { return }
            try await finishTurn(id, replyID: reply.id, result: .failed(AgentFailure(.missingExecutable,
                "\(Self.providerName(provider)) is not installed or Lima could not find it. Open AI provider settings to install it, then retry.")))
            return
        }

        // Without a resumable CLI session, give the CLI the transcript.
        let requestText = Self.withAttachments(Self.providerPrompt(conversation.messages[userIndex].text), conversation.messages[userIndex].attachments)
        let session = retrying == nil ? conversation.cliSessionID : nil
        let prompt: String
        if session == nil {
            let transcript = conversation.messages[..<userIndex]
                .filter { !$0.text.isEmpty && ($0.status == .complete || $0.error?.kind == .cancelled) }
                .map { "\($0.role == .user ? "User" : $0.status == .complete ? "Assistant" : "Assistant (interrupted)"): \($0.text)" }
                .joined(separator: "\n\n")
            let context = [
                conversation.inheritedContext.map { "Recent context from the workspace's main chat:\n\($0)" },
                transcript.isEmpty ? nil : "Conversation so far:\n\(transcript)",
            ].compactMap { $0 }.joined(separator: "\n\n")
            prompt = context.isEmpty ? requestText : "\(context)\n\nUser: \(requestText)"
        } else {
            prompt = requestText
        }

        var request = AgentRunRequest(
            provider: provider, prompt: prompt, model: model,
            cliSessionID: provider == .opencode ? nil : session,
            workingDirectory: URL(fileURLWithPath: conversation.workingDirectory), mode: .chat
        )
        request.effort = effort
        if let configurator {
            var configured = conversation
            configured.provider = provider
            configured.model = model
            configured.effort = effort
            configured.cliSessionID = session
            let extras = await configurator(configured)
            request.extraArguments = extras.arguments
            request.extraEnvironment = extras.environment
            request.sandbox = extras.sandbox
            if let preamble = extras.preamble { request.prompt = preamble + "\n\n" + request.prompt }
        }
        guard activeReply[id] == reply.id, conversations[id] != nil else { return }
        let run = AgentRun(request: request, executable: executable, searchPath: discovery.searchPaths)
        running[id] = run

        Task { [weak self] in
            for await event in run.events { await self?.handle(event, conversationID: id, replyID: reply.id) }
        }
        let replyID = reply.id
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(180))
            await self?.recoverStalledStart(id, replyID: replyID)
        }
        let minutes = limits.maxMinutes
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Double(minutes) * 60))
            await self?.stopForLimit(id, replyID: replyID, reason: "it ran for \(minutes) minutes, the most one run may take.")
        }
    }

    private func recoverStalledStart(_ id: String, replyID: String) async {
        guard activeReply[id] == replyID, let run = running[id],
              let reply = conversations[id]?.messages.first(where: { $0.id == replyID }),
              reply.text.isEmpty, reply.tools.isEmpty, reply.steps?.isEmpty != false else { return }
        activeReply[id] = nil
        run.cancel()
        try? await finishTurn(id, replyID: replyID, result: .failed(AgentFailure(.connection, "The agent stopped responding before it produced any work.")))
    }

    private func handle(_ event: AgentStreamEvent, conversationID id: String, replyID: String) async {
        guard activeReply[id] == replyID, var conversation = conversations[id], let index = conversation.messages.firstIndex(where: { $0.id == replyID }) else { return }
        switch event {
        case .session(let session):
            let reply = conversation.messages[index]
            if reply.provider == conversation.provider && reply.model == conversation.model {
                conversation.cliSessionID = session
            }
            conversation.messages[index].progress = .connected
            conversations[id] = conversation
            emit(.updated(conversation))
        case .model(let model):
            let value = String(model.prefix(160))
            guard !value.isEmpty, conversation.messages[index].reportedModel != value else { return }
            conversation.messages[index].reportedModel = value
            conversations[id] = conversation
            emit(.updated(conversation))
        case .progress(let progress):
            guard conversation.messages[index].progress != progress else { return }
            conversation.messages[index].progress = progress
            conversations[id] = conversation
            emit(.updated(conversation))
        case .delta(let text):
            conversation.messages[index].text += text
            conversations[id] = conversation
            emit(.delta(conversationID: id, messageID: replyID, text: text))
        case .change(let added, let removed):
            guard var steps = conversation.messages[index].steps, !steps.isEmpty else { return }
            steps[steps.count - 1].added = (steps[steps.count - 1].added ?? 0) + added
            steps[steps.count - 1].removed = (steps[steps.count - 1].removed ?? 0) + removed
            conversation.messages[index].steps = steps
            conversations[id] = conversation
            emit(.updated(conversation))
        case .image(let data, let type):
            guard let mediaID = saveMedia(data, type: type, conversationID: id) else { return }
            var steps = conversation.messages[index].steps ?? []
            if steps.isEmpty { steps.append(ChatStep(tool: "Image")) }
            steps[steps.count - 1].images = Array(((steps[steps.count - 1].images ?? []) + [mediaID]).suffix(12))
            conversation.messages[index].steps = steps
            conversations[id] = conversation
            emit(.updated(conversation))
        case .tool(let name, let detail):
            let entry = detail.isEmpty ? name : "\(name): \(detail)"
            conversation.messages[index].tools.append(entry)
            conversation.messages[index].steps = (conversation.messages[index].steps ?? []) + [ChatStep(tool: entry)]
            conversations[id] = conversation
            emit(.updated(conversation))
            if conversation.messages[index].tools.count >= limits.maxSteps {
                await stopForLimit(id, replyID: replyID, reason: "it took \(limits.maxSteps) steps, the most one run may take.")
            }
        case .completed, .failed:
            try? await finishTurn(id, replyID: replyID, result: event)
        }
    }

    private func finishTurn(_ id: String, replyID: String, result: AgentStreamEvent) async throws {
        guard var conversation = conversations[id], let index = conversation.messages.firstIndex(where: { $0.id == replyID }) else {
            if activeReply[id] == replyID { activeReply[id] = nil; running[id] = nil }
            return
        }
        switch result {
        case .completed(let text):
            if !text.isEmpty { conversation.messages[index].text = text }
            conversation.messages[index].status = .complete
            let outside = changesOutside(conversation.messages[index].tools, folder: conversation.workingDirectory)
            conversation.messages[index].outside = outside.isEmpty ? nil : outside
        case .failed(let failure):
            if failure.kind == .rateLimited, try await switchProvider(&conversation, replyIndex: index, failure: failure) { return }
            let reply = conversation.messages[index]
            if (failure.kind == .processCrashed || failure.kind == .connection),
               reply.recovered != true, reply.text.isEmpty, reply.tools.isEmpty, reply.steps?.isEmpty != false,
               let userID = conversation.messages[..<index].last(where: { $0.role == .user })?.id {
                running[id] = nil
                try await startTurn(id, userMessageID: userID, notice: "Lima restarted the agent after it stopped responding.",
                                    retrying: reply, recovered: true)
                return
            }
            conversation.messages[index].status = .failed
            conversation.messages[index].error = failure
            // Out of usage or credit with no other provider to switch to:
            // Lima retries by itself when the limit resets (or, when the
            // provider doesn't say, after a growing wait).
            if failure.kind == .rateLimited, reply.text.isEmpty {
                let attempt = (reply.autoRetries ?? -1) + 1
                if attempt < Self.maxAutoRetries {
                    let wait = failure.resetsAt.map { max($0 - Date().timeIntervalSince1970, 0) + 30 } ?? autoRetryDelay(attempt)
                    let at = (Date().timeIntervalSince1970 + wait) * 1000
                    conversation.messages[index].retryAt = at.rounded()
                    conversation.messages[index].autoRetries = attempt
                    scheduleAutoRetry(id, replyID: replyID, at: at)
                }
            }
            // A rejected resume shouldn't poison the next turn.
            if failure.kind == .unknown || failure.kind == .modelRejected { conversation.cliSessionID = nil }
        default:
            break
        }
        running[id] = nil
        activeReply[id] = nil
        conversation.messages[index].progress = nil
        try await save(conversation)

        if var queue = queues[id], !queue.isEmpty {
            let next = queue.removeFirst()
            queues[id] = queue
            try await startTurn(id, userMessageID: next)
        }
    }

    /// A usage limit on one provider: continue the same turn on another ready
    /// provider, with the transcript as context. The failed reply is replaced
    /// and the new one carries a notice saying what happened.
    private func switchProvider(_ conversation: inout Conversation, replyIndex index: Int, failure: AgentFailure) async throws -> Bool {
        let id = conversation.id
        let failed = conversation.provider
        let replyID = conversation.messages[index].id
        guard let failover, conversation.messages[index].text.isEmpty,
              let userID = conversation.messages[..<index].last(where: { $0.role == .user })?.id else { return false }
        var attempted = tried[id] ?? []
        attempted.insert(failed)
        guard let next = await failover(failed, attempted), !attempted.contains(next) else { return false }
        tried[id] = attempted
        conversation = conversations[id] ?? conversation
        guard let current = conversation.messages.firstIndex(where: { $0.id == replyID }) else { return false }
        conversation.messages.remove(at: current)
        conversation.provider = next
        conversation.model = nil
        conversation.cliSessionID = nil
        running[id] = nil
        try await save(conversation)
        try await startTurn(id, userMessageID: userID,
                            notice: "\(Self.providerName(failed)) reached its usage limit, so Lima switched to \(Self.providerName(next)).")
        return true
    }

    public static func providerName(_ provider: CLIProvider) -> String {
        switch provider {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .opencode: "OpenCode"
        }
    }

    private func executable(for provider: CLIProvider) async -> String? {
        discovery.locate(provider)
    }

    private func save(_ conversation: Conversation) async throws {
        var updated = conversation
        updated.updatedAt = Self.now()
        conversations[updated.id] = updated
        try await store.put(updated, collection: Self.collection, id: updated.id)
        emit(.updated(updated))
    }

    static func now() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

    static func providerPrompt(_ text: String) -> String {
        guard let first = text.split(whereSeparator: \.isWhitespace).first,
              first.first == "/", first.count > 1,
              first.dropFirst().allSatisfy({ $0.isLetter || $0.isNumber || "-_:.".contains($0) }),
              !["/skills", "/mcp", "/settings"].contains(first) else { return text }
        return "Invoke your \(first) skill or command for the following request. If this provider cannot load it, report that directly.\n\n\(text)"
    }

    static func title(from text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
        return line.count > 60 ? String(line.prefix(57)) + "…" : line
    }
}
