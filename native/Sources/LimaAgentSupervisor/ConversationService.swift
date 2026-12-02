import Foundation
import LimaProtocol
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

    /// For agents and tasks that wait for this reply.
    public var quietNote: String? {
        status == .streaming && progress == .quiet
            ? "Its provider hasn't answered yet. It may just be slow. Lima stops a helper or scheduled run that gives no sign for 15 minutes." : nil
    }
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
    /// The agent ended its reply with background work still running; it
    /// continues here, in a new reply, when that work finishes.
    public var waitingFor: BackgroundWait? = nil
}

/// What a chat is waiting on between a reply and its follow-up.
public struct BackgroundWait: Codable, Equatable, Sendable {
    /// Descriptions of the CLI's pending background tasks.
    public var tasks: [String]
    /// When the reply ended (ms).
    public var since: Double
    /// The reply that started the work.
    public var replyID: String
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
    case agentsUpdated(chatID: String)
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

    public let agentRegistry: UniversalAgentRegistry
    private let store: EncryptedStore
    private let discovery: CLIDiscovery
    private var conversations: [String: Conversation] = [:]
    private var running: [String: AgentRun] = [:]
    private var observationRuns: [String: [CLIProvider: UUID]] = [:]
    private var openCodeServers: [String: (run: UUID, session: String, server: OpenCodeAgentServer)] = [:]
    private var inventoryRefreshes: Set<String> = []
    private var openCodePermissionWaits: [UUID: Set<String>] = [:]
    private var queues: [String: [String]] = [:] // conversationID → queued user message IDs
    /// conversationID → the reply the running (or starting) CLI writes to.
    private var activeReply: [String: String] = [:] {
        didSet {
            // A turn that ends in any way while its server starts ends the server.
            let active = Set(activeReply.values)
            for (reply, start) in openCodeStarts where !active.contains(reply) { start.cancel() }
        }
    }
    private var openCodeStarts: [String: OpenCodeStart] = [:] // reply → its server, while it starts
    /// Every OpenCode run whose server may still be up, with the rules it got.
    private var openCodeExecutions: [UUID: (chatID: String, rules: [JSONValue], run: AgentRun)] = [:]
    /// Goes up when Lima's rules may have changed. A turn that's starting
    /// then reads them again before it sends anything.
    private var openCodeRulesVersion = 0
    /// A finished reply's CLI still running background work; it starts a
    /// follow-up turn by itself when that work ends (conversationID → run).
    private var waitingRuns: [String: (runID: UUID, run: AgentRun)] = [:]
    private var pendingTasks: [UUID: [String]] = [:] // run → its pending background tasks
    private var stoppedWaiting: [UUID: String] = [:] // run → why Lima stopped waiting for it
    private let emit: @Sendable (ConversationEvent) -> Void
    private var processObserver: (@Sendable () -> Void)?
    /// Where tool images are kept, per conversation (set by the runtime).
    private var mediaDirectory: URL?
    public func setProcessObserver(_ observer: @escaping @Sendable () -> Void) { processObserver = observer }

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

    /// How long a run may show nothing before the chat says so (seconds).
    private var quietStart = 45.0
    func setQuietStart(_ seconds: Double) { quietStart = seconds }
    private var unattendedStart = 900.0
    func setUnattendedStart(_ seconds: Double) { unattendedStart = seconds }
    private var isUnattended: (@Sendable (Conversation) async -> Bool)?
    /// Says whether no one is watching a chat's run: a helper's or a schedule's.
    public func setUnattended(_ check: @escaping @Sendable (Conversation) async -> Bool) { isUnattended = check }

    /// A minute in seconds; tests shorten it.
    private var minute = 60.0
    func setMinute(_ seconds: Double) { minute = seconds }

    public private(set) var limits = RunLimits()
    public func setLimits(_ limits: RunLimits) { self.limits = limits }

    /// Stops a run that reached a limit; the reply keeps its work and says why.
    private func stopForLimit(_ id: String, replyID: String, reason: String) async {
        guard activeReply[id] == replyID, let run = running[id],
              let reply = conversations[id]?.messages.first(where: { $0.id == replyID }) else { return }
        activeReply[id] = nil
        run.cancel()
        // With nothing to keep, it isn't a finished reply or a finished task.
        if reply.text.isEmpty, reply.tools.isEmpty {
            await finish(id, replyID: replyID, result: .failed(AgentFailure(.unknown, "Lima stopped this run: \(reason) It hadn't answered.")))
            return
        }
        let note = "\n\n_Lima stopped this run: \(reason) Send “continue” to keep going, or raise the limit in Settings → AI providers._"
        await finish(id, replyID: replyID, result: .completed(text: reply.text + note))
    }

    public func setRunConfigurator(_ configurator: @escaping RunConfigurator) { self.configurator = configurator }
    public func setFailover(_ failover: Failover?) { self.failover = failover }

    public init(store: EncryptedStore, discovery: CLIDiscovery = CLIDiscovery(), resumeRetries: Bool = true, emit: @escaping @Sendable (ConversationEvent) -> Void) async throws {
        self.store = store
        agentRegistry = try await UniversalAgentRegistry(store: store)
        self.discovery = discovery
        self.emit = emit
        for var conversation in try await store.all(Conversation.self, collection: Self.collection) {
            // A runtime restart interrupts streaming turns; surface that as a
            // recoverable failure instead of a message stuck "streaming".
            for index in conversation.messages.indices where conversation.messages[index].status == .streaming {
                conversation.messages[index].status = .failed
                conversation.messages[index].error = AgentFailure(.processCrashed, "Interrupted when Lima's runtime restarted. Retry to continue.")
            }
            // The CLI that was going to continue didn't survive the restart.
            if let wait = conversation.waitingFor {
                if let index = conversation.messages.firstIndex(where: { $0.id == wait.replyID }) {
                    conversation.messages[index].text += Self.waitNote("Lima's runtime restarted while the agent was waiting for background work, so it won't continue by itself. Send “continue” to have it check the results.")
                }
                conversation.waitingFor = nil
            }
            conversations[conversation.id] = conversation
        }
        if resumeRetries {
            let waiting = conversations.values.flatMap { conversation in
                conversation.messages.compactMap { message in message.retryAt.map { (conversation.id, message.id, $0) } }
            }
            if !waiting.isEmpty {
                Task { for (id, reply, at) in waiting { self.scheduleAutoRetry(id, replyID: reply, at: at) } }
            }
        }
    }

    /// Running, or about to: OpenCode's server takes a moment to start.
    private func isWorking(_ id: String) -> Bool { running[id] != nil || activeReply[id] != nil }

    public func list() -> [ConversationSummary] {
        conversations.values.sorted { $0.updatedAt > $1.updatedAt }.map { conversation in
            let reply = conversation.messages.last { $0.role == .assistant }
            let settled = conversation.messages.last { $0.role == .assistant && $0.status == .complete }
            return ConversationSummary(id: conversation.id, title: conversation.title, provider: conversation.provider,
                updatedAt: conversation.updatedAt, running: isWorking(conversation.id) || waitingRuns[conversation.id] != nil, workspaceID: conversation.workspaceID,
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

    public func activeProcessRoots() -> [String: [Int32]] {
        var roots: [String: [Int32]] = [:]
        for (id, run) in running {
            if let pid = run.processID { roots[id, default: []].append(pid) }
        }
        for (id, waiting) in waitingRuns {
            if let pid = waiting.run.processID { roots[id, default: []].append(pid) }
        }
        for (id, provider) in openCodeServers {
            if let pid = provider.server.processID { roots[id, default: []].append(pid) }
        }
        return roots
    }

    public func isObserving(chatID: String, provider: CLIProvider, sessionID: String) -> Bool {
        guard let chat = conversations[chatID], chat.cliSessionID == sessionID,
              let replyID = activeReply[chatID],
              chat.messages.last(where: { $0.id == replyID })?.provider == provider else { return false }
        return running[chatID]?.processID != nil
    }

    public func stopObservedRun(chatID: String, provider: CLIProvider, sessionID: String) -> Bool {
        guard isObserving(chatID: chatID, provider: provider, sessionID: sessionID) else { return false }
        running[chatID]?.cancel()
        return true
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
        activeReply[id] = nil
        running.removeValue(forKey: id)?.cancel()
        if let waiting = waitingRuns.removeValue(forKey: id) {
            stoppedWaiting[waiting.runID] = ""
            waiting.run.cancel()
        }
        queues[id] = nil
        conversations[id] = nil
        observationRuns[id] = nil
        openCodeServers.removeValue(forKey: id)?.server.close()
        try await store.delete(collection: Self.collection, id: id)
        await agentRegistry.remove(chatID: id)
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
        // All of them first: saving one lets other work run, and may fail.
        let cleared = conversations.values.filter { $0.autonomous == true }.map(\.id)
        for id in cleared {
            conversations[id]?.autonomous = nil
            conversations[id]?.autonomousSince = nil
        }
        var failure: (any Error)?
        for id in cleared {
            guard let conversation = conversations[id] else { continue }
            do { try await save(conversation) } catch { failure = error }
        }
        if let failure { throw failure }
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
        if changed, isWorking(id),
           let replyIndex = conversation.messages.lastIndex(where: { $0.role == .assistant && $0.status == .streaming }),
           let userID = conversation.messages[..<replyIndex].last(where: { $0.role == .user })?.id {
            // The old run's late events find no reply to update and are dropped.
            let run = running.removeValue(forKey: id)
            activeReply[id] = nil
            conversation.messages.remove(at: replyIndex)
            run?.cancel()
            try await save(conversation)
            let label = model.map { $0 == "default" ? "" : " (\($0))" } ?? ""
            try await startTurn(id, userMessageID: userID, notice: "Restarted this reply on \(Self.providerName(provider))\(label).")
            return try get(id)
        }
        try await save(conversation)
        // A run waiting on background work belongs to the old choice.
        if changed, let waiting = waitingRuns[id] {
            stopWaiting(id, runID: waiting.runID, reason: "Stopped waiting for background work when you switched the model.")
        }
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
        let waiting = waitingRuns[id] != nil
        let busy = running[id] != nil || waiting || conversation.messages.contains { $0.status == .streaming }
        var message = ChatMessage(id: UUID().uuidString, role: .user, text: text, createdAt: Self.now(),
                                  status: busy ? .queued : .complete, error: nil, tools: [])
        if !attachments.isEmpty { message.attachments = attachments }
        conversation.messages.append(message)
        if conversation.title == "New conversation" { conversation.title = Self.title(from: text) }
        try await save(conversation)
        if !busy || (running[id] == nil && activeReply[id] == nil && !waiting) {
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
        // Sending now while the agent waits on background work stops the
        // wait: the new turn resumes the same session, which can check on it.
        if let waiting = waitingRuns.removeValue(forKey: id) {
            stoppedWaiting[waiting.runID] = ""
            waiting.run.cancel()
            if let wait = conversation.waitingFor, let index = conversation.messages.firstIndex(where: { $0.id == wait.replyID }) {
                conversation.messages[index].text += Self.waitNote("Stopped waiting for background work when you sent a new message.")
            }
            conversation.waitingFor = nil
        }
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
        guard !isWorking(id), waitingRuns[id] == nil else { throw ConversationError.notEditable("Wait for the reply to finish") }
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
        guard running[id] == nil, waitingRuns[id] == nil, conversation.messages.last(where: { $0.role == .assistant })?.id == replyID else {
            if running[id] != nil || waitingRuns[id] != nil { scheduleAutoRetry(id, replyID: replyID, at: (Date().timeIntervalSince1970 + 60) * 1000) }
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

    /// Retry the turn that produced a failed assistant message, or one whose
    /// provider hasn't answered (that run stops first).
    public func retry(_ id: String, assistantMessageID: String) async throws -> Conversation {
        let conversation = try get(id)
        if let run = running[id], activeReply[id] == assistantMessageID,
           let index = conversation.messages.firstIndex(where: { $0.id == assistantMessageID && $0.progress == .quiet }),
           conversation.messages[index].text.isEmpty, conversation.messages[index].tools.isEmpty,
           let user = conversation.messages[..<index].last(where: { $0.role == .user }) {
            // The old run's late events find no active reply and are dropped.
            running[id] = nil
            activeReply[id] = nil
            run.cancel()
            try await startTurn(id, userMessageID: user.id, retrying: conversation.messages[index])
            return try get(id)
        }
        guard running[id] == nil, waitingRuns[id] == nil, !conversation.messages.contains(where: { $0.status == .streaming }) else {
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
        guard !isWorking(id), waitingRuns[id] == nil else { throw ConversationError.notEditable("Stop the running reply before editing") }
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
        if let waiting = waitingRuns[id] {
            stoppedWaiting[waiting.runID] = "You stopped waiting for the agent's background work."
            waiting.run.cancel()
        }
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
        var request = AgentRunRequest(provider: provider, prompt: prompt, model: model, workingDirectory: FileManager.default.temporaryDirectory, mode: .quickAsk)
        var server: OpenCodeAgentServer?
        if provider == .opencode {
            switch await openCode(&request, executable: executable) {
            case .success(let started): server = started.server
            case .failure(let failure): return .failure(failure)
            }
        }
        let provided = server
        let run = AgentRun(request: request, executable: executable, searchPath: discovery.searchPaths, stopProvider: { provided?.close() })
        let result = await quickAnswer(run, onDelta: onDelta)
        if let provided {
            if let session = request.cliSessionID { await provided.deleteSession(session) }
            provided.close()
        }
        return result
    }

    private func quickAnswer(_ run: AgentRun, onDelta: @escaping @Sendable (String) -> Void) async -> Result<String, AgentFailure> {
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
            settle(id, replyID: reply.id, error: error)
            throw error
        }

        guard activeReply[id] == reply.id else { return }
        guard let executable = await executable(for: provider) else {
            guard activeReply[id] == reply.id else { return }
            try await finishTurn(id, replyID: reply.id, result: .failed(AgentFailure(.missingExecutable,
                "\(Self.providerName(provider)) is not installed or Lima could not find it. Open AI provider settings to install it, then retry.")))
            return
        }

        let session = retrying == nil ? conversation.cliSessionID : nil
        guard provider == .opencode else {
            do {
                try await launchTurn(id, conversation: conversation, userIndex: userIndex, reply: reply, provider: provider,
                                     session: session, executable: executable)
            } catch {
                settle(id, replyID: reply.id, error: error)
                throw error
            }
            return
        }
        // OpenCode's server takes a moment to start, and the page shouldn't
        // wait for it. Stop works meanwhile.
        let turn = conversation
        openCodeStarts[reply.id] = OpenCodeStart()
        Task {
            do {
                try await self.launchTurn(id, conversation: turn, userIndex: userIndex, reply: reply, provider: provider,
                                          session: session, executable: executable)
            } catch { self.settle(id, replyID: reply.id, error: error) }
            self.openCodeStarts[reply.id] = nil
        }
    }

    /// The last resort when saving fails: whatever happened, the reply isn't
    /// left working and nothing keeps running for it.
    private func settle(_ id: String, replyID: String, error: any Error) {
        if activeReply[id] == replyID {
            running.removeValue(forKey: id)?.cancel()
            activeReply[id] = nil
        }
        guard var conversation = conversations[id], let index = conversation.messages.firstIndex(where: { $0.id == replyID }) else { return }
        if conversation.messages[index].status == .streaming {
            conversation.messages[index].status = .failed
            conversation.messages[index].error = AgentFailure(.unknown, "Lima couldn't save this reply: \(error.localizedDescription)")
        }
        conversation.messages[index].progress = nil
        conversations[id] = conversation
        emit(.updated(conversation))
    }

    /// `finishTurn` for callers that can't report an error themselves.
    private func finish(_ id: String, replyID: String, result: AgentStreamEvent) async {
        do { try await finishTurn(id, replyID: replyID, result: result) }
        catch { settle(id, replyID: replyID, error: error) }
    }

    private func launchTurn(_ id: String, conversation: Conversation, userIndex: Int, reply: ChatMessage, provider: CLIProvider,
                            session: String?, executable: String) async throws {
        let model = reply.model
        let effort = reply.effort
        // Without a resumable CLI session, give the CLI the transcript.
        let requestText = Self.withAttachments(Self.providerPrompt(conversation.messages[userIndex].text), conversation.messages[userIndex].attachments)
        func prompt(resuming: Bool) -> String {
            if resuming { return requestText }
            let transcript = conversation.messages[..<userIndex]
                .filter { !$0.text.isEmpty && ($0.status == .complete || $0.error?.kind == .cancelled) }
                .map { "\($0.role == .user ? "User" : $0.status == .complete ? "Assistant" : "Assistant (interrupted)"): \($0.text)" }
                .joined(separator: "\n\n")
            let context = [
                conversation.inheritedContext.map { "Recent context from the workspace's main chat:\n\($0)" },
                transcript.isEmpty ? nil : "Conversation so far:\n\(transcript)",
            ].compactMap { $0 }.joined(separator: "\n\n")
            return context.isEmpty ? requestText : "\(context)\n\nUser: \(requestText)"
        }

        var request: AgentRunRequest
        var server: OpenCodeAgentServer?
        var rules: [JSONValue] = []
        while true {
            let version = openCodeRulesVersion
            request = AgentRunRequest(
                provider: provider, prompt: prompt(resuming: session != nil), model: model,
                cliSessionID: session,
                workingDirectory: URL(fileURLWithPath: conversation.workingDirectory), mode: .chat
            )
            request.effort = effort
            var preamble: String?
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
                preamble = extras.preamble
            }
            guard activeReply[id] == reply.id, conversations[id] != nil else { return }
            if provider == .opencode {
                guard conversation.workspaceID == nil || request.sandbox != nil else {
                    await finish(id, replyID: reply.id, result: .failed(AgentFailure(.unknown,
                        "Lima couldn't prepare this workspace's sandbox, so your message wasn't sent.")))
                    return
                }
                let opened = await openCode(&request, executable: executable, start: openCodeStarts[reply.id] ?? OpenCodeStart())
                guard activeReply[id] == reply.id, conversations[id] != nil else {
                    if case .success(let started) = opened { started.server.close() }
                    return
                }
                switch opened {
                case .success(let started):
                    // The rules changed while it started (Autonomous mode was
                    // turned off, say). Nothing has been sent: start again.
                    guard version == openCodeRulesVersion else {
                        started.server.close()
                        continue
                    }
                    server = started.server
                    rules = started.rules
                    // OpenCode no longer has that session: send the whole chat.
                    if !started.resumed { request.prompt = prompt(resuming: false) }
                case .failure(let failure):
                    await finish(id, replyID: reply.id, result: .failed(failure))
                    return
                }
            }
            if let preamble { request.prompt = preamble + "\n\n" + request.prompt }
            break
        }
        // Nothing may wait between the check above and here, or a run could
        // start with old rules that stopOpenCodeRunsWithOldRules never sees.
        let provided = server
        let run = AgentRun(request: request, executable: executable, searchPath: discovery.searchPaths, stopProvider: { provided?.close() })
        running[id] = run
        let workspaceID = conversation.workspaceID
        let observationID = UUID()
        if provided != nil { openCodeExecutions[observationID] = (id, rules, run) }
        processObserver?()
        observationRuns[id, default: [:]][provider] = observationID
        let firstReplyID = reply.id
        Task { [weak self] in
            var observedSessions = Set<String>()
            var startedInventory = false
            // The reply this run writes to: a follow-up turn after background
            // work gets a reply of its own.
            var replyID = firstReplyID
            for await event in run.events {
                guard let self else { break }
                if case .providerAgents(let agents) = event {
                    observedSessions.formUnion(agents.map(\.sessionID))
                    await self.ingest(agents, chatID: id, workspaceID: workspaceID, provider: provider)
                } else if case .backgroundTasks(let tasks) = event {
                    await self.noteBackgroundTasks(id, runID: observationID, tasks: tasks)
                } else {
                    switch event {
                    case .completed: await self.holdForBackground(id, runID: observationID, run: run, replyID: replyID)
                    case .failed: break
                    default: if let resumed = await self.resumeAfterBackground(id, runID: observationID) { replyID = resumed }
                    }
                    await self.handle(event, conversationID: id, replyID: replyID)
                    if case .session(let session) = event {
                        observedSessions.insert(session)
                        if !startedInventory && (provider == .codex || provided != nil) {
                            startedInventory = true
                            await self.startInventory(chatID: id, provider: provider, session: session, runID: observationID, server: provided)
                        }
                    }
                }
            }
            await self?.settleEnded(id, replyID: replyID, run: run)
            await self?.backgroundRunEnded(id, runID: observationID)
            await self?.endObservation(chatID: id, provider: provider, runID: observationID, sessions: observedSessions)
            await self?.clearPermissionWaits(observationID)
            provided?.close()
            await self?.openCodeEnded(observationID)
        }
        let replyID = reply.id
        let quiet = quietStart
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(quiet))
            await self?.noteQuietStart(id, replyID: replyID)
        }
        let unattended = unattendedStart
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(unattended))
            await self?.stopUnattendedStart(id, replyID: replyID)
        }
        let minutes = limits.maxMinutes
        let seconds = Double(minutes) * minute
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            await self?.stopForLimit(id, replyID: replyID, reason: "it ran for \(minutes) minutes, the most one run may take.")
        }
    }

    /// Starts OpenCode's private server and opens the run's session on it
    /// with Lima's rules. If either fails, nothing runs.
    private func openCode(_ request: inout AgentRunRequest, executable: String, start: OpenCodeStart = OpenCodeStart()) async
        -> Result<(server: OpenCodeAgentServer, rules: [JSONValue], resumed: Bool), AgentFailure> {
        guard let rules = OpenCodeRules.session(for: request) else {
            return .failure(AgentFailure(.unknown, "Lima couldn't prepare its safety rules for OpenCode, so your message wasn't sent."))
        }
        let server: OpenCodeAgentServer
        switch await OpenCodeAgentServer.start(request: request, executable: executable, searchPath: discovery.searchPaths, start: start) {
        case .success(let started): server = started
        case .failure(let failure): return .failure(failure)
        }
        guard let session = await server.openSession(resuming: request.cliSessionID, rules: rules, directory: request.workingDirectory,
                                                     archived: request.mode == .quickAsk) else {
            server.close()
            return .failure(AgentFailure(.incompatibleVersion,
                "OpenCode didn't accept Lima's safety rules, so your message wasn't sent. Update OpenCode, then try again."))
        }
        request.cliSessionID = session.id
        request.extraArguments += ["--server", server.url.absoluteString]
        request.extraEnvironment["OPENCODE_SERVER_USERNAME"] = "opencode"
        request.extraEnvironment["OPENCODE_SERVER_PASSWORD"] = server.password
        return .success((server, rules, session.resumed))
    }

    private func openCodeEnded(_ runID: UUID) { openCodeExecutions[runID] = nil }

    /// Call after anything that may have tightened Lima's rules, such as
    /// turning Autonomous mode off. OpenCode gets its rules when it starts, so
    /// a run with looser ones stops, its subagents included, and a turn
    /// that's still starting starts again with the new rules. It checks the
    /// rules each run really got, so it doesn't matter when the run began.
    public func stopOpenCodeRunsWithOldRules() async {
        openCodeRulesVersion += 1
        for (runID, execution) in openCodeExecutions {
            var current: [JSONValue]?
            if var chat = conversations[execution.chatID] {
                chat.provider = .opencode
                var request = AgentRunRequest(provider: .opencode, prompt: "", workingDirectory: URL(fileURLWithPath: chat.workingDirectory), mode: .chat)
                if let configurator {
                    let extras = await configurator(chat)
                    request.extraEnvironment = extras.environment
                    request.sandbox = extras.sandbox
                }
                if chat.workspaceID == nil || request.sandbox != nil { current = OpenCodeRules.session(for: request) }
            }
            guard openCodeExecutions[runID] != nil else { continue }
            if let current, current.allSatisfy(execution.rules.contains),
               execution.rules.allSatisfy({ $0["effect"]?.stringValue == "deny" || current.contains($0) }) { continue }
            execution.run.cancel()
        }
    }

    public func reconcileRecentProviderSessions() async {
        let records = await agentRegistry.list()
        let recent = records.filter { $0.provider != .claude && $0.status == .disconnected }
            .sorted { $0.lastActivityAt > $1.lastActivityAt }
        var visited = Set<String>()
        for agent in recent where visited.count < 4 && visited.insert(agent.rootChatID).inserted {
            await refreshAgentInventory(agent.rootChatID)
        }
    }

    public func canInterruptProviderAgent(_ agent: TrackedAgent) -> Bool {
        guard agent.provider == .opencode, let owned = openCodeServers[agent.rootChatID],
              owned.session == agent.providerSessionID else { return false }
        return owned.server.isRunning
    }

    public func interruptProviderAgent(_ agent: TrackedAgent) async -> Bool {
        guard canInterruptProviderAgent(agent), let owned = openCodeServers[agent.rootChatID],
              await owned.server.interrupt(agent.providerAgentID) else { return false }
        let event = ProviderAgentEvent(sessionID: owned.session, agentID: agent.providerAgentID, status: .cancelled)
        await ingest([event], chatID: agent.rootChatID, workspaceID: agent.workspaceID, provider: agent.provider)
        return true
    }

    public func refreshAgentInventory(_ chatID: String) async {
        guard inventoryRefreshes.insert(chatID).inserted else { return }
        defer { inventoryRefreshes.remove(chatID) }
        guard let chat = conversations[chatID] else { return }
        if let owned = openCodeServers[chatID] {
            if let events = await owned.server.inventory(root: owned.session), openCodeServers[chatID]?.run == owned.run {
                let waiting = openCodePermissionWaits[owned.run] ?? []
                let updated = events.map { observation in
                    var event = observation
                    if event.status == .working && waiting.contains(event.agentID) { event.status = .attention }
                    return event
                }
                await ingest(updated, chatID: chatID, workspaceID: chat.workspaceID, provider: .opencode)
            }
            return
        }
        guard chat.provider != .claude, let root = chat.cliSessionID, let executable = discovery.locate(chat.provider) else { return }
        var request = AgentRunRequest(provider: chat.provider, prompt: "", workingDirectory: URL(fileURLWithPath: chat.workingDirectory), mode: .chat)
        if let configurator {
            let location = await configurator(chat)
            request.sandbox = location.sandbox
            request.extraEnvironment = location.environment
        }
        let recovered: [ProviderAgentEvent]?
        if chat.provider == .codex {
            recovered = await CodexAgentInventory.load(root: root, request: request, executable: executable, searchPath: discovery.searchPaths)
        } else if request.sandbox != nil,
                  case .success(let observer) = await OpenCodeAgentServer.start(request: request, executable: executable, searchPath: discovery.searchPaths) {
            recovered = await observer.inventory(root: root)
            observer.close()
        } else { return }
        if let recovered, conversations[chatID]?.cliSessionID == root {
            await ingest(recovered, chatID: chatID, workspaceID: chat.workspaceID, provider: chat.provider)
        }
    }

    private func ingest(_ events: [ProviderAgentEvent], chatID: String, workspaceID: String?, provider: CLIProvider) async {
        guard conversations[chatID] != nil, !events.isEmpty else { return }
        if await agentRegistry.apply(events, chatID: chatID, workspaceID: workspaceID, provider: provider) {
            emit(.agentsUpdated(chatID: chatID))
        }
    }

    private func monitorInventory(chatID: String, provider: CLIProvider, runID: UUID) async {
        while observationRuns[chatID]?[provider] == runID {
            await refreshAgentInventory(chatID)
            try? await Task.sleep(for: .seconds(10))
        }
    }

    private func startInventory(chatID: String, provider: CLIProvider, session: String, runID: UUID, server: OpenCodeAgentServer?) {
        guard observationRuns[chatID]?[provider] == runID else { return }
        if let server {
            openCodeServers[chatID] = (runID, session, server)
            processObserver?()
            Task { [weak self] in
                await server.followPermissions(root: session) { [weak self] event in
                    await self?.observeOpenCodePermission(chatID: chatID, runID: runID, event: event)
                }
            }
        }
        Task { [weak self] in await self?.monitorInventory(chatID: chatID, provider: provider, runID: runID) }
    }

    private func observeOpenCodePermission(chatID: String, runID: UUID, event: ProviderAgentEvent) async {
        guard openCodeServers[chatID]?.run == runID, let chat = conversations[chatID] else { return }
        if event.status == .attention { openCodePermissionWaits[runID, default: []].insert(event.agentID) }
        else { openCodePermissionWaits[runID]?.remove(event.agentID) }
        await ingest([event], chatID: chatID, workspaceID: chat.workspaceID, provider: .opencode)
    }

    private func clearPermissionWaits(_ runID: UUID) { openCodePermissionWaits[runID] = nil }

    private func endObservation(chatID: String, provider: CLIProvider, runID: UUID, sessions: Set<String>) async {
        guard observationRuns[chatID]?[provider] == runID else { return }
        if !sessions.isEmpty && (provider == .codex || openCodeServers[chatID]?.run == runID) {
            await refreshAgentInventory(chatID)
            for _ in 0..<6 {
                guard observationRuns[chatID]?[provider] == runID,
                      await agentRegistry.list(chatID: chatID).contains(where: {
                          $0.provider == provider && sessions.contains($0.providerSessionID) && $0.status == .working
                      }) else { break }
                try? await Task.sleep(for: .seconds(5))
                await refreshAgentInventory(chatID)
            }
        }
        guard observationRuns[chatID]?[provider] == runID else { return }
        observationRuns[chatID]?[provider] = nil
        if openCodeServers[chatID]?.run == runID { openCodeServers[chatID] = nil }
        for session in sessions where observationRuns[chatID]?[provider] == nil {
            if await agentRegistry.disconnected(chatID: chatID, provider: provider, sessionID: session) {
                emit(.agentsUpdated(chatID: chatID))
            }
        }
    }

    /// The run is over, so its reply can't still be working.
    private func settleEnded(_ id: String, replyID: String, run: AgentRun) async {
        guard activeReply[id] == replyID, running[id] === run else { return }
        await finish(id, replyID: replyID, result: .failed(AgentFailure(.unknown, "The agent stopped without finishing its reply.")))
    }

    /// Nobody is there to press Stop in a run no one is watching, so one that
    /// gives no sign at all for this long is restarted once, then fails.
    private func stopUnattendedStart(_ id: String, replyID: String) async {
        guard let isUnattended, let chat = conversations[id], await isUnattended(chat),
              activeReply[id] == replyID, let run = running[id],
              let reply = conversations[id]?.messages.first(where: { $0.id == replyID }),
              reply.text.isEmpty, reply.tools.isEmpty, reply.steps?.isEmpty != false,
              reply.progress == nil || reply.progress == .connected || reply.progress == .quiet else { return }
        activeReply[id] = nil
        run.cancel()
        await finish(id, replyID: replyID, result: .failed(AgentFailure(.processCrashed,
            "\(Self.providerName(reply.provider ?? chat.provider)) gave no sign of starting in \(Int(unattendedStart / 60)) minutes, so Lima stopped it.")))
    }

    /// Says that the provider hasn't answered yet. A slow model looks just
    /// like a stuck one, so the run carries on: you decide whether to stop it.
    private func noteQuietStart(_ id: String, replyID: String) {
        guard activeReply[id] == replyID, running[id]?.isRunning == true, var conversation = conversations[id],
              let index = conversation.messages.firstIndex(where: { $0.id == replyID }) else { return }
        let reply = conversation.messages[index]
        guard reply.text.isEmpty, reply.tools.isEmpty, reply.steps?.isEmpty != false,
              reply.progress == nil || reply.progress == .connected else { return }
        conversation.messages[index].progress = .quiet
        conversations[id] = conversation
        emit(.updated(conversation))
    }

    private func handle(_ event: AgentStreamEvent, conversationID id: String, replyID: String) async {
        guard activeReply[id] == replyID, var conversation = conversations[id], let index = conversation.messages.firstIndex(where: { $0.id == replyID }) else { return }
        switch event {
        case .providerAgents, .backgroundTasks: break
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
            guard var steps = conversation.messages[index].steps,
                  let step = steps.lastIndex(where: { !$0.tool.hasPrefix("provider_diagnostic: ") }) else { return }
            steps[step].added = (steps[step].added ?? 0) + added
            steps[step].removed = (steps[step].removed ?? 0) + removed
            conversation.messages[index].steps = steps
            conversations[id] = conversation
            emit(.updated(conversation))
        case .image(let data, let type):
            guard let mediaID = saveMedia(data, type: type, conversationID: id) else { return }
            var steps = conversation.messages[index].steps ?? []
            let step = steps.lastIndex { !$0.tool.hasPrefix("provider_diagnostic: ") } ?? steps.endIndex
            if step == steps.endIndex { steps.append(ChatStep(tool: "Image")) }
            steps[step].images = Array(((steps[step].images ?? []) + [mediaID]).suffix(12))
            conversation.messages[index].steps = steps
            conversations[id] = conversation
            emit(.updated(conversation))
        case .diagnostic(let message):
            let entry = ChatStep(tool: "provider_diagnostic: \(message)")
            var steps = conversation.messages[index].steps ?? []
            guard !steps.contains(entry), steps.lazy.filter({ $0.tool.hasPrefix("provider_diagnostic: ") }).prefix(12).count < 12 else { return }
            steps.append(entry)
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
            await finish(id, replyID: replyID, result: event)
        }
    }

    // MARK: Background work between turns

    static func waitNote(_ text: String) -> String { "\n\n_\(text)_" }

    private func noteBackgroundTasks(_ id: String, runID: UUID, tasks: [String]) {
        pendingTasks[runID] = tasks
        guard !tasks.isEmpty, waitingRuns[id]?.runID == runID, var conversation = conversations[id], conversation.waitingFor != nil else { return }
        conversation.waitingFor?.tasks = tasks
        conversations[id] = conversation
        emit(.updated(conversation))
    }

    /// A reply is about to complete. If its CLI still has background work,
    /// the chat waits for the follow-up turn instead of ending there.
    private func holdForBackground(_ id: String, runID: UUID, run: AgentRun, replyID: String) {
        guard activeReply[id] == replyID, let tasks = pendingTasks[runID], !tasks.isEmpty, run.isRunning else { return }
        waitingRuns[id] = (runID, run)
        let minutes = limits.maxMinutes
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Double(minutes) * 60))
            await self?.stopWaiting(id, runID: runID, reason: "Lima stopped waiting after \(minutes) minutes without a follow-up. Send “continue” to have the agent check the results.")
        }
    }

    private func stopWaiting(_ id: String, runID: UUID, reason: String) {
        guard let waiting = waitingRuns[id], waiting.runID == runID else { return }
        stoppedWaiting[runID] = reason
        waiting.run.cancel()
    }

    /// The CLI started its follow-up turn: a new reply, below the one that waited.
    private func resumeAfterBackground(_ id: String, runID: UUID) async -> String? {
        // A run told to stop can still send a late event; it stays stopped.
        guard waitingRuns[id]?.runID == runID, stoppedWaiting[runID] == nil, var conversation = conversations[id] else { return nil }
        let waiting = waitingRuns.removeValue(forKey: id)!
        let previous = conversation.messages.first { $0.id == conversation.waitingFor?.replyID } ?? conversation.messages.last { $0.role == .assistant }
        var reply = ChatMessage(id: UUID().uuidString, role: .assistant, text: "", createdAt: Self.now(), status: .streaming, error: nil, tools: [])
        reply.provider = previous?.provider ?? conversation.provider
        reply.model = previous?.model
        reply.effort = previous?.effort
        reply.notice = "Background work finished, so the agent picked up where it left off."
        reply.progress = .thinking
        conversation.waitingFor = nil
        let position = conversation.messages.firstIndex { $0.role == .user && $0.status == .queued } ?? conversation.messages.endIndex
        conversation.messages.insert(reply, at: position)
        activeReply[id] = reply.id
        running[id] = waiting.run
        try? await save(conversation)
        processObserver?()
        let replyID = reply.id
        let minutes = limits.maxMinutes
        let seconds = Double(minutes) * minute
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            await self?.stopForLimit(id, replyID: replyID, reason: "it ran for \(minutes) minutes, the most one run may take.")
        }
        return replyID
    }

    /// The CLI exited. If the chat was still waiting on it, say so on the
    /// reply that waited, and run anything queued behind it.
    private func backgroundRunEnded(_ id: String, runID: UUID) async {
        pendingTasks[runID] = nil
        let stopped = stoppedWaiting.removeValue(forKey: runID)
        guard waitingRuns[id]?.runID == runID else { return }
        waitingRuns[id] = nil
        guard var conversation = conversations[id] else { return }
        let note = stopped ?? "The agent's background work ended without a follow-up from the agent. Send “continue” to have it check the results."
        if !note.isEmpty, let wait = conversation.waitingFor, let index = conversation.messages.firstIndex(where: { $0.id == wait.replyID }) {
            conversation.messages[index].text += Self.waitNote(note)
        }
        conversation.waitingFor = nil
        try? await save(conversation)
        if running[id] == nil, activeReply[id] == nil, var queue = queues[id], !queue.isEmpty {
            let next = queue.removeFirst()
            queues[id] = queue
            try? await startTurn(id, userMessageID: next)
        }
    }

    private func finishTurn(_ id: String, replyID: String, result: AgentStreamEvent) async throws {
        guard var conversation = conversations[id], var index = conversation.messages.firstIndex(where: { $0.id == replyID }) else {
            if activeReply[id] == replyID { activeReply[id] = nil; running[id] = nil }
            return
        }
        switch result {
        case .completed(let text):
            if !text.isEmpty { conversation.messages[index].text = text }
            conversation.messages[index].status = .complete
            if let waiting = waitingRuns[id] {
                conversation.waitingFor = BackgroundWait(tasks: pendingTasks[waiting.runID] ?? [], since: Self.now(), replyID: replyID)
            }
            let outside = changesOutside(conversation.messages[index].tools, folder: conversation.workingDirectory)
            conversation.messages[index].outside = outside.isEmpty ? nil : outside
        case .failed(let failure):
            if failure.kind == .rateLimited {
                if try await switchProvider(&conversation, replyIndex: index, failure: failure) { return }
                // Looking for another provider takes a while. Saving the chat
                // as it was before could turn Autonomous mode back on.
                guard let latest = conversations[id], let current = latest.messages.firstIndex(where: { $0.id == replyID }) else { return }
                conversation = latest
                index = current
            }
            let reply = conversation.messages[index]
            // OpenCode has already tried an unreachable provider for over a minute.
            if (failure.kind == .processCrashed || (failure.kind == .connection && reply.provider != .opencode)),
               reply.recovered != true, reply.text.isEmpty, reply.tools.isEmpty,
               reply.steps?.allSatisfy({ $0.tool.hasPrefix("provider_diagnostic: ") }) != false,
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

        // Queued messages wait for the follow-up, so two runs never share a session.
        if waitingRuns[id] == nil, var queue = queues[id], !queue.isEmpty {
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
