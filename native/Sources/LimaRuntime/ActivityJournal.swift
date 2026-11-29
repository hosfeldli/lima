import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// The agent activity journal: an append-only record of what agents did —
/// which resource, when, with what result — and whether it can be undone.
/// Supported changes keep a snapshot of the resource from before, so Agent
/// Rewind can restore it; a restore first checks nobody changed the resource
/// since, and never claims an outside action (an email, a form, a purchase,
/// a publish) can be taken back.
struct JournalAction: Codable, Equatable, Sendable {
    struct ProviderCheckpoint: Codable, Equatable, Hashable, Sendable {
        var chatID: String
        var sessionID: String
        var agentID: String
        var toolID: String
    }

    enum Reversibility: String, Codable, Sendable {
        /// Nothing changed (read a page, ran a read-only command).
        case historyOnly
        /// Lima can restore it.
        case reversible
        /// It happened outside Lima; whether it can be undone depends on that service.
        case external
        /// Can't be undone (sent, bought, deleted outside Lima).
        case irreversible
        /// Needs its own reviewed rollback (published software).
        case rollback
    }

    struct Resource: Codable, Equatable, Sendable {
        var type: String
        var id: String
        var title: String
    }

    var id: String
    var at: Double
    /// The workspace (or chat) the work belongs to.
    var taskId: String?
    var agent: String
    var agentName: String
    var kind: String
    var summary: String
    var resource: Resource
    var result: String
    var reversibility: Reversibility
    var permission: String?
    /// Snapshot IDs and content hashes.
    var before: String?
    var beforeHash: String?
    var afterHash: String?
    /// How to undo it: restoreNote, untrashNote, archiveNote, restoreFile, reopenTab.
    var recovery: String?
    var restoredAt: Double?
    /// Done under a chat's Autonomous mode (no approval asked).
    var autonomous: Bool? = nil
    var providerCheckpoint: ProviderCheckpoint? = nil
}

struct JournalSnapshot: Codable, Sendable {
    var id: String
    var content: String
}

actor ActivityJournal {
    static let collection = "journal"
    static let snapshots = "journalSnapshots"
    static let keep = 5000
    private let store: EncryptedStore
    var onRecord: (@Sendable (JournalAction) -> Void)?

    init(store: EncryptedStore) { self.store = store }

    func setOnRecord(_ handler: @escaping @Sendable (JournalAction) -> Void) { onRecord = handler }

    static func hash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult
    func record(_ action: JournalAction, before content: String? = nil, autonomous: Bool = false) async -> JournalAction {
        var action = action
        if autonomous { action.autonomous = true }
        if let content {
            let snapshot = JournalSnapshot(id: UUID().uuidString, content: content)
            try? await store.put(snapshot, collection: Self.snapshots, id: snapshot.id)
            action.before = snapshot.id
            action.beforeHash = Self.hash(content)
        }
        try? await store.put(action, collection: Self.collection, id: action.id)
        onRecord?(action)
        await trim()
        return action
    }

    func update(_ action: JournalAction) async {
        try? await store.put(action, collection: Self.collection, id: action.id)
    }

    func list(taskId: String? = nil, limit: Int = 300) async -> [JournalAction] {
        let all = (try? await store.all(JournalAction.self, collection: Self.collection)) ?? []
        return Array(all.filter { taskId == nil || $0.taskId == taskId }.sorted { $0.at > $1.at }.prefix(limit))
    }

    func get(_ id: String) async throws -> JournalAction {
        guard let action = try await store.get(JournalAction.self, collection: Self.collection, id: id) else { throw BridgeError(.badRequest, "That activity is no longer in the journal.") }
        return action
    }

    func snapshot(_ id: String?) async -> String? {
        guard let id else { return nil }
        return (try? await store.get(JournalSnapshot.self, collection: Self.snapshots, id: id))?.content
    }

    /// Oldest first beyond the limit; snapshots go with their records.
    private func trim() async {
        let all = ((try? await store.all(JournalAction.self, collection: Self.collection)) ?? []).sorted { $0.at > $1.at }
        guard all.count > Self.keep else { return }
        for old in all.dropFirst(Self.keep) {
            try? await store.delete(collection: Self.collection, id: old.id)
            if let before = old.before { try? await store.delete(collection: Self.snapshots, id: before) }
        }
    }
}

/// What a note looked like, for restoring it.
struct NoteSnapshot: Codable, Sendable {
    var title: String
    var markdown: String
    var blocks: [CanvasBlock]
    var connections: [CanvasConnection]

    init(_ note: Note) { title = note.title; markdown = note.markdown; blocks = note.blocks; connections = note.connections }

    /// Sorted keys: the same note always hashes the same.
    var json: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    static func from(_ json: String) -> NoteSnapshot? { json.data(using: .utf8).flatMap { try? JSONDecoder().decode(NoteSnapshot.self, from: $0) } }

    /// The edits that turn `note` back into this snapshot (one undoable step).
    func edits(from note: Note) -> [NoteEdit] {
        var edits: [NoteEdit] = []
        if note.title != title { edits.append(.setTitle(title)) }
        if note.markdown != markdown { edits.append(.setMarkdown(markdown)) }
        let wanted = Dictionary(blocks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let present = Dictionary(note.blocks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for connection in note.connections where !connections.contains(connection) { edits.append(.disconnect(id: connection.id)) }
        for block in note.blocks where wanted[block.id] == nil { edits.append(.removeBlock(id: block.id)) }
        for block in blocks {
            if let current = present[block.id] {
                if current.content != block.content { edits.append(.updateBlockContent(id: block.id, content: block.content)) }
                if (current.x, current.y, current.width, current.height) != (block.x, block.y, block.width, block.height) {
                    edits.append(.moveBlock(id: block.id, x: block.x, y: block.y, width: block.width, height: block.height))
                }
            } else { edits.append(.addBlock(block)) }
        }
        for connection in connections where !note.connections.contains(connection) { edits.append(.connect(connection)) }
        return edits
    }
}

extension Runtime {
    /// Who an agent call came from: its workspace when it has one.
    func journalAgent(_ context: CallContext) async -> (id: String, name: String, task: String?) {
        if let id = context.workspaceID, let workspace = try? await workspaces.get(id) {
            return (id, workspace.name, workspace.parentID ?? workspace.id)
        }
        return (context.origin.rawValue, Self.callerName(context.origin), nil)
    }

    /// Applies an agent's note edits and journals them with the note as it
    /// was. Your own edits aren't journaled (they're in the note's undo).
    func journaledApply(_ edits: [NoteEdit], to id: String, author: EditAuthor, baseRevision: Int? = nil, context: CallContext, summary: String? = nil) async throws -> Note {
        guard context.origin != .browser else { return try await notes.apply(edits, to: id, author: author, baseRevision: baseRevision) }
        let before = try await notes.get(id)
        let after = try await notes.apply(edits, to: id, author: author, baseRevision: baseRevision)
        let agent = await journalAgent(context)
        let snapshot = NoteSnapshot(before)
        await journal.record(JournalAction(id: UUID().uuidString, at: Date().timeIntervalSince1970 * 1000, taskId: agent.task, agent: agent.id, agentName: agent.name,
            kind: "note.edit", summary: summary ?? "Edited “\(after.title)”", resource: .init(type: "note", id: id, title: after.title), result: "done",
            reversibility: .reversible, permission: "notes:write", afterHash: ActivityJournal.hash(NoteSnapshot(after).json), recovery: "restoreNote"), before: snapshot.json,
            autonomous: await isAutonomous(context))
        return after
    }

    func journalSimple(_ context: CallContext, kind: String, summary: String, resource: JournalAction.Resource, reversibility: JournalAction.Reversibility,
                       recovery: String? = nil, permission: String? = nil, result: String = "done", before: String? = nil, afterHash: String? = nil,
                       checkpoint: JournalAction.ProviderCheckpoint? = nil) async {
        guard context.origin != .browser else { return }
        let agent = await journalAgent(context)
        await journal.record(JournalAction(id: UUID().uuidString, at: Date().timeIntervalSince1970 * 1000, taskId: agent.task, agent: agent.id, agentName: agent.name,
            kind: kind, summary: summary, resource: resource, result: result, reversibility: reversibility, permission: permission, afterHash: afterHash, recovery: recovery,
            providerCheckpoint: checkpoint), before: before,
            autonomous: await isAutonomous(context))
    }

    private static func checkpointText(_ path: String) -> String? {
        let fd = Darwin.open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW)
        guard fd >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_size <= 2_000_000,
              let bytes = try? handle.read(upToCount: 2_000_001), bytes.count <= 2_000_000 else { return nil }
        return String(data: bytes, encoding: .utf8)
    }

    func registerJournal() {
        Task { [weak self] in await self?.journal.setOnRecord { [weak self] action in self?.broadcast("journal.recorded", (try? JSONValue.from(action)) ?? .null) } }
        // The journal is yours to read and restore from.
        register("journal.list") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can read the activity journal") }
            let taskID = params.optionalString("taskId")
            let limit = params.limit("limit", default: 300, maximum: 2000)
            let agentID = params.optionalString("agentID")
            let native = await self.journal.list(taskId: taskID, limit: agentID == nil ? limit : ActivityJournal.keep)
            let attributed = await self.attributeProviderCheckpoints(native)
            let observed = await self.observedProviderChanges(taskID: taskID, checkpoints: native)
            let visible = (attributed + observed).filter { agentID == nil || $0.agent == agentID }
            return try JSONValue.from(Array(visible.sorted { $0.at > $1.at }.prefix(limit)))
        }
        // Before and after, for the review.
        register("journal.inspect") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can inspect the activity journal") }
            let id = try params.string("id")
            if id.hasPrefix("observed:") {
                guard let action = await self.observedProviderChanges(taskID: nil).first(where: { $0.id == id }) else {
                    throw BridgeError(.badRequest, "That observation is no longer available.")
                }
                return .object(["action": try JSONValue.from(action), "before": .null, "current": .null, "changedSince": .bool(false)])
            }
            let saved = try await self.journal.get(id)
            let action = await self.attributeProviderCheckpoints([saved]).first ?? saved
            let before = await self.journal.snapshot(action.before)
            var current: String?
            var changedSince = false
            switch action.recovery {
            case "restoreNote":
                if let note = try? await self.notes.get(action.resource.id) {
                    let json = NoteSnapshot(note).json
                    current = json
                    changedSince = action.afterHash != nil && ActivityJournal.hash(json) != action.afterHash
                }
            case "restoreFile":
                current = try? String(contentsOfFile: action.resource.id, encoding: .utf8)
                changedSince = current.map { ActivityJournal.hash($0) } != action.afterHash && action.afterHash != nil
            default: break
            }
            func readable(_ json: String?) -> JSONValue {
                guard let json else { return .null }
                if action.recovery == "restoreNote", let snapshot = NoteSnapshot.from(json) {
                    let cards = snapshot.blocks.map { block in ResearchBoard.card(in: block).map { "• \($0.title)" } ?? block.content }.joined(separator: "\n")
                    return .string([snapshot.title.isEmpty ? nil : "# \(snapshot.title)", snapshot.markdown.isEmpty ? nil : snapshot.markdown, cards.isEmpty ? nil : cards].compactMap { $0 }.joined(separator: "\n\n"))
                }
                return .string(String(json.prefix(200_000)))
            }
            return .object(["action": try JSONValue.from(action), "before": readable(before), "current": readable(current), "changedSince": .bool(changedSince)])
        }
        // Restores one action, or (taskId) every reversible action of a task
        // from newest to oldest. Conflicts come back for review unless forced.
        register("journal.restore") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can restore from the activity journal") }
            let force = params?["force"]?.boolValue == true
            var targets: [JournalAction]
            if let task = params.optionalString("taskId") { targets = await self.journal.list(taskId: task, limit: 2000).filter { $0.reversibility == .reversible && $0.restoredAt == nil } }
            else { targets = [try await self.journal.get(try params.string("id"))] }
            var restored: [String] = [], conflicts: [JSONValue] = [], browserSteps: [JSONValue] = [], skipped: [JSONValue] = []
            // The oldest change to each resource is what "before the task" means.
            if params.optionalString("taskId") != nil {
                var seen = Set<String>()
                targets = targets.sorted { $0.at < $1.at }.filter { seen.insert("\($0.resource.type):\($0.resource.id)").inserted }
            }
            for action in targets {
                guard action.reversibility == .reversible, action.restoredAt == nil else {
                    skipped.append(.object(["id": .string(action.id), "reason": .string(action.reversibility == .reversible ? "already restored" : "this can't be undone from Lima")]))
                    continue
                }
                switch action.recovery {
                case "restoreNote":
                    guard let json = await self.journal.snapshot(action.before), let snapshot = NoteSnapshot.from(json) else { skipped.append(.object(["id": .string(action.id), "reason": .string("the saved version is gone")])); continue }
                    let note = try await self.notes.get(action.resource.id)
                    if !force, action.afterHash != nil, params.optionalString("taskId") == nil, ActivityJournal.hash(NoteSnapshot(note).json) != action.afterHash {
                        conflicts.append(.object(["id": .string(action.id), "title": .string(note.title)])); continue
                    }
                    let edits = snapshot.edits(from: note)
                    if !edits.isEmpty { _ = try await self.notes.apply(edits, to: note.id, author: .user) }
                case "untrashNote":
                    _ = try await self.notes.restore(action.resource.id)
                case "restoreFile":
                    guard let before = await self.journal.snapshot(action.before) else { skipped.append(.object(["id": .string(action.id), "reason": .string("the saved version is gone")])); continue }
                    let current = (try? String(contentsOfFile: action.resource.id, encoding: .utf8))
                    if !force, let current, action.afterHash.map({ ActivityJournal.hash(current) != $0 }) ?? true {
                        conflicts.append(.object(["id": .string(action.id), "title": .string((action.resource.id as NSString).lastPathComponent)])); continue
                    }
                    // What's there now is journaled too, so the restore can be undone.
                    if let current {
                        await self.journal.record(JournalAction(id: UUID().uuidString, at: Date().timeIntervalSince1970 * 1000, taskId: action.taskId, agent: "user", agentName: "You",
                            kind: "file.restore", summary: "Restored \((action.resource.id as NSString).lastPathComponent)", resource: action.resource, result: "done",
                            reversibility: .reversible, afterHash: ActivityJournal.hash(before), recovery: "restoreFile"), before: current)
                    }
                    try before.write(toFile: action.resource.id, atomically: true, encoding: .utf8)
                case "archiveNote", "reopenTab":
                    // Done by the browser (bookmarks and tabs live there).
                    browserSteps.append(.object(["id": .string(action.id), "recovery": .string(action.recovery ?? ""), "resource": try JSONValue.from(action.resource)]))
                default:
                    skipped.append(.object(["id": .string(action.id), "reason": .string("no automatic restore for this")])); continue
                }
                var done = action
                done.restoredAt = Date().timeIntervalSince1970 * 1000
                await self.journal.update(done)
                restored.append(action.id)
            }
            return .object(["restored": .array(restored.map(JSONValue.string)), "conflicts": .array(conflicts), "browser": .array(browserSteps), "skipped": .array(skipped)])
        }
        // An agent's own task history (summaries only, no saved content).
        register("journal.agentList") { [unowned self] _, context in
            guard context.origin == .mcp, let id = context.workspaceID, let workspace = try? await self.workspaces.get(id) else {
                throw BridgeError(.notAuthorized, "only a workspace agent reads its own task's history")
            }
            return try JSONValue.from(await self.journal.list(taskId: workspace.parentID ?? workspace.id, limit: 200).map { action -> JournalAction in
                var action = action
                action.before = nil
                return action
            })
        }
        // An agent proposes undoing one of its task's steps; you decide.
        register("journal.proposeRestore") { [unowned self] params, context in
            guard context.origin == .mcp, let id = context.workspaceID, let workspace = try? await self.workspaces.get(id) else {
                throw BridgeError(.notAuthorized, "only a workspace agent proposes restoring its own steps")
            }
            let action = try await self.journal.get(try params.string("id"))
            guard action.taskId == (workspace.parentID ?? workspace.id) else { throw BridgeError(.notAuthorized, "that step belongs to another task") }
            guard action.reversibility == .reversible else { throw BridgeError(.badRequest, "That step can't be undone from Lima (\(action.reversibility.rawValue)).") }
            _ = try await self.approveAction(context, question: "Undo “\(action.summary)”?",
                facts: [.init(label: "Restores", value: action.resource.title), .init(label: "Why", value: String((params.optionalString("reason") ?? "Asked by the agent").prefix(300)))],
                detail: "Lima restores the earlier version as a new one; what's there now stays in history.", risk: "access")
            guard let restore = self.handler("journal.restore") else { return .null }
            return try await restore(.object(["id": .string(action.id)]), CallContext(client: nil, origin: .browser))
        }
        // From an agent's PreToolUse hook (`lima-host guard`): a file it's
        // about to change (inside its workspace), or a shell command.
        register("journal.agentStep") { [unowned self] params, context in
            guard context.origin == .mcp, let id = context.workspaceID, let workspace = try? await self.workspaces.get(id) else {
                throw BridgeError(.notAuthorized, "only a workspace agent records its own steps")
            }
            let folder = URL(fileURLWithPath: workspace.directory).standardizedFileURL.resolvingSymlinksInPath().path
            switch try params.string("step") {
            case "file":
                let raw = try params.string("path")
                let path = URL(fileURLWithPath: raw.hasPrefix("/") ? raw : folder + "/" + raw).standardizedFileURL.resolvingSymlinksInPath().path
                guard path.hasPrefix(folder + "/") else { return .null }
                let existing = Self.checkpointText(path)
                let checkpoint: JournalAction.ProviderCheckpoint?
                if workspace.provider == .claude, let chatID = workspace.conversationID,
                   let sessionID = params.optionalString("session_id"), sessionID.utf8.count <= 512,
                   let agentID = params.optionalString("agent_id"), agentID.utf8.count <= 512,
                   let toolID = params.optionalString("tool_use_id"), toolID.utf8.count <= 512 {
                    checkpoint = .init(chatID: chatID, sessionID: sessionID, agentID: agentID, toolID: toolID)
                } else { checkpoint = nil }
                let name = (path as NSString).lastPathComponent
                if params.optionalString("phase") == "after" {
                    // An identified call must match the same agent, session,
                    // tool and file, even when other agents work concurrently.
                    let entries = await self.journal.list(taskId: workspace.parentID ?? workspace.id, limit: 300)
                    if var last = entries.first(where: {
                        $0.resource.id == path && $0.afterHash == nil && $0.kind.hasPrefix("file.") &&
                        $0.providerCheckpoint == checkpoint
                    }) {
                        last.afterHash = existing.map(ActivityJournal.hash)
                        if checkpoint != nil {
                            last.result = "Confirmed by provider"
                            if last.before != nil, last.afterHash != nil {
                                last.reversibility = .reversible
                                last.recovery = "restoreFile"
                            }
                        }
                        await self.journal.update(last)
                    }
                    return .null
                }
                await self.journalSimple(context, kind: existing == nil ? "file.create" : "file.change", summary: existing == nil ? "Created \(name)" : "Changed \(name)",
                    resource: .init(type: "file", id: path, title: name), reversibility: existing == nil || checkpoint != nil ? .historyOnly : .reversible,
                    recovery: existing == nil || checkpoint != nil ? nil : "restoreFile",
                    result: checkpoint == nil ? "done" : "Awaiting provider confirmation", before: existing, checkpoint: checkpoint)
            case "command":
                let command = String(try params.string("command").prefix(2000))
                let risk = params.optionalString("kind")
                let reversibility: JournalAction.Reversibility = switch risk {
                case "publish": .rollback
                case "upload": .external
                case "delete": .irreversible
                default: .historyOnly
                }
                // Runaway protection: the same command over and over pauses the task.
                let recent = await self.journal.list(taskId: workspace.parentID ?? workspace.id, limit: 40)
                    .filter { $0.kind == "shell.run" && $0.resource.title == String(command.prefix(120)) && $0.at > Date().timeIntervalSince1970 * 1000 - 600_000 }
                if recent.count >= 12, let task = await self.orchestrator.activeTask(forWorkspace: workspace.id) {
                    try? await self.orchestrator.pause(task.parentID ?? task.id)
                    self.broadcast("autonomy.stalled", .object(["workspaceId": .string(workspace.id), "reason": .string("It ran the same command 12 times in 10 minutes.")]))
                }
                await self.journalSimple(context, kind: "shell.run", summary: "Ran \(command.split(separator: "\n").first.map(String.init) ?? command)",
                    resource: .init(type: "command", id: UUID().uuidString, title: String(command.prefix(120))), reversibility: reversibility, permission: risk.map { "approved: \($0)" })
            default: throw BridgeError(.badRequest, "unknown step")
            }
            return .null
        }
    }
}
