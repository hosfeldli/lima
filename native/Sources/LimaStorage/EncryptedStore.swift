import CryptoKit
import Foundation
import SQLite3

/// Authenticated-encrypted record store (spec v2 §7).
///
/// SQLite holds only routing metadata (collection, id, version, timestamp)
/// in clear. Every record body is AES-256-GCM sealed with the record's
/// collection/id as associated data, so a blob cannot be swapped onto a
/// different row undetected. Search indexes are rebuilt in memory from
/// decrypted records rather than persisted in plaintext.
public actor EncryptedStore {
    public enum StoreError: Error, CustomStringConvertible {
        case sqlite(String)
        case integrity(collection: String, id: String)

        public var description: String {
            switch self {
            case .sqlite(let message): "sqlite: \(message)"
            case .integrity(let collection, let id): "record \(collection)/\(id) failed authentication"
            }
        }
    }

    public struct RecordInfo: Sendable, Equatable {
        public var id: String
        public var version: Int
        public var updatedAt: Date
    }

    let key: SymmetricKey
    let blobDirectory: URL
    nonisolated(unsafe) var db: OpaquePointer?

    public init(directory: URL, keyProvider: KeyProvider) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        self.key = try keyProvider.loadOrCreateKey()
        self.blobDirectory = directory.appendingPathComponent("blobs", isDirectory: true)
        try FileManager.default.createDirectory(at: blobDirectory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])

        var handle: OpaquePointer?
        let path = directory.appendingPathComponent("lima.db").path
        guard sqlite3_open_v2(path, &handle, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else {
            throw StoreError.sqlite(String(cString: sqlite3_errmsg(handle)))
        }
        db = handle
        chmod(path, 0o600)
        // Another connection (a runtime still closing, or the helper) may briefly hold the
        // write lock; wait for it rather than failing with "database is locked".
        sqlite3_busy_timeout(handle, 5_000)
        try Self.exec(handle, """
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS records (
                collection TEXT NOT NULL,
                id TEXT NOT NULL,
                version INTEGER NOT NULL,
                updated REAL NOT NULL,
                body BLOB NOT NULL,
                PRIMARY KEY (collection, id)
            );
            CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, address TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS attachments_address ON attachments (address);
            """)
        try FileManager.default.createDirectory(at: blobDirectory.appendingPathComponent(Self.casFolder, isDirectory: true), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // Attachment and sealed-file writes a kill cut short: finished or
        // rolled back before anything reads them (SQLite recovers its own WAL).
        recovered = JournaledFile.recover(folder: blobDirectory)
        recovered.add(JournaledFile.recover(folder: blobDirectory.appendingPathComponent(Self.casFolder, isDirectory: true)))
    }

    /// What recovery found when the store opened (Diagnostics).
    public private(set) var recovered = JournaledFile.Recovery()

    deinit { sqlite3_close_v2(db) }

    // MARK: Records

    public func put<T: Encodable & Sendable>(_ value: T, collection: String, id: String) throws {
        let plaintext = try JSONEncoder.lima.encode(value)
        let sealed = try AES.GCM.seal(plaintext, using: key, authenticating: Self.aad(collection, id)).combined!
        let sql = """
            INSERT INTO records (collection, id, version, updated, body) VALUES (?1, ?2, 1, ?3, ?4)
            ON CONFLICT(collection, id) DO UPDATE SET version = version + 1, updated = ?3, body = ?4
            """
        try run(sql) { stmt in
            bind(stmt, 1, collection); bind(stmt, 2, id)
            sqlite3_bind_double(stmt, 3, Date().timeIntervalSince1970)
            _ = sealed.withUnsafeBytes { sqlite3_bind_blob(stmt, 4, $0.baseAddress, Int32(sealed.count), SQLITE_TRANSIENT) }
        }
    }

    public func get<T: Decodable & Sendable>(_ type: T.Type, collection: String, id: String) throws -> T? {
        var result: T?
        try query("SELECT body FROM records WHERE collection = ?1 AND id = ?2") { stmt in
            bind(stmt, 1, collection); bind(stmt, 2, id)
        } row: { stmt in
            result = try self.open(T.self, stmt: stmt, column: 0, collection: collection, id: id)
        }
        return result
    }

    public func all<T: Decodable & Sendable>(_ type: T.Type, collection: String) throws -> [T] {
        var results: [T] = []
        try query("SELECT id, body FROM records WHERE collection = ?1 ORDER BY updated DESC") { stmt in
            bind(stmt, 1, collection)
        } row: { stmt in
            let id = String(cString: sqlite3_column_text(stmt, 0))
            results.append(try self.open(T.self, stmt: stmt, column: 1, collection: collection, id: id))
        }
        return results
    }

    /// A record that couldn't be read as the expected type: its decrypted
    /// JSON, or nil when it failed authentication.
    public struct Unreadable: Sendable, Equatable {
        public var id: String
        public var json: Data?
    }

    /// Every record in a collection that decodes as `T`, and the ones that
    /// don't, so one damaged or older-shaped record never hides the rest.
    public func allReadable<T: Decodable & Sendable>(_ type: T.Type, collection: String) throws -> (values: [T], unreadable: [Unreadable]) {
        var values: [T] = []
        var unreadable: [Unreadable] = []
        try query("SELECT id, body FROM records WHERE collection = ?1 ORDER BY updated DESC") { stmt in
            bind(stmt, 1, collection)
        } row: { stmt in
            let id = String(cString: sqlite3_column_text(stmt, 0))
            let length = Int(sqlite3_column_bytes(stmt, 1))
            let sealed = Data(bytes: sqlite3_column_blob(stmt, 1), count: length)
            guard let box = try? AES.GCM.SealedBox(combined: sealed),
                  let plaintext = try? AES.GCM.open(box, using: key, authenticating: Self.aad(collection, id)) else {
                unreadable.append(Unreadable(id: id, json: nil))
                return
            }
            if let value = try? JSONDecoder.lima.decode(T.self, from: plaintext) { values.append(value) }
            else { unreadable.append(Unreadable(id: id, json: plaintext)) }
        }
        return (values, unreadable)
    }

    public func info(collection: String) throws -> [RecordInfo] {
        var results: [RecordInfo] = []
        try query("SELECT id, version, updated FROM records WHERE collection = ?1") { stmt in
            bind(stmt, 1, collection)
        } row: { stmt in
            results.append(RecordInfo(
                id: String(cString: sqlite3_column_text(stmt, 0)),
                version: Int(sqlite3_column_int64(stmt, 1)),
                updatedAt: Date(timeIntervalSince1970: sqlite3_column_double(stmt, 2))
            ))
        }
        return results
    }

    public func count(collection: String) throws -> Int {
        var count = 0
        try query("SELECT COUNT(*) FROM records WHERE collection = ?1") { bind($0, 1, collection) } row: { count = Int(sqlite3_column_int64($0, 0)) }
        return count
    }

    public func delete(collection: String, id: String) throws {
        try run("DELETE FROM records WHERE collection = ?1 AND id = ?2") { stmt in
            bind(stmt, 1, collection); bind(stmt, 2, id)
        }
    }

    /// Apply several writes atomically.
    public func transaction(_ body: @Sendable (isolated EncryptedStore) throws -> Void) throws {
        try Self.exec(db, "BEGIN IMMEDIATE")
        do {
            try body(self)
            try Self.exec(db, "COMMIT")
        } catch {
            try? Self.exec(db, "ROLLBACK")
            throw error
        }
    }

    // MARK: Meta (non-sensitive flags such as migration markers)

    public func meta(_ key: String) throws -> String? {
        var value: String?
        try query("SELECT v FROM meta WHERE k = ?1") { bind($0, 1, key) } row: { value = String(cString: sqlite3_column_text($0, 0)) }
        return value
    }

    public func setMeta(_ key: String, _ value: String) throws {
        try run("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2") { stmt in
            bind(stmt, 1, key); bind(stmt, 2, value)
        }
    }

    // MARK: Snapshots

    /// A consistent copy of the database (records stay encrypted) at `url`.
    public func snapshot(to url: URL) throws {
        try? FileManager.default.removeItem(at: url)
        let escaped = url.path.replacingOccurrences(of: "'", with: "''")
        guard sqlite3_exec(db, "VACUUM INTO '\(escaped)'", nil, nil, nil) == SQLITE_OK else {
            throw StoreError.sqlite(String(cString: sqlite3_errmsg(db)))
        }
    }

    /// The encrypted attachment files, for copying into a snapshot.
    public var attachmentDirectory: URL { blobDirectory }

    /// What checking a copy of the store found.
    public struct Verification: Sendable, Equatable {
        /// SQLite's own integrity check said "ok".
        public var databaseOK: Bool
        public var records: Int
        /// Records whose body didn't open with this Mac's key (changed, damaged or another key).
        public var unreadableRecords: Int
        public var attachments: Int
        public var unreadableAttachments: Int
        public var ok: Bool { databaseOK && unreadableRecords == 0 && unreadableAttachments == 0 }
    }

    /// Opens a snapshot's database read-only, runs SQLite's integrity check
    /// and opens every record and attachment with this store's key, without
    /// keeping any of it. Nothing in the snapshot is changed.
    public nonisolated func verify(database url: URL, attachments blobs: URL?) throws -> Verification {
        var handle: OpaquePointer?
        guard sqlite3_open_v2(url.path, &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
            defer { sqlite3_close_v2(handle) }
            throw StoreError.sqlite(String(cString: sqlite3_errmsg(handle)))
        }
        defer { sqlite3_close_v2(handle) }
        var result = Verification(databaseOK: false, records: 0, unreadableRecords: 0, attachments: 0, unreadableAttachments: 0)
        var stmt: OpaquePointer?
        if sqlite3_prepare_v2(handle, "PRAGMA integrity_check", -1, &stmt, nil) == SQLITE_OK, sqlite3_step(stmt) == SQLITE_ROW,
           let text = sqlite3_column_text(stmt, 0) {
            result.databaseOK = String(cString: text) == "ok"
        }
        sqlite3_finalize(stmt)
        stmt = nil
        guard sqlite3_prepare_v2(handle, "SELECT collection, id, body FROM records", -1, &stmt, nil) == SQLITE_OK else {
            throw StoreError.sqlite(String(cString: sqlite3_errmsg(handle)))
        }
        defer { sqlite3_finalize(stmt) }
        while true {
            let status = sqlite3_step(stmt)
            if status == SQLITE_DONE { break }
            guard status == SQLITE_ROW else { result.databaseOK = false; break }
            result.records += 1
            let collection = String(cString: sqlite3_column_text(stmt, 0))
            let id = String(cString: sqlite3_column_text(stmt, 1))
            let sealed = Data(bytes: sqlite3_column_blob(stmt, 2), count: Int(sqlite3_column_bytes(stmt, 2)))
            if (try? AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad(collection, id))) == nil {
                result.unreadableRecords += 1
            }
        }
        if let blobs {
            let fm = FileManager.default
            // Files kept by id (stores from before content addressing).
            for file in (try? fm.contentsOfDirectory(at: blobs, includingPropertiesForKeys: [.isDirectoryKey])) ?? []
            where !file.lastPathComponent.hasPrefix(".") && !file.hasDirectoryPath {
                result.attachments += 1
                let opened = (try? Data(contentsOf: file)).flatMap { sealed in
                    try? AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad("attachment", file.lastPathComponent))
                }
                if opened == nil { result.unreadableAttachments += 1 }
            }
            // Content-addressed files: each must open and still match its address.
            let cas = blobs.appendingPathComponent(Self.casFolder, isDirectory: true)
            var present = Set<String>()
            for file in (try? fm.contentsOfDirectory(at: cas, includingPropertiesForKeys: nil)) ?? [] where !file.lastPathComponent.hasPrefix(".") {
                result.attachments += 1
                let address = file.lastPathComponent
                let opened = (try? Data(contentsOf: file)).flatMap { sealed in
                    try? AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad(Self.casLabel, address))
                }
                if let opened, Self.address(of: opened, key: key) == address { present.insert(address) } else { result.unreadableAttachments += 1 }
            }
            // Every attachment the database names must have its file.
            var mapped: OpaquePointer?
            if sqlite3_prepare_v2(handle, "SELECT DISTINCT address FROM attachments", -1, &mapped, nil) == SQLITE_OK {
                while sqlite3_step(mapped) == SQLITE_ROW {
                    let address = String(cString: sqlite3_column_text(mapped, 0))
                    if !present.contains(address), !fm.fileExists(atPath: cas.appendingPathComponent(address).path) { result.unreadableAttachments += 1 }
                }
            }
            sqlite3_finalize(mapped)
        }
        return result
    }

    // MARK: Sealed files kept outside the store

    /// Seals bytes with the store's key for a file a service keeps itself
    /// (for example Browsing Rewind's thumbnails, which stay out of backups).
    public func seal(_ data: Data, label: String) throws -> Data {
        try AES.GCM.seal(data, using: key, authenticating: Self.aad("sealed", label)).combined!
    }

    public func unseal(_ sealed: Data, label: String) throws -> Data {
        do {
            return try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad("sealed", label))
        } catch {
            throw StoreError.integrity(collection: "sealed", id: label)
        }
    }

    // MARK: Plumbing

    func open<T: Decodable>(_ type: T.Type, stmt: OpaquePointer?, column: Int32, collection: String, id: String) throws -> T {
        let length = Int(sqlite3_column_bytes(stmt, column))
        let sealed = Data(bytes: sqlite3_column_blob(stmt, column), count: length)
        let plaintext: Data
        do {
            plaintext = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad(collection, id))
        } catch {
            throw StoreError.integrity(collection: collection, id: id)
        }
        return try JSONDecoder.lima.decode(T.self, from: plaintext)
    }

    static func aad(_ collection: String, _ id: String) -> Data { Data("lima/v1/\(collection)/\(id)".utf8) }

    /// Fault injection for tests: the next `count` writes fail as a full or
    /// failing disk would, before anything reaches SQLite.
    private var injectedWriteFailures = 0
    func failNextWrites(_ count: Int) { injectedWriteFailures = count }

    func run(_ sql: String, bindings: (OpaquePointer?) -> Void) throws {
        if injectedWriteFailures > 0 {
            injectedWriteFailures -= 1
            throw StoreError.sqlite("disk I/O error (injected)")
        }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { throw StoreError.sqlite(String(cString: sqlite3_errmsg(db))) }
        defer { sqlite3_finalize(stmt) }
        bindings(stmt)
        guard sqlite3_step(stmt) == SQLITE_DONE else { throw StoreError.sqlite(String(cString: sqlite3_errmsg(db))) }
    }

    func query(_ sql: String, bindings: (OpaquePointer?) -> Void, row: (OpaquePointer?) throws -> Void) throws {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { throw StoreError.sqlite(String(cString: sqlite3_errmsg(db))) }
        defer { sqlite3_finalize(stmt) }
        bindings(stmt)
        while true {
            let status = sqlite3_step(stmt)
            if status == SQLITE_DONE { return }
            guard status == SQLITE_ROW else { throw StoreError.sqlite(String(cString: sqlite3_errmsg(db))) }
            try row(stmt)
        }
    }

    static func exec(_ db: OpaquePointer?, _ sql: String) throws {
        var error: UnsafeMutablePointer<CChar>?
        guard sqlite3_exec(db, sql, nil, nil, &error) == SQLITE_OK else {
            let message = error.map { String(cString: $0) } ?? "unknown"
            sqlite3_free(error)
            throw StoreError.sqlite(message)
        }
    }
}

let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

func bind(_ stmt: OpaquePointer?, _ index: Int32, _ text: String) {
    sqlite3_bind_text(stmt, index, text, -1, SQLITE_TRANSIENT)
}

public extension JSONEncoder {
    static var lima: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }
}

public extension JSONDecoder {
    static var lima: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return decoder
    }
}
