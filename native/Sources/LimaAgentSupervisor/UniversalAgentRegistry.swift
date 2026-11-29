import Foundation
import LimaStorage

public struct TrackedAgent: Codable, Equatable, Sendable {
    public let id: String
    public let rootChatID: String
    public let provider: CLIProvider
    public let providerSessionID: String
    public let providerAgentID: String
    public var parentAgentID: String
    public var workspaceID: String?
    public var name: String
    public var objective: String?
    public var status: TrackedAgentStatus
    public var createdAt: Double
    public var lastActivityAt: Double
    public var completedAt: Double?
    public var activity: [AgentActivity] = []
}

public struct UnattributedAgentActivity: Codable, Equatable, Sendable {
    public let id: String
    public let chatID: String
    public let provider: CLIProvider
    public let sessionID: String
    public var activity: [AgentActivity]
}

public actor UniversalAgentRegistry {
    private static let collection = "provider-agents"
    private static let unattributedCollection = "provider-unattributed"
    private let store: EncryptedStore
    private var records: [String: TrackedAgent]
    private var unidentified: [String: UnattributedAgentActivity]

    init(store: EncryptedStore) async throws {
        self.store = store
        let unknown = try await store.all(UnattributedAgentActivity.self, collection: Self.unattributedCollection)
        unidentified = Dictionary(uniqueKeysWithValues: unknown.map { ($0.id, $0) })
        let saved = try await store.all(TrackedAgent.self, collection: Self.collection)
        records = Dictionary(uniqueKeysWithValues: saved.map { agent in
            var recovered = agent
            if !recovered.status.isTerminal { recovered.status = .disconnected }
            return (recovered.id, recovered)
        })
    }

    public func list(chatID: String? = nil) -> [TrackedAgent] {
        records.values.filter { chatID == nil || $0.rootChatID == chatID }
            .sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    public func get(_ id: String) -> TrackedAgent? { records[id] }
    public func unattributed() -> [UnattributedAgentActivity] { Array(unidentified.values) }

    private static func identity(chat: String, provider: CLIProvider, session: String, agent: String) -> String {
        "provider:" + [chat, provider.rawValue, session, agent].map { "\($0.utf8.count):\($0)" }.joined()
    }

    func apply(_ events: [ProviderAgentEvent], chatID: String, workspaceID: String?, provider: CLIProvider) async -> Bool {
        var changed: [String: TrackedAgent] = [:]
        var changedUnknown: [String: UnattributedAgentActivity] = [:]
        for event in events {
            guard event.agentID.utf8.count <= 512,
                  !event.sessionID.isEmpty, event.sessionID.utf8.count <= 512 else { continue }
            let id = Self.identity(chat: chatID, provider: provider, session: event.sessionID, agent: event.agentID)
            let previous = records[id]
            if event.agentID.isEmpty || (previous == nil && !event.discoversAgent) {
                guard let activity = event.activity.map(Self.normalized) else { continue }
                let unknownID = Self.identity(chat: chatID, provider: provider, session: event.sessionID, agent: "")
                var unknown = unidentified[unknownID] ?? .init(id: unknownID, chatID: chatID, provider: provider, sessionID: event.sessionID, activity: [])
                guard !unknown.activity.contains(where: { $0.id == activity.id && $0.kind == activity.kind }) else { continue }
                unknown.activity = Array((unknown.activity + [activity]).suffix(150))
                unidentified[unknownID] = unknown
                changedUnknown[unknownID] = unknown
                continue
            }
            let parent = event.parentID.flatMap { $0 == event.agentID || $0.utf8.count > 512 ? nil : $0 }
                .map { Self.identity(chat: chatID, provider: provider, session: event.sessionID, agent: $0) }
            let now = Date().timeIntervalSince1970 * 1000
            var record = previous ?? TrackedAgent(id: id, rootChatID: chatID, provider: provider,
                providerSessionID: event.sessionID, providerAgentID: event.agentID,
                parentAgentID: parent ?? chatID, workspaceID: workspaceID, name: "Subagent",
                status: .discovered, createdAt: now, lastActivityAt: now)
            if let parent { record.parentAgentID = parent }
            if let name = event.name, !name.isEmpty { record.name = String(name.prefix(160)) }
            if let objective = event.objective { record.objective = String(objective.prefix(4000)) }
            if let status = event.status, status != .discovered || record.status == .disconnected {
                if !record.status.isTerminal || status == .working || status == .queued {
                    record.status = status
                    record.completedAt = status.isTerminal ? (record.completedAt ?? now) : nil
                }
            }
            if let activity = event.activity.map(Self.normalized),
               !record.activity.contains(where: { $0.id == activity.id && $0.kind == activity.kind }) {
                record.activity = Array((record.activity + [activity]).suffix(150))
            }
            guard record != previous else { continue }
            record.lastActivityAt = now
            records[id] = record
            changed[id] = record
        }
        for (id, record) in changed {
            // Each encrypted store write is submitted before this actor yields again.
            guard records[id] == record else { continue }
            try? await store.put(record, collection: Self.collection, id: id)
        }
        for (id, unknown) in changedUnknown where unidentified[id] == unknown {
            try? await store.put(unknown, collection: Self.unattributedCollection, id: id)
        }
        return !changed.isEmpty || !changedUnknown.isEmpty
    }

    private static func normalized(_ activity: AgentActivity) -> AgentActivity {
        var value = activity
        value.id = String(value.id.prefix(320))
        value.title = String(value.title.prefix(160))
        value.detail = value.detail.map { String($0.prefix(8000)) }
        value.resources = Array(value.resources.prefix(40)).map { String($0.prefix(2048)) }
        return value
    }

    func disconnected(chatID: String, provider: CLIProvider, sessionID: String) async -> Bool {
        let active = records.values.filter {
            $0.rootChatID == chatID && $0.provider == provider && $0.providerSessionID == sessionID &&
            !$0.status.isTerminal && $0.status != .disconnected
        }
        return await apply(active.map { ProviderAgentEvent(sessionID: $0.providerSessionID, agentID: $0.providerAgentID, status: .disconnected) },
                           chatID: chatID, workspaceID: nil, provider: provider)
    }

    func remove(chatID: String) async {
        for id in unidentified.values.filter({ $0.chatID == chatID }).map(\.id) {
            unidentified.removeValue(forKey: id)
            try? await store.delete(collection: Self.unattributedCollection, id: id)
        }
        for id in records.values.filter({ $0.rootChatID == chatID }).map(\.id) {
            records.removeValue(forKey: id)
            try? await store.delete(collection: Self.collection, id: id)
        }
    }
}
