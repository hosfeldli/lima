import Foundation
import SQLite3

/// Automatic cleanup and self-repair, for the store's own files.
extension EncryptedStore {
    /// Content files no attachment maps to any more (a note's picture whose
    /// last use went), and how many bytes they held. With `remove`, they go.
    public func orphanedAttachmentFiles(remove: Bool, olderThan age: TimeInterval = 3600, now: Date = Date()) throws -> (count: Int, bytes: Int) {
        var mapped = Set<String>()
        try query("SELECT DISTINCT address FROM attachments") { _ in } row: { mapped.insert(String(cString: sqlite3_column_text($0, 0))) }
        let fm = FileManager.default
        var count = 0, bytes = 0
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        for file in (try? fm.contentsOfDirectory(at: casDirectory, includingPropertiesForKeys: keys)) ?? []
        where !file.lastPathComponent.hasPrefix(".") && !mapped.contains(file.lastPathComponent) {
            let values = try? file.resourceValues(forKeys: Set(keys))
            // A file written moments ago may be mapped by the write that made it.
            guard now.timeIntervalSince(values?.contentModificationDate ?? now) >= age else { continue }
            count += 1
            bytes += values?.fileSize ?? 0
            if remove { try? fm.removeItem(at: file) }
        }
        return (count, bytes)
    }

    /// Folds the write-ahead log back into the database and truncates it,
    /// returning the bytes that frees.
    @discardableResult
    public func checkpoint() throws -> Int {
        let wal = URL(fileURLWithPath: databasePath + "-wal")
        let before = ((try? FileManager.default.attributesOfItem(atPath: wal.path))?[.size] as? Int) ?? 0
        try Self.exec(db, "PRAGMA wal_checkpoint(TRUNCATE)")
        let after = ((try? FileManager.default.attributesOfItem(atPath: wal.path))?[.size] as? Int) ?? 0
        return max(0, before - after)
    }

    public var databasePath: String {
        blobDirectory.deletingLastPathComponent().appendingPathComponent("lima.db").path
    }

    public enum Health: Equatable, Sendable {
        case ok
        /// SQLite says the file is damaged or isn't a database.
        case damaged(String)
        /// It couldn't be checked (busy, no permission): leave it alone.
        case unknown(String)
    }

    /// SQLite's quick check of a database file (its write-ahead log is
    /// replayed as any open would; nothing else changes).
    public static func quickCheck(_ url: URL) -> Health {
        var handle: OpaquePointer?
        defer { sqlite3_close_v2(handle) }
        func failure(_ code: Int32) -> Health {
            let message = String(cString: sqlite3_errmsg(handle))
            let primary = code & 0xFF
            return primary == SQLITE_CORRUPT || primary == SQLITE_NOTADB ? .damaged(message) : .unknown(message)
        }
        let opened = sqlite3_open_v2(url.path, &handle, SQLITE_OPEN_READWRITE, nil)
        guard opened == SQLITE_OK else { return failure(opened) }
        var stmt: OpaquePointer?
        defer { sqlite3_finalize(stmt) }
        let prepared = sqlite3_prepare_v2(handle, "PRAGMA quick_check", -1, &stmt, nil)
        guard prepared == SQLITE_OK else { return failure(prepared) }
        var problems: [String] = []
        var status = sqlite3_step(stmt)
        while status == SQLITE_ROW {
            if let text = sqlite3_column_text(stmt, 0) { problems.append(String(cString: text)) }
            status = sqlite3_step(stmt)
        }
        if status != SQLITE_DONE { return failure(status) }
        return problems == ["ok"] ? .ok : .damaged(problems.prefix(3).joined(separator: "; "))
    }
}
