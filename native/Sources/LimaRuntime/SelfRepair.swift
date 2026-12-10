import Foundation
import LimaProtocol
import LimaSearch
import LimaStorage

// MARK: Self-repair at launch
//
// Each time the runtime starts, quietly and before anything reads them:
//
//  - the store: SQLite's quick check of `store/lima.db`. A damaged database
//    is moved aside (kept in `damaged/`, never deleted) and the newest backup
//    that rebuilds whole and passes the same check takes its place. File
//    writes a kill cut short are finished or rolled back by their journal
//    (JournaledFile) when the store opens.
//  - the search index: its full-text tables must hold exactly the documents
//    it knows and every note; otherwise they're made again from the notes.
//  - the session file: checked by the browser (LimaSessionRepair), which
//    reports what it did here.
//
// Every repair is noted (`repairs.json`, the last 30) and shown in Settings →
// About → Diagnostics as "Self-repair". Nothing is sent anywhere.

struct RepairNote: Codable, Equatable, Sendable {
    var at: Double
    /// "store", "searchIndex", "session", "journal".
    var part: String
    var detail: String
}

enum RepairLog {
    static let keep = 30
    static func url(_ data: URL) -> URL { data.appendingPathComponent("repairs.json") }

    static func list(_ data: URL) -> [RepairNote] {
        guard let bytes = try? PrivateFile.readIfPresent(url(data)) else { return [] }
        return (try? JSONDecoder().decode([RepairNote].self, from: bytes)) ?? []
    }

    static func add(_ data: URL, part: String, detail: String, at: Date = Date()) {
        var notes = list(data)
        notes.append(RepairNote(at: at.timeIntervalSince1970 * 1000, part: String(part.prefix(40)), detail: String(detail.prefix(400))))
        if let bytes = try? JSONEncoder().encode(Array(notes.suffix(keep))) { try? PrivateFile.write(bytes, to: url(data)) }
        Support.record("self-repair: \(part): \(detail)")
    }

    /// Diagnostics' row: the repairs of the last 30 days.
    static func check(_ data: URL, now: Date = Date()) -> Support.Check {
        let recent = list(data).filter { now.timeIntervalSince1970 * 1000 - $0.at < 30 * 86_400_000 }
        guard let last = recent.last else {
            return Support.Check(id: "selfRepair", name: "Self-repair", state: "ok", detail: "Lima checked its data at launch and found nothing to repair.")
        }
        let when = DateFormatter.localizedString(from: Date(timeIntervalSince1970: last.at / 1000), dateStyle: .medium, timeStyle: .short)
        let more = recent.count > 1 ? " (\(recent.count) repairs in 30 days)" : ""
        return Support.Check(id: "selfRepair", name: "Self-repair", state: "warn", detail: "\(when): \(last.detail)\(more)")
    }
}

enum StoreRepair {
    static let files = ["lima.db", "lima.db-wal", "lima.db-shm"]

    /// Before the store opens: checks it and, if SQLite says it's damaged,
    /// puts the newest backup that rebuilds whole in its place. Returns the
    /// note it made, or nil when the store was fine (or absent).
    @discardableResult
    static func run(data: URL, now: Date = Date()) -> RepairNote? {
        let fm = FileManager.default
        let store = data.appendingPathComponent("store", isDirectory: true)
        let database = store.appendingPathComponent("lima.db")
        guard fm.fileExists(atPath: database.path), case .damaged(let problem) = EncryptedStore.quickCheck(database) else { return nil }

        // Keep the damaged files: they're moved, never deleted.
        let stamp = DateFormatter.snapshotStamp.string(from: now)
        let aside = data.appendingPathComponent("damaged/store-\(stamp)", isDirectory: true)
        try? fm.createDirectory(at: aside, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for name in files where fm.fileExists(atPath: store.appendingPathComponent(name).path) {
            try? fm.moveItem(at: store.appendingPathComponent(name), to: aside.appendingPathComponent(name))
        }

        var restored: String?
        for snapshot in Snapshots.list(data) {
            let rebuilt = Snapshots.folder(data).appendingPathComponent(".repair-\(UUID().uuidString)", isDirectory: true)
            defer { try? fm.removeItem(at: rebuilt) }
            guard (try? SnapshotChain.materialize(snapshot, into: rebuilt)) != nil,
                  EncryptedStore.quickCheck(rebuilt.appendingPathComponent("lima.db")) == .ok else { continue }
            do {
                try fm.moveItem(at: rebuilt.appendingPathComponent("lima.db"), to: database)
                // Attachments stay as they are; only files the backup has and
                // the store lost come back.
                restoreMissing(from: rebuilt.appendingPathComponent("blobs"), into: store.appendingPathComponent("blobs"))
                restored = snapshot.lastPathComponent
                break
            } catch { continue }
        }
        let detail = restored.map { "The data store was damaged (\(problem)). Lima restored it from the backup \($0) and kept the damaged copy." }
            ?? "The data store was damaged (\(problem)) and no backup could replace it. Lima started a new one and kept the damaged copy in \(aside.lastPathComponent)."
        RepairLog.add(data, part: "store", detail: detail, at: now)
        return RepairNote(at: now.timeIntervalSince1970 * 1000, part: "store", detail: detail)
    }

    private static func restoreMissing(from source: URL, into target: URL) {
        let fm = FileManager.default
        guard let walker = fm.enumerator(at: source, includingPropertiesForKeys: [.isDirectoryKey]) else { return }
        for case let file as URL in walker where !file.hasDirectoryPath {
            let relative = String(file.path.dropFirst(source.path.count + 1))
            let destination = target.appendingPathComponent(relative)
            guard !fm.fileExists(atPath: destination.path) else { continue }
            try? fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try? fm.copyItem(at: file, to: destination)
        }
    }
}

extension Runtime {
    /// After the store and the index are open: the journal's recoveries and
    /// the index, checked against the notes.
    func selfRepairAfterOpen() async {
        let recovered = await store.recovered
        if recovered.finished + recovered.rolledBack > 0 {
            RepairLog.add(paths.data, part: "journal",
                          detail: "Lima finished \(recovered.finished) and undid \(recovered.rolledBack) file writes cut short when it last stopped.")
        }
        if let note = await repairSearchIndex() { RepairLog.add(paths.data, part: "searchIndex", detail: note) }
    }

    /// Rebuilds the search index from the notes when its tables don't hold
    /// exactly what it knows, or it doesn't know exactly the notes there are.
    /// Returns what it did, or nil when the index was whole.
    func repairSearchIndex() async -> String? {
        let index = search.index
        let notes = await notes.all()
        let expected = Set(notes.map { "note:\($0.id)" })
        let health = index.health()
        let indexed = index.keys(source: "note")
        guard !health.ok || indexed != expected else { return nil }
        index.removeAll(source: "note")
        for note in notes { index.upsert(Self.document(for: note)) }
        index.rebuildTables()
        let after = index.health()
        return after.ok
            ? "The search index didn't match your notes (\(indexed.count) of \(expected.count) indexed). Lima rebuilt it from them."
            : "The search index was damaged and couldn't be rebuilt completely."
    }

    func registerSelfRepair() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima can do this.") }
        }
        // The browser's own checks (the session file) report here.
        register("support.repairNote") { [unowned self] params, context in
            try userOnly(context)
            let part = try params.string("part")
            guard ["session"].contains(part) else { throw BridgeError(.badRequest, "Unknown part.") }
            RepairLog.add(self.paths.data, part: part, detail: try params.string("detail"))
            return .null
        }
        register("support.repairs") { [unowned self] _, context in
            try userOnly(context)
            return try JSONValue.from(RepairLog.list(self.paths.data))
        }
        register("support.checkIndex") { [unowned self] _, context in
            try userOnly(context)
            let note = await self.repairSearchIndex()
            if let note { RepairLog.add(self.paths.data, part: "searchIndex", detail: note) }
            return .object(["repaired": .bool(note != nil), "detail": note.map { .string($0) } ?? .null])
        }
    }
}
