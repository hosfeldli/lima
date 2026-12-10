import CryptoKit
import Foundation
import SQLite3

/// Content-addressed attachments.
///
/// A note refers to an attachment by id (`lima-attachment:<id>`). The bytes
/// are sealed once per distinct content in `blobs/cas/<address>`, where the
/// address is an HMAC-SHA256 of the plaintext under a key derived from the
/// store's key: identical files share one file on disk, and the name says
/// nothing about the content to anyone without the key. The `attachments`
/// table maps each id to its address.
///
/// Stores from before 6.1 kept one sealed file per id in `blobs/<id>`.
/// `migrateLegacyAttachments` moves them over one at a time; every step can
/// be repeated, so a migration cut short (quit, crash, full disk) finishes
/// the next time it runs and never loses a file.
extension EncryptedStore {
    static let casFolder = "cas"
    static let casLabel = "attachment-cas"

    var casDirectory: URL { blobDirectory.appendingPathComponent(Self.casFolder, isDirectory: true) }

    /// The content address of `data`: hex HMAC-SHA256 under a key derived
    /// from the store key, so it can't be computed without that key.
    static func address(of data: Data, key: SymmetricKey) -> String {
        let derived = HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: Data("lima/v1/attachment-address".utf8), outputByteCount: 32)
        return HMAC<SHA256>.authenticationCode(for: data, using: derived).map { String(format: "%02x", $0) }.joined()
    }

    public func putAttachment(_ data: Data, id: String) throws {
        let address = Self.address(of: data, key: key)
        try writeContent(data, address: address)
        let previous = try mappedAddress(id: id)
        try run("INSERT INTO attachments (id, address) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET address = ?2") { stmt in
            bind(stmt, 1, id); bind(stmt, 2, address)
        }
        // A file stored by id from before content addressing is now stale.
        try? FileManager.default.removeItem(at: blobDirectory.appendingPathComponent(id))
        if let previous, previous != address { try removeIfUnused(address: previous) }
    }

    public func attachment(id: String) throws -> Data? {
        if let address = try mappedAddress(id: id) {
            guard let sealed = try? Data(contentsOf: casDirectory.appendingPathComponent(address)) else { return nil }
            do {
                return try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad(Self.casLabel, address))
            } catch {
                throw StoreError.integrity(collection: "attachment", id: id)
            }
        }
        return try legacyAttachment(id: id)
    }

    /// How many attachments the store names, and how many files hold them.
    public func attachmentCounts() throws -> (attachments: Int, files: Int) {
        var ids = 0, files = 0
        try query("SELECT COUNT(*), COUNT(DISTINCT address) FROM attachments") { _ in } row: { stmt in
            ids = Int(sqlite3_column_int64(stmt, 0)); files = Int(sqlite3_column_int64(stmt, 1))
        }
        let legacy = legacyAttachmentIDs().count
        return (ids + legacy, files + legacy)
    }

    /// Moves attachments stored by id to content-addressed files.
    ///
    /// For each file: seal the content under its address (skipped when that
    /// address already exists), record id → address, then delete the old
    /// file. Each step is safe to repeat, so stopping anywhere leaves every
    /// attachment readable and the next run carries on. A file that doesn't
    /// open with this store's key is left where it is. `limit` stops after
    /// that many files (for running in batches, and for tests). Returns how
    /// many files were moved.
    @discardableResult
    public func migrateLegacyAttachments(limit: Int = .max) throws -> Int {
        var moved = 0
        for id in legacyAttachmentIDs() {
            guard moved < limit else { break }
            guard let data = try? legacyAttachment(id: id) else { continue }
            let address = Self.address(of: data, key: key)
            try writeContent(data, address: address)
            if try mappedAddress(id: id) == nil {
                try run("INSERT INTO attachments (id, address) VALUES (?1, ?2)") { stmt in bind(stmt, 1, id); bind(stmt, 2, address) }
            }
            try FileManager.default.removeItem(at: blobDirectory.appendingPathComponent(id))
            moved += 1
        }
        return moved
    }

    /// Ids still stored as their own file (before content addressing).
    func legacyAttachmentIDs() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(at: blobDirectory, includingPropertiesForKeys: nil)) ?? [])
            .filter { !$0.lastPathComponent.hasPrefix(".") && !$0.hasDirectoryPath }
            .map(\.lastPathComponent).sorted()
    }

    // MARK: Plumbing

    func mappedAddress(id: String) throws -> String? {
        var address: String?
        try query("SELECT address FROM attachments WHERE id = ?1") { bind($0, 1, id) } row: { address = String(cString: sqlite3_column_text($0, 0)) }
        return address
    }

    private func legacyAttachment(id: String) throws -> Data? {
        guard let sealed = try? Data(contentsOf: blobDirectory.appendingPathComponent(id)) else { return nil }
        do {
            return try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad("attachment", id))
        } catch {
            throw StoreError.integrity(collection: "attachment", id: id)
        }
    }

    /// Writes the sealed content once; an existing file that still opens to
    /// the same bytes is kept, a damaged one is replaced.
    private func writeContent(_ data: Data, address: String) throws {
        let url = casDirectory.appendingPathComponent(address)
        if let sealed = try? Data(contentsOf: url),
           let opened = try? AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Self.aad(Self.casLabel, address)),
           opened == data { return }
        let sealed = try AES.GCM.seal(data, using: key, authenticating: Self.aad(Self.casLabel, address)).combined!
        // Sealed already (AES-GCM). No .completeFileProtection: macOS 26
        // refuses it with "Operation not permitted" outside an app sandbox.
        try JournaledFile.write(sealed, to: url, journal: blobDirectory.appendingPathComponent(".lima-journal", isDirectory: true))
    }

    private func removeIfUnused(address: String) throws {
        var users = 0
        try query("SELECT COUNT(*) FROM attachments WHERE address = ?1") { bind($0, 1, address) } row: { users = Int(sqlite3_column_int64($0, 0)) }
        if users == 0 { try? FileManager.default.removeItem(at: casDirectory.appendingPathComponent(address)) }
    }
}
