import Foundation
import SQLite3

/// Incremental backups.
///
/// A full snapshot is a folder with `lima.db` (a `VACUUM INTO` copy) and
/// `blobs/`. An incremental one holds `delta.db` and a `base` file naming
/// the snapshot it builds on. `delta.db` keeps only the records that are new
/// or changed since the base (still sealed exactly as stored), the key,
/// version and time of every record that exists (`present`, so deletions are
/// known), and the small `meta` and `attachments` tables in full. Its
/// `blobs/` holds only attachment files the chain doesn't have yet.
///
/// Restoring or checking an incremental snapshot first rebuilds a complete
/// store from the full snapshot at the start of its chain (`materialize`).
public enum SnapshotChain {
    public enum ChainError: Error, CustomStringConvertible {
        case missing(String)
        case broken(String)
        public var description: String {
            switch self {
            case .missing(let name): "The backup \(name) is missing."
            case .broken(let reason): "The backup couldn't be rebuilt: \(reason)"
            }
        }
    }

    public static let fullDatabase = "lima.db"
    public static let deltaDatabase = "delta.db"
    public static let baseFile = "base"

    public static func isFull(_ folder: URL) -> Bool {
        FileManager.default.fileExists(atPath: folder.appendingPathComponent(fullDatabase).path)
    }

    public static func isIncremental(_ folder: URL) -> Bool {
        !isFull(folder) && FileManager.default.fileExists(atPath: folder.appendingPathComponent(deltaDatabase).path)
    }

    /// The name of the snapshot an incremental one builds on.
    public static func baseName(of folder: URL) -> String? {
        guard isIncremental(folder),
              let name = try? String(contentsOf: folder.appendingPathComponent(baseFile), encoding: .utf8) else { return nil }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        // A sibling folder's name, nothing that walks out of the snapshots folder.
        guard !trimmed.isEmpty, !trimmed.contains("/"), !trimmed.hasPrefix(".") else { return nil }
        return trimmed
    }

    /// The snapshots from the full one to `folder`, oldest first.
    public static func chain(_ folder: URL) throws -> [URL] {
        var chain = [folder]
        var current = folder
        while !isFull(current) {
            guard isIncremental(current), let base = baseName(of: current) else {
                throw ChainError.missing(current.lastPathComponent)
            }
            current = folder.deletingLastPathComponent().appendingPathComponent(base, isDirectory: true)
            guard chain.count < 64, !chain.contains(current) else { throw ChainError.broken("its chain loops") }
            chain.insert(current, at: 0)
        }
        return chain
    }

    /// Rebuilds the complete store a snapshot stands for in `target`
    /// (`target/lima.db` and `target/blobs`). A full snapshot is copied
    /// (APFS clones the files); an incremental one is replayed onto a copy
    /// of its full base. The result is checked: SQLite's integrity check,
    /// and exactly the records the newest snapshot lists, at its versions.
    public static func materialize(_ folder: URL, into target: URL) throws {
        let fm = FileManager.default
        let chain = try chain(folder)
        try? fm.removeItem(at: target)
        try fm.createDirectory(at: target, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let database = target.appendingPathComponent(fullDatabase)
        for suffix in ["", "-wal", "-shm"] {
            let source = chain[0].appendingPathComponent(fullDatabase + suffix)
            if fm.fileExists(atPath: source.path) { try fm.copyItem(at: source, to: target.appendingPathComponent(fullDatabase + suffix)) }
        }
        let blobs = target.appendingPathComponent("blobs", isDirectory: true)
        for snapshot in chain { try merge(blobs: snapshot.appendingPathComponent("blobs"), into: blobs) }

        var db: OpaquePointer?
        guard sqlite3_open_v2(database.path, &db, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK else {
            defer { sqlite3_close_v2(db) }
            throw ChainError.broken(String(cString: sqlite3_errmsg(db)))
        }
        defer { sqlite3_close_v2(db) }
        try exec(db, "CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, address TEXT NOT NULL)")
        for delta in chain.dropFirst() {
            let path = delta.appendingPathComponent(deltaDatabase).path.replacingOccurrences(of: "'", with: "''")
            try exec(db, "ATTACH DATABASE '\(path)' AS d")
            do {
                try exec(db, """
                    BEGIN IMMEDIATE;
                    INSERT OR REPLACE INTO main.records (collection, id, version, updated, body)
                        SELECT collection, id, version, updated, body FROM d.records;
                    DELETE FROM main.records WHERE NOT EXISTS
                        (SELECT 1 FROM d.present p WHERE p.collection = main.records.collection AND p.id = main.records.id);
                    DELETE FROM main.meta;
                    INSERT INTO main.meta SELECT k, v FROM d.meta;
                    DELETE FROM main.attachments;
                    INSERT INTO main.attachments SELECT id, address FROM d.attachments;
                    COMMIT;
                    """)
            } catch {
                try? exec(db, "ROLLBACK")
                try? exec(db, "DETACH DATABASE d")
                throw error
            }
            try exec(db, "DETACH DATABASE d")
        }
        guard scalarText(db, "PRAGMA integrity_check") == "ok" else { throw ChainError.broken("the rebuilt database failed SQLite's check") }
        if let newest = chain.last, chain.count > 1 {
            let path = newest.appendingPathComponent(deltaDatabase).path.replacingOccurrences(of: "'", with: "''")
            try exec(db, "ATTACH DATABASE '\(path)' AS d")
            defer { try? exec(db, "DETACH DATABASE d") }
            let mismatched = scalarInt(db, """
                SELECT (SELECT COUNT(*) FROM d.present) - (SELECT COUNT(*) FROM main.records r JOIN d.present p
                    ON p.collection = r.collection AND p.id = r.id AND p.version = r.version)
                    + (SELECT COUNT(*) FROM main.records) - (SELECT COUNT(*) FROM d.present)
                """)
            guard mismatched == 0 else { throw ChainError.broken("records are missing from its chain") }
        }
    }

    /// Attachment files in `folder/blobs` the chain ending at `base`
    /// doesn't hold yet: every content-addressed file it lacks, and files
    /// kept by id (older stores), which can change in place.
    static func newBlobs(in live: URL, base: URL) throws -> [(source: URL, relative: String)] {
        let fm = FileManager.default
        var known = Set<String>()
        for snapshot in try chain(base) {
            let cas = snapshot.appendingPathComponent("blobs").appendingPathComponent(EncryptedStore.casFolder)
            for file in (try? fm.contentsOfDirectory(atPath: cas.path)) ?? [] { known.insert(file) }
        }
        var out: [(URL, String)] = []
        for file in (try? fm.contentsOfDirectory(at: live, includingPropertiesForKeys: nil)) ?? []
        where !file.lastPathComponent.hasPrefix(".") && !file.hasDirectoryPath {
            out.append((file, file.lastPathComponent))
        }
        let cas = live.appendingPathComponent(EncryptedStore.casFolder)
        for file in (try? fm.contentsOfDirectory(at: cas, includingPropertiesForKeys: nil)) ?? []
        where !file.lastPathComponent.hasPrefix(".") && !known.contains(file.lastPathComponent) {
            out.append((file, EncryptedStore.casFolder + "/" + file.lastPathComponent))
        }
        return out
    }

    /// Copies `source` into `target`, later files replacing earlier ones.
    private static func merge(blobs source: URL, into target: URL) throws {
        let fm = FileManager.default
        guard fm.fileExists(atPath: source.path) else { return }
        try fm.createDirectory(at: target.appendingPathComponent(EncryptedStore.casFolder), withIntermediateDirectories: true)
        guard let walker = fm.enumerator(at: source, includingPropertiesForKeys: [.isDirectoryKey]) else { return }
        for case let file as URL in walker where !file.hasDirectoryPath && !file.lastPathComponent.hasPrefix(".") {
            let relative = String(file.standardizedFileURL.path.dropFirst(source.standardizedFileURL.path.count + 1))
            let destination = target.appendingPathComponent(relative)
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: destination)
            try fm.copyItem(at: file, to: destination)
        }
    }

    static func exec(_ db: OpaquePointer?, _ sql: String) throws {
        var error: UnsafeMutablePointer<CChar>?
        guard sqlite3_exec(db, sql, nil, nil, &error) == SQLITE_OK else {
            let message = error.map { String(cString: $0) } ?? "unknown"
            sqlite3_free(error)
            throw ChainError.broken(message)
        }
    }

    private static func scalarText(_ db: OpaquePointer?, _ sql: String) -> String? {
        var stmt: OpaquePointer?
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, sqlite3_step(stmt) == SQLITE_ROW,
              let text = sqlite3_column_text(stmt, 0) else { return nil }
        return String(cString: text)
    }

    private static func scalarInt(_ db: OpaquePointer?, _ sql: String) -> Int? {
        var stmt: OpaquePointer?
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, sqlite3_step(stmt) == SQLITE_ROW else { return nil }
        return Int(sqlite3_column_int64(stmt, 0))
    }
}

extension EncryptedStore {
    /// Writes an incremental snapshot of the store into `folder`, building
    /// on the snapshot at `base` (full or incremental). Returns how many
    /// records changed since then.
    @discardableResult
    public func incrementalSnapshot(to folder: URL, base: URL) throws -> Int {
        let fm = FileManager.default
        let baseDatabase = SnapshotChain.isFull(base) ? base.appendingPathComponent(SnapshotChain.fullDatabase) : base.appendingPathComponent(SnapshotChain.deltaDatabase)
        let baseTable = SnapshotChain.isFull(base) ? "records" : "present"
        guard fm.fileExists(atPath: baseDatabase.path) else { throw SnapshotChain.ChainError.missing(base.lastPathComponent) }
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let delta = folder.appendingPathComponent(SnapshotChain.deltaDatabase)
        try? fm.removeItem(at: delta)
        let quote = { (url: URL) in url.path.replacingOccurrences(of: "'", with: "''") }
        try Self.exec(db, "ATTACH DATABASE '\(quote(delta))' AS d; ATTACH DATABASE '\(quote(baseDatabase))' AS b")
        defer { try? Self.exec(db, "DETACH DATABASE d"); try? Self.exec(db, "DETACH DATABASE b") }
        do { try Self.exec(db, """
            CREATE TABLE d.records (collection TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, updated REAL NOT NULL,
                body BLOB NOT NULL, PRIMARY KEY (collection, id));
            CREATE TABLE d.present (collection TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, updated REAL NOT NULL,
                PRIMARY KEY (collection, id));
            CREATE TABLE d.meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
            CREATE TABLE d.attachments (id TEXT PRIMARY KEY, address TEXT NOT NULL);
            BEGIN;
            INSERT INTO d.present SELECT collection, id, version, updated FROM main.records;
            INSERT INTO d.records SELECT m.collection, m.id, m.version, m.updated, m.body FROM main.records m
                LEFT JOIN b.\(baseTable) p ON p.collection = m.collection AND p.id = m.id
                WHERE p.id IS NULL OR p.version != m.version OR p.updated != m.updated;
            INSERT INTO d.meta SELECT k, v FROM main.meta;
            INSERT INTO d.attachments SELECT id, address FROM main.attachments;
            COMMIT;
            """) } catch {
            try? Self.exec(db, "ROLLBACK")
            throw error
        }
        var changed = 0
        try query("SELECT COUNT(*) FROM d.records") { _ in } row: { changed = Int(sqlite3_column_int64($0, 0)) }
        let blobs = folder.appendingPathComponent("blobs", isDirectory: true)
        for (source, relative) in try SnapshotChain.newBlobs(in: blobDirectory, base: base) {
            let destination = blobs.appendingPathComponent(relative)
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: source, to: destination)
        }
        try Data(base.lastPathComponent.utf8).write(to: folder.appendingPathComponent(SnapshotChain.baseFile), options: .atomic)
        return changed
    }
}
