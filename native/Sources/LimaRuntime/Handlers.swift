import AppKit
import Foundation
import MachO
import LimaAuthorization
import LimaContext
import LimaNotes
import LimaProtocol
import LimaSearch
import LimaStorage

extension Runtime {
    /// "Let AI apps use Lima" (Settings → Integrations). Earlier per-app
    /// sign-offs are carried over to it first (MCPAccess.migrate).
    func externalMCPEnabled() async throws -> Bool {
        await mcpAccess.ready()
        return try await store.get(Bool.self, collection: "settings", id: MCPAccess.switchKey) ?? false
    }

    /// "Lima Recovery Key.limakey" in Documents, numbered if one is there.
    static func recoveryKeyDestination(documents: URL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents")) -> URL {
        var candidate = documents.appendingPathComponent("Lima Recovery Key.limakey")
        var number = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = documents.appendingPathComponent("Lima Recovery Key \(number).limakey")
            number += 1
        }
        return candidate
    }

    func requireExternalMCP() async throws {
        guard try await externalMCPEnabled() else {
            throw BridgeError(.notAuthorized, "Turn on Let AI apps use Lima in Lima's Settings → Integrations.")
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
        register("storage.exportRecoveryKey") { [unowned self] params, context in
            // Only from Settings, and only into your Documents folder: a
            // caller can't choose where a copy of the key goes.
            try Runtime.requireLocalSettings(context)
            let passphrase = try params.string("passphrase")
            let destination = Self.recoveryKeyDestination()
            let key = try (ProcessInfo.processInfo.environment["LIMA_KEY_FILE"].map { FileKeyProvider(url: URL(fileURLWithPath: $0)) as KeyProvider } ?? DeviceKeyProvider(url: self.paths.data.appendingPathComponent("device-key"))).loadOrCreateKey()
            let envelope = try RecoveryKey.wrap(key, passphrase: passphrase)
            try JSONEncoder().encode(envelope).write(to: destination, options: [.atomic, .withoutOverwriting])
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: destination.path)
            return .object(["path": .string(destination.path)])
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
        // A canvas's Arrange and stacking menus: the same edits canvas_arrange
        // and canvas_order make, returned for the page to apply (one Undo).
        register("notes.canvasArrange") { [unowned self] params, _ in
            let note = try await self.notes.get(try params.string("id"))
            let ids = params?["ids"]?.arrayValue?.compactMap(\.stringValue) ?? []
            do {
                return try JSONValue.from(try CanvasTools.arrange(note, layout: params.optionalString("layout") ?? "grid", ids: ids, frame: params.optionalString("frame"),
                                                                  columns: params?["columns"]?.intValue, gap: params?["gap"]?.doubleValue ?? 32))
            } catch let error as CanvasTools.ArrangeError { throw BridgeError(.badRequest, error.description) }
        }
        register("notes.canvasOrder") { [unowned self] params, _ in
            let note = try await self.notes.get(try params.string("id"))
            let ids = params?["ids"]?.arrayValue?.compactMap(\.stringValue) ?? []
            return try JSONValue.from(CanvasTools.restack(note, ids: ids, to: params.optionalString("to") ?? "front"))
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

    /// Notes change from Lima's own windows. Apps connected to Lima change
    /// them through the MCP gate (MCPTools), which asks first.
    func requireNotesWrite(_ context: CallContext) async throws {
        guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can change notes here.") }
    }

    // MARK: Search & tools

    func registerSearch() {
        register("search.query") { [unowned self] params, _ in
            let mode = params.optionalString("mode").flatMap(SearchIntent.Mode.init(rawValue:))
            let source = params.optionalString("source")
            var response = await self.search.search(try params.string("query"), mode: mode, limit: params.limit("limit", default: 30, maximum: 200), source: source,
                                                    notes: await self.notes.searchableIDs())
            if let instant = InstantAnswers.answer(for: response.intent.query) {
                response.results.insert(instant, at: 0)
            }
            return try JSONValue.from(response)
        }
        register("search.select") { [unowned self] params, _ in
            // Learned only while "Learn from how I organize" is on.
            _ = await self.search.recordSelection(try params.string("key"), query: params.optionalString("query") ?? "",
                                                  title: params.optionalString("title") ?? "")
            try await self.saveLearning()
            return .null
        }
        register("search.resetLearning") { [unowned self] _, _ in
            await self.search.resetLearning()
            self.learning.reset(.search)
            try await self.saveLearning()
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
        register("capabilities.list") { [unowned self] _, _ in
            try JSONValue.from(self.capabilities.definitions.sorted { $0.rank < $1.rank })
        }
        register("capabilities.run") { [unowned self] params, context in
            let id = try params.string("id")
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
        // Only from Lima's own windows (you clicked an app in Search): an
        // app that connects to Lima can't bring another app forward.
        register("system.openApp") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Apps open from Lima's own windows.") }
            let path = try params.string("path")
            // Only an installed app Search lists and Launch Services knows,
            // never any bundle path a caller names.
            guard AppCatalog.isListed(path), let id = Bundle(path: path)?.bundleIdentifier,
                  !NSWorkspace.shared.urlsForApplications(withBundleIdentifier: id).isEmpty else {
                throw BridgeError(.badRequest, "not an installed application")
            }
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
                throw BridgeError(.notAuthorized, "Only Lima Settings can change which apps connect to Lima.")
            }
            if let enabled = params?["enabled"]?.boolValue {
                await self.mcpAccess.ready()
                try await self.store.put(enabled, collection: "settings", id: MCPAccess.switchKey)
                // Settings turns it on only from the disclaimer's Turn On.
                if enabled { try await self.store.put(MCPAccess.now(), collection: "settings", id: MCPAccess.acceptedKey) }
                // Off ends every live session at once; blocks and limits stay.
                else { for client in await self.mcpAccess.endAllSessions() { client.end() } }
                self.broadcast("mcp.access.changed", .object([:]))
                return .bool(enabled)
            }
            return .bool(try await self.externalMCPEnabled())
        }
        registerMedia()
        // media.pulse.* is answered by the browser's relay (PulseRelay).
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
    /// daemon left running from an older build. It's the binary's link UUID
    /// (LC_UUID), which every build changes and code signing doesn't, so the
    /// copies of one build in Lima.app and lima-helper.app agree.
    static let id: String = linkUUID() ?? fileStamp()

    static func linkUUID() -> String? {
        guard let header = _dyld_get_image_header(0) else { return nil }
        var command = UnsafeRawPointer(header).advanced(by: MemoryLayout<mach_header_64>.size)
        for _ in 0..<header.pointee.ncmds {
            let load = command.assumingMemoryBound(to: load_command.self).pointee
            if load.cmd == UInt32(LC_UUID) {
                let uuid = command.assumingMemoryBound(to: uuid_command.self).pointee.uuid
                return UUID(uuid: uuid).uuidString
            }
            command = command.advanced(by: Int(load.cmdsize))
        }
        return nil
    }

    private static func fileStamp() -> String {
        let path = CommandLine.arguments[0]
        let attributes = try? FileManager.default.attributesOfItem(atPath: (path as NSString).resolvingSymlinksInPath)
        let size = (attributes?[.size] as? NSNumber)?.intValue ?? 0
        let modified = (attributes?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return "\(size)-\(Int(modified))"
    }
}
