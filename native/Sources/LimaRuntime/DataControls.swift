import Foundation
import LimaProtocol
import LimaStorage

/// Settings → Data & Backup: what each kind of data Lima keeps holds, and
/// deleting one kind at a time, and checking a backup before restoring it.
/// Only Lima's own windows reach these (never an app over MCP).
///
///   notes           every note, the trash included (a backup is taken first)
///   timeline        Browsing Rewind: closed and cleared pages and their pictures
///   clipboard       clipboard history, pinned items included
///   automationRuns  each automation's run history (the automations stay)
///   mcpActivity     the log of what connected apps did
enum DataCategory: String, CaseIterable, Sendable {
    case notes, timeline, clipboard, automationRuns, mcpActivity
}

extension Runtime {
    /// [{ id, count, bytes? }] for each category.
    func dataCategories() async throws -> JSONValue {
        var out: [JSONValue] = []
        for category in DataCategory.allCases {
            var row: [String: JSONValue] = ["id": .string(category.rawValue)]
            switch category {
            case .notes:
                row["count"] = .number(Double(await notes.all().count))
            case .timeline:
                try await browsingTimeline.load()
                let usage = await browsingTimeline.usage()
                row["count"] = usage["entries"] ?? .number(0)
                row["bytes"] = usage["bytes"] ?? .number(0)
            case .clipboard:
                row["count"] = .number(Double(try await store.count(collection: ClipboardHistory.collection)))
            case .automationRuns:
                row["count"] = .number(Double(await automations().reduce(0) { $0 + ($1.runs?.count ?? 0) }))
            case .mcpActivity:
                row["count"] = .number(Double(try await store.count(collection: MCPAccess.activityCollection)))
            }
            out.append(.object(row))
        }
        return .array(out)
    }

    /// Deletes one category. Notes are backed up first; the result names the
    /// backup so Settings can say how to get them back.
    func deleteData(_ category: DataCategory) async throws -> JSONValue {
        switch category {
        case .notes:
            let backup = try await Snapshots.take(store: store, data: paths.data, force: true)
            var deleted = 0
            for note in await notes.all() {
                try await notes.delete(note.id)
                deleted += 1
            }
            return .object(["deleted": .number(Double(deleted)), "backup": backup.map { .string($0.lastPathComponent) } ?? .null])
        case .timeline:
            try await browsingTimeline.deleteAll()
            broadcast("browsing.changed", .object([:]))
        case .clipboard:
            try await clipboardHistory.clear(keepPinned: false)
        case .automationRuns:
            for var automation in await automations() where !(automation.runs ?? []).isEmpty {
                automation.runs = []
                try await store.put(automation, collection: Self.automationsCollection, id: automation.id)
            }
            broadcast("automation.changed", .object([:]))
        case .mcpActivity:
            for info in try await store.info(collection: MCPAccess.activityCollection) {
                try await store.delete(collection: MCPAccess.activityCollection, id: info.id)
            }
            broadcast("mcp.activity", .object([:]))
        }
        return .object(["deleted": .bool(true)])
    }

    /// Checks one backup: SQLite's integrity check, then every record and
    /// attachment opened with this Mac's key.
    func verifySnapshot(_ name: String) async throws -> JSONValue {
        guard Snapshots.isSnapshotName(name), let folder = Snapshots.list(paths.data).first(where: { $0.lastPathComponent == name }) else {
            throw BridgeError(.badRequest, "That backup no longer exists.")
        }
        // An incremental backup is checked as the complete store it rebuilds.
        let fm = FileManager.default
        var checked = folder
        let rebuilt = Snapshots.folder(paths.data).appendingPathComponent(".verify-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: rebuilt) }
        if !SnapshotChain.isFull(folder) {
            guard SnapshotChain.isIncremental(folder) else { throw BridgeError(.badRequest, "That backup is missing its database.") }
            do { try SnapshotChain.materialize(folder, into: rebuilt) } catch {
                return .object(["ok": .bool(false), "databaseOK": .bool(false), "records": .number(0), "unreadableRecords": .number(0),
                                "attachments": .number(0), "unreadableAttachments": .number(0), "incremental": .bool(true),
                                "problem": .string(String(describing: error))])
            }
            checked = rebuilt
        }
        let database = checked.appendingPathComponent("lima.db")
        guard fm.fileExists(atPath: database.path) else { throw BridgeError(.badRequest, "That backup is missing its database.") }
        let blobs = checked.appendingPathComponent("blobs")
        let result = try store.verify(database: database, attachments: fm.fileExists(atPath: blobs.path) ? blobs : nil)
        return .object(["ok": .bool(result.ok), "databaseOK": .bool(result.databaseOK), "records": .number(Double(result.records)),
                        "unreadableRecords": .number(Double(result.unreadableRecords)), "attachments": .number(Double(result.attachments)),
                        "unreadableAttachments": .number(Double(result.unreadableAttachments)),
                        "incremental": .bool(checked != folder)])
    }

    func registerDataControls() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
        }
        register("data.categories") { [unowned self] _, context in
            try userOnly(context)
            return try await self.dataCategories()
        }
        register("data.deleteCategory") { [unowned self] params, context in
            try userOnly(context)
            guard let category = DataCategory(rawValue: try params.string("category")) else { throw BridgeError(.badRequest, "Lima doesn't keep that kind of data.") }
            return try await self.deleteData(category)
        }
        register("storage.verifySnapshot") { [unowned self] params, context in
            try userOnly(context)
            return try await self.verifySnapshot(try params.string("name"))
        }
    }
}
