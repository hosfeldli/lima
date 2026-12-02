import AppKit
import Foundation
import LimaAuthorization
import LimaContext
import LimaNotes
import LimaProtocol
import LimaSearch
import LimaStorage

extension Runtime {
    func externalMCPEnabled() async throws -> Bool {
        try await store.get(Bool.self, collection: "settings", id: "mcp.external.enabled") ?? false
    }

    func requireExternalMCP() async throws {
        guard try await externalMCPEnabled() else {
            throw BridgeError(.notAuthorized, "Enable external MCP access in Lima Settings → Integrations.")
        }
    }

    // MARK: Core

    func registerCore() {
        register("host.hello") { [unowned self] _, _ in
            .object([
                "protocol": .number(Double(limaBridgeProtocolVersion)),
                "hostVersion": .string(limaRuntimeVersion),
                "buildID": .string(RuntimeBuild.id),
                "pid": .number(Double(ProcessInfo.processInfo.processIdentifier)),
                "startedAt": .number(self.startedAt.timeIntervalSince1970 * 1000),
                "methods": .array(self.methods.map(JSONValue.string))
            ])
        }
        register("host.ping") { _, _ in .object(["pong": .bool(true), "time": .number(Date().timeIntervalSince1970)]) }
        register("host.shutdown") { [unowned self] _, context in
            // Build replacement and updates come from lima-host itself; agents can't stop the runtime.
            guard context.origin == .browser else {
                throw BridgeError(.notAuthorized, "Only Lima can stop its runtime.")
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { exit(0) }
            return .bool(true)
        }
        register("emoji.catalog") { _, _ in EmojiCatalog.groups }
        register("auth.evaluate") { params, context in
            let operation = try params.decode("operation", as: ActionOperation.self)
            let roots = (params?["projectRoots"]?.arrayValue ?? []).compactMap(\.stringValue).map { URL(fileURLWithPath: $0) }
            return try JSONValue.from(await AuthorizationBroker(projectRoots: roots).evaluate(operation))
        }
        register("storage.status") { [unowned self] _, _ in
            .object([
                "encrypted": .bool(true),
                "location": .string(self.paths.data.path),
                "notes": .number(Double(try await self.store.count(collection: NotesService.collection))),
                "conversations": .number(Double(try await self.store.count(collection: LegacyConversationExport.collection))),
                "legacyNotesMigration": (try await self.store.meta(LegacyNotesMigration.metaKey)).map(JSONValue.string) ?? .null,
                "legacyPlaintext": .array(LegacyAudit.plaintextFiles().map(JSONValue.string)),
                "schemaVersion": .number(Double(Int(try await self.store.meta(StoreSchema.key) ?? "") ?? 0)),
                "newerFormat": .bool((Int(try await self.store.meta(StoreSchema.key) ?? "") ?? 0) > StoreSchema.current),
                "snapshots": .number(Double(Snapshots.list(self.paths.data).count))
            ])
        }
        register("storage.exportRecoveryKey") { [unowned self] params, _ in
            let passphrase = try params.string("passphrase")
            let destination = params.optionalString("path")
                ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents/Lima Recovery Key.limakey").path
            let key = try (ProcessInfo.processInfo.environment["LIMA_KEY_FILE"].map { FileKeyProvider(url: URL(fileURLWithPath: $0)) as KeyProvider } ?? KeychainKeyProvider()).loadOrCreateKey()
            let envelope = try RecoveryKey.wrap(key, passphrase: passphrase)
            try JSONEncoder().encode(envelope).write(to: URL(fileURLWithPath: destination), options: [.atomic, .withoutOverwriting])
            _ = self
            return .object(["path": .string(destination)])
        }
    }

    // MARK: Approvals

    /// Explicit user approvals for exact operations.
    func registerApprovals() {
        register("auth.approve") { params, context in
            // The browser UI records an explicit user approval for one exact operation.
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "approvals come from the user interface") }
            let operation = try params.decode("operation", as: ActionOperation.self)
            return .object(["digest": .string(try ApprovalLedger.shared.approve(operation))])
        }
    }

    // MARK: Notes

    func registerNotes() {
        register("notes.list") { [unowned self] _, _ in try JSONValue.from(await self.notes.list()) }
        // Embeds in Notes show a natively fetched preview; most sites refuse to be framed.
        register("notes.linkPreview") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Link previews are for the Lima interface.") }
            return try await LinkPreviews.shared.preview(try params.string("url"))
        }
        register("notes.get") { [unowned self] params, _ in try JSONValue.from(try await self.notes.get(try params.string("id"))) }
        register("notes.create") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let kind = Note.Kind(rawValue: params.optionalString("kind") ?? "classic") ?? .classic
            let note = try await self.notes.create(title: params.optionalString("title") ?? "", kind: kind, markdown: params.optionalString("markdown") ?? "")
            return try JSONValue.from(note)
        }
        register("notes.trash") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let id = try params.string("id")
            try await self.notes.trash(id)
            return .null
        }
        register("notes.restore") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            return try JSONValue.from(try await self.notes.restore(try params.string("id")))
        }
        register("notes.syncArchived") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only the browser reports archived notes") }
            try await self.notes.syncArchived(Set(try params.decode("ids", as: [String].self)))
            return .null
        }
        register("notes.purge") { [unowned self] params, context in
            // Permanent deletion only from the user interface, only from trash.
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only the user can permanently delete notes") }
            let id = try params.string("id")
            guard try await self.notes.get(id).trashedAt != nil else { throw BridgeError(.badRequest, "move the note to trash first") }
            try await self.notes.delete(id); return .null
        }
        register("notes.apply") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let edits = try params.decode("edits", as: [NoteEdit].self)
            let author = EditAuthor(label: params.optionalString("author") ?? (context.origin == .browser ? "user" : "agent:\(context.origin.rawValue)"))
            let base = params?["baseRevision"]?.intValue
            do {
                let note = try await self.notes.apply(edits, to: try params.string("id"), author: author, baseRevision: base)
                return try JSONValue.from(note)
            } catch let error as NoteEditError {
                throw BridgeError(.badRequest, error.description)
            }
        }
        register("notes.undo") { [unowned self] params, _ in
            do { return try JSONValue.from(try await self.notes.undo(try params.string("id"), author: EditAuthor(label: params.optionalString("author") ?? "user"))) }
            catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
        }
        register("notes.redo") { [unowned self] params, _ in
            do { return try JSONValue.from(try await self.notes.redo(try params.string("id"), author: EditAuthor(label: params.optionalString("author") ?? "user"))) }
            catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
        }
        register("notes.cleanupLayout") { [unowned self] params, _ in
            try JSONValue.from(CanvasTools.cleanupLayout(try await self.notes.get(try params.string("id"))))
        }
        register("notes.generateDiagram") { [unowned self] params, _ in
            try JSONValue.from(CanvasTools.generateDiagram(try params.string("spec"), below: try await self.notes.get(try params.string("id"))))
        }
        register("notes.migrateLegacy") { [unowned self] _, _ in
            try JSONValue.from(try await LegacyNotesMigration.run(notes: self.notes, store: self.store))
        }
        register("notes.attachment.put") { [unowned self] params, _ in
            guard let data = Data(base64Encoded: try params.string("data")) else { throw BridgeError(.badRequest, "data must be base64") }
            let id = UUID().uuidString
            try await self.store.putAttachment(data, id: id)
            return .object(["id": .string(id)])
        }
        register("notes.attachment.get") { [unowned self] params, _ in
            guard let data = try await self.store.attachment(id: try params.string("id")) else { throw BridgeError(.badRequest, "attachment not found") }
            return .object(["data": .string(data.base64EncodedString())])
        }
    }

    /// MCP clients changing notes need the notes-write grant, or the user's
    /// approval in Lima at the time.
    func requireNotesWrite(_ context: CallContext) async throws {
        try await requireMCPScope("notes:write", context: context, action: "change your notes")
    }

    // MARK: Search & tools

    func registerSearch() {
        register("search.query") { [unowned self] params, context in
            let mode = context.origin == .mcp ? .everything : params.optionalString("mode").flatMap(SearchIntent.Mode.init(rawValue:))
            let source = context.origin == .mcp ? "note" : params.optionalString("source")
            var response = await self.search.search(try params.string("query"), mode: mode, limit: params.limit("limit", default: 30, maximum: 200), source: source,
                                                    notes: await self.notes.searchableIDs())
            if context.origin == .mcp {
                response.results.removeAll { $0.source != "note" }
            } else if let instant = InstantAnswers.answer(for: response.intent.query) {
                response.results.insert(instant, at: 0)
            }
            return try JSONValue.from(response)
        }
        register("search.select") { [unowned self] params, _ in
            let selections = await self.search.recordSelection(try params.string("key"), query: params.optionalString("query") ?? "")
            try await self.store.put(selections, collection: "settings", id: "search.selections")
            return .null
        }
        register("search.resetLearning") { [unowned self] _, _ in
            await self.search.resetLearning()
            try await self.store.delete(collection: "settings", id: "search.selections")
            return .null
        }
        register("search.indexTabs") { [unowned self] params, _ in
            // Open tabs from the browser (never private windows).
            let tabs = params?["tabs"]?.arrayValue ?? []
            self.search.index.removeAll(source: "tab")
            for (offset, tab) in tabs.enumerated() {
                guard let title = tab["title"]?.stringValue, let url = tab["url"]?.stringValue else { continue }
                self.search.index.upsert(SearchDocument(source: "tab", id: "\(offset):\(url)", title: title.isEmpty ? url : title, body: url,
                                                        subtitle: "Open tab · \(URL(string: url)?.host ?? url)",
                                                        timestamp: Date().timeIntervalSince1970 * 1000,
                                                        action: SearchAction("switchTab", ["url": url, "index": tab["index"]?.intValue.map(String.init) ?? ""])))
            }
            return .number(Double(tabs.count))
        }
        register("search.rebuild") { [unowned self] params, _ in
            if let source = params.optionalString("source") { self.search.index.removeAll(source: source) }
            if params.optionalString("source") == "app" || params.optionalString("source") == nil {
                for app in AppCatalog.scan() { self.search.index.upsert(app) }
            }
            return .number(Double(self.search.index.count))
        }
        // Unified capabilities: the only way any surface runs a Lima function.
        register("capabilities.list") { [unowned self] _, context in
            let all = self.capabilities.definitions.sorted { $0.rank < $1.rank }
            if context.origin == .mcp {
                return try JSONValue.from(all.filter { MCPServer.externalCapabilities.contains($0.id) && $0.mcpScope != nil })
            }
            return try JSONValue.from(all)
        }
        register("capabilities.run") { [unowned self] params, context in
            let id = try params.string("id")
            if context.origin == .mcp, !MCPServer.externalCapabilities.contains(id) {
                throw BridgeError(.notAuthorized, "This capability is unavailable to external MCP connections.")
            }
            return try await self.capabilities.run(id, input: params.optionalString("input") ?? "", runtime: self,
                                            context: context, approvalDigest: params.optionalString("approvalDigest"),
                                            executionID: params.optionalString("executionId"))
        }
        register("capabilities.execution") { [unowned self] params, context in
            await self.capabilities.execution(try params.string("executionId"), origin: context.origin) ?? .null
        }
        register("capabilities.runs") { [unowned self] params, _ in
            try JSONValue.from(self.capabilities.recentRuns(limit: params.limit("limit", default: 100, maximum: 500)))
        }
        register("system.openApp") { params, _ in
            let path = try params.string("path")
            guard path.hasSuffix(".app"), FileManager.default.fileExists(atPath: path) else { throw BridgeError(.badRequest, "not an application") }
            let configuration = NSWorkspace.OpenConfiguration()
            try await NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: configuration)
            return .null
        }
    }

    // MARK: System

    func registerSystem() {
        register("integrations.github.summary") { _, _ in try await Integrations.githubSummary() }
        register("mcp.external") { [unowned self] params, context in
            guard context.origin == .browser else {
                throw BridgeError(.notAuthorized, "Only Lima Settings can change external MCP access.")
            }
            if let enabled = params?["enabled"]?.boolValue {
                try await self.store.put(enabled, collection: "settings", id: "mcp.external.enabled")
                if !enabled {
                    MCPGrants.shared.clearSessions()
                    await self.mcpApprovals.revokeAll(self)
                }
                return .bool(enabled)
            }
            return .bool(try await self.externalMCPEnabled())
        }
        register("mcp.grants.get") { _, context in
            try Self.requireLocalSettings(context)
            return try JSONValue.from(MCPGrants.shared.scopes)
        }
        register("mcp.grants.set") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let scopes = (params?["scopes"]?.arrayValue ?? []).compactMap(\.stringValue)
            try await self.store.put(scopes, collection: "settings", id: "mcp.grants")
            MCPGrants.shared.scopes = Set(scopes)
            return .null
        }
        registerMedia()
    }
}

/// Single-use approvals recorded by the user interface for exact operations.
final class ApprovalLedger: @unchecked Sendable {
    static let shared = ApprovalLedger()
    private let lock = NSLock()
    private var approved: [String: Date] = [:]

    func digest(_ operation: ActionOperation) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        var normalized = operation
        normalized.origin = .chat // approval binds to what runs, not who asked
        return try encoder.encode(normalized).base64EncodedString()
    }

    func approve(_ operation: ActionOperation) throws -> String {
        let key = try digest(operation)
        lock.lock(); approved[key] = Date().addingTimeInterval(120); lock.unlock()
        return key
    }

    func consume(_ operation: ActionOperation) -> Bool {
        guard let key = try? digest(operation) else { return false }
        lock.lock(); defer { lock.unlock() }
        guard let expiry = approved.removeValue(forKey: key) else { return false }
        return expiry > Date()
    }
}

final class MCPGrants: @unchecked Sendable {
    static let shared = MCPGrants()
    private let lock = NSLock()
    /// Scopes the user granted every outside AI tool in Settings. Nothing by
    /// default: a fresh install asks before an outside tool reads anything.
    private var _scopes: Set<String> = []
    /// "Allow for this task": one MCP session's grants, gone when Lima quits.
    private var sessions: [String: Set<String>] = [:]
    var scopes: Set<String> {
        get { lock.lock(); defer { lock.unlock() }; return _scopes }
        set { lock.lock(); _scopes = newValue; lock.unlock() }
    }
    func allows(scope: String, session: String? = nil) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return _scopes.contains(scope) || session.map { sessions[$0]?.contains(scope) == true } == true
    }
    func grant(_ scope: String, session: String) { lock.lock(); sessions[session, default: []].insert(scope); lock.unlock() }
    func clearSessions() { lock.lock(); sessions.removeAll(); lock.unlock() }
}

enum LegacyAudit {
    /// Lima 4.x files that still hold plaintext personal data.
    static func plaintextFiles() -> [String] {
        let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Lima")
        return ["notes.json", "context-shelf.json", "dictation-conversations.json", "terminal-sessions.json", "AI"]
            .map { base.appendingPathComponent($0).path }
            .filter { FileManager.default.fileExists(atPath: $0) }
    }
}

enum RuntimeBuild {
    /// Identifies the executable build so a browser relay can replace a
    /// daemon left running from an older build.
    static let id: String = {
        let path = CommandLine.arguments[0]
        let attributes = try? FileManager.default.attributesOfItem(atPath: (path as NSString).resolvingSymlinksInPath)
        let size = (attributes?[.size] as? NSNumber)?.intValue ?? 0
        let modified = (attributes?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return "\(size)-\(Int(modified))"
    }()
}
