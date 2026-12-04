import CryptoKit
import Foundation
import SQLite3
import Testing
@testable import LimaStorage

private func openStore(_ dir: URL) throws -> EncryptedStore {
    try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
}

private func casFiles(_ dir: URL) -> [String] {
    (try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("store/blobs/cas").path))?.filter { !$0.hasPrefix(".") } ?? []
}

/// Writes an attachment the way Lima 6.0 did: one sealed file per id.
private func writeLegacy(_ data: Data, id: String, dir: URL) throws {
    let key = try FileKeyProvider(url: dir.appendingPathComponent("key")).loadOrCreateKey()
    let sealed = try AES.GCM.seal(data, using: key, authenticating: Data("lima/v1/attachment/\(id)".utf8)).combined!
    try sealed.write(to: dir.appendingPathComponent("store/blobs/\(id)"))
}

@Test func identicalAttachmentsAreStoredOnce() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try openStore(dir)
    let picture = Data(repeating: 7, count: 4096)
    try await store.putAttachment(picture, id: "a")
    try await store.putAttachment(picture, id: "b")
    try await store.putAttachment(Data("other".utf8), id: "c")
    #expect(try await store.attachment(id: "a") == picture)
    #expect(try await store.attachment(id: "b") == picture)
    #expect(casFiles(dir).count == 2, "two distinct contents, two files")
    let counts = try await store.attachmentCounts()
    #expect(counts.attachments == 3 && counts.files == 2)
    // The file name isn't the plain SHA-256 of the content.
    let plainHash = SHA256.hash(data: picture).map { String(format: "%02x", $0) }.joined()
    #expect(!casFiles(dir).contains(plainHash))

    // Replacing one id's content keeps the shared file for the other, and
    // drops a file nothing uses any more.
    try await store.putAttachment(Data("changed".utf8), id: "c")
    #expect(casFiles(dir).count == 2)
    try await store.putAttachment(Data("changed".utf8), id: "a")
    #expect(try await store.attachment(id: "b") == picture)
    try await store.putAttachment(Data("changed".utf8), id: "b")
    #expect(casFiles(dir).count == 1, "the picture's file goes once nothing names it")
}

@Test func attachmentMigrationSurvivesBeingCutShortAtEveryStep() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try openStore(dir)
    let same = Data(repeating: 1, count: 2048)
    for id in ["p1", "p2", "p3"] { try writeLegacy(same, id: id, dir: dir) }
    try writeLegacy(Data("unique".utf8), id: "u1", dir: dir)
    try Data("not sealed with this key".utf8).write(to: dir.appendingPathComponent("store/blobs/broken"))

    do {
        let store = try openStore(dir)
        // Stopped after one file, as a quit would.
        #expect(try await store.migrateLegacyAttachments(limit: 1) == 1)
        for id in ["p1", "p2", "p3"] { #expect(try await store.attachment(id: id) == same) }
    }
    // A crash between writing the content and recording it: the content
    // file exists, the id's own file is still there and nothing maps it.
    do {
        let store = try openStore(dir)
        let key = try FileKeyProvider(url: dir.appendingPathComponent("key")).loadOrCreateKey()
        let address = EncryptedStore.address(of: Data("unique".utf8), key: key)
        let sealed = try AES.GCM.seal(Data("unique".utf8), using: key, authenticating: Data("lima/v1/attachment-cas/\(address)".utf8)).combined!
        try sealed.write(to: dir.appendingPathComponent("store/blobs/cas/\(address)"))
        #expect(try await store.attachment(id: "u1") == Data("unique".utf8))
        // A half-written content file (a crash mid-write) is replaced, not trusted.
        try Data("trunc".utf8).write(to: dir.appendingPathComponent("store/blobs/cas/\(address)"))
        #expect(try await store.attachment(id: "u1") == Data("unique".utf8), "still read from its own file until mapped")
    }
    // The next run finishes, and running again changes nothing.
    let store = try openStore(dir)
    #expect(try await store.migrateLegacyAttachments() == 3)
    #expect(try await store.migrateLegacyAttachments() == 0)
    for id in ["p1", "p2", "p3"] { #expect(try await store.attachment(id: id) == same) }
    #expect(try await store.attachment(id: "u1") == Data("unique".utf8))
    #expect(casFiles(dir).count == 2, "three copies of one picture became one file")
    #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("store/blobs/broken").path), "a file that doesn't open is left alone")
    let legacy = try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("store/blobs").path).filter { $0 != "cas" }
    #expect(legacy == ["broken"])
    let blobs = dir.appendingPathComponent("store/blobs")
    try FileManager.default.removeItem(at: blobs.appendingPathComponent("broken"))
    let verified = try store.verify(database: dir.appendingPathComponent("store/lima.db"), attachments: blobs)
    #expect(verified.ok && verified.attachments == 2)
}

@Test func incrementalSnapshotsHoldOnlyChangesAndRebuildTheWholeStore() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try openStore(dir)
    let snapshots = dir.appendingPathComponent("snapshots")
    for i in 0..<200 { try await store.put("note \(i)", collection: "notes", id: "n\(i)") }
    try await store.putAttachment(Data(repeating: 3, count: 10_000), id: "img")
    try await store.setMeta("schemaVersion", "2")
    let full = snapshots.appendingPathComponent("lima-1")
    try FileManager.default.createDirectory(at: full, withIntermediateDirectories: true)
    try await store.snapshot(to: full.appendingPathComponent("lima.db"))
    try FileManager.default.copyItem(at: await store.attachmentDirectory, to: full.appendingPathComponent("blobs"))

    // Day two: one note edited, one deleted, one added, a new picture.
    try await store.put("note 5, edited", collection: "notes", id: "n5")
    try await store.delete(collection: "notes", id: "n6")
    try await store.put("brand new", collection: "notes", id: "new")
    try await store.putAttachment(Data(repeating: 4, count: 10_000), id: "img2")
    let second = snapshots.appendingPathComponent("lima-2")
    #expect(try await store.incrementalSnapshot(to: second, base: full) == 2)
    #expect(SnapshotChain.isIncremental(second) && SnapshotChain.baseName(of: second) == "lima-1")
    let secondCas = try FileManager.default.contentsOfDirectory(atPath: second.appendingPathComponent("blobs/cas").path)
    #expect(secondCas.count == 1, "only the new picture is copied")

    // Day three builds on day two.
    try await store.put("again", collection: "notes", id: "n7")
    let third = snapshots.appendingPathComponent("lima-3")
    #expect(try await store.incrementalSnapshot(to: third, base: second) == 1)
    #expect(try SnapshotChain.chain(third).map(\.lastPathComponent) == ["lima-1", "lima-2", "lima-3"])

    // Rebuilt, it matches the live store record for record and verifies.
    let rebuilt = dir.appendingPathComponent("rebuilt")
    try SnapshotChain.materialize(third, into: rebuilt)
    let check = try store.verify(database: rebuilt.appendingPathComponent("lima.db"), attachments: rebuilt.appendingPathComponent("blobs"))
    #expect(check.ok && check.records == 200 && check.attachments == 2)
    let reopened = try EncryptedStore(directory: rebuilt, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    #expect(try await reopened.get(String.self, collection: "notes", id: "n5") == "note 5, edited")
    #expect(try await reopened.get(String.self, collection: "notes", id: "n6") == nil)
    #expect(try await reopened.get(String.self, collection: "notes", id: "new") == "brand new")
    #expect(try await reopened.get(String.self, collection: "notes", id: "n7") == "again")
    #expect(try await reopened.attachment(id: "img2") == Data(repeating: 4, count: 10_000))
    #expect(try await reopened.meta("schemaVersion") == "2")
    let live = try await store.info(collection: "notes").sorted { $0.id < $1.id }.map { "\($0.id)@\($0.version)" }
    let back = try await reopened.info(collection: "notes").sorted { $0.id < $1.id }.map { "\($0.id)@\($0.version)" }
    #expect(live == back)

    // Day two rebuilt alone doesn't have day three's change.
    try SnapshotChain.materialize(second, into: rebuilt)
    let earlier = try EncryptedStore(directory: rebuilt, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    #expect(try await earlier.get(String.self, collection: "notes", id: "n7") == "note 7")

    // A missing base is reported, never silently treated as complete.
    try FileManager.default.removeItem(at: full)
    #expect(throws: SnapshotChain.ChainError.self) { try SnapshotChain.materialize(third, into: rebuilt) }
}
