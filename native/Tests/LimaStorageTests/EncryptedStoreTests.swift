import CryptoKit
import Foundation
import Testing
@testable import LimaStorage

struct Sample: Codable, Equatable { var name: String; var secret: String }

func tempDir() -> URL {
    URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-store-\(UUID().uuidString)")
}

@Test func roundTripsAndNeverWritesPlaintext() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    try await store.put(Sample(name: "n", secret: "TOPSECRET-MARKER"), collection: "c", id: "1")
    #expect(try await store.get(Sample.self, collection: "c", id: "1") == Sample(name: "n", secret: "TOPSECRET-MARKER"))
    try await store.putAttachment(Data("ATTACHMENT-MARKER".utf8), id: "a1")
    #expect(try await store.attachment(id: "a1") == Data("ATTACHMENT-MARKER".utf8))

    // Scan every file the store wrote (db, WAL, blobs) for the plaintext.
    let files = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)!.compactMap { $0 as? URL }
    for file in files where file.lastPathComponent != "key" {
        guard let data = try? Data(contentsOf: file) else { continue }
        #expect(data.range(of: Data("TOPSECRET-MARKER".utf8)) == nil, "plaintext found in \(file.lastPathComponent)")
        #expect(data.range(of: Data("ATTACHMENT-MARKER".utf8)) == nil, "plaintext found in \(file.lastPathComponent)")
    }
}

@Test func wrongKeyFailsAuthentication() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    try await store.put(Sample(name: "n", secret: "s"), collection: "c", id: "1")
    try FileManager.default.removeItem(at: dir.appendingPathComponent("key"))
    let other = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    await #expect(throws: EncryptedStore.StoreError.self) { try await other.get(Sample.self, collection: "c", id: "1") }
}

@Test func versionsIncrementAndTransactionsRollBack() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    try await store.put(Sample(name: "a", secret: ""), collection: "c", id: "1")
    try await store.put(Sample(name: "b", secret: ""), collection: "c", id: "1")
    #expect(try await store.info(collection: "c").first?.version == 2)
    struct Boom: Error {}
    await #expect(throws: Boom.self) {
        try await store.transaction { s in
            try s.put(Sample(name: "c", secret: ""), collection: "c", id: "2")
            throw Boom()
        }
    }
    #expect(try await store.count(collection: "c") == 1)
}

@Test func recoveryKeyRoundTripsAndRejectsWrongPassphrase() throws {
    let key = SymmetricKey(size: .bits256)
    let envelope = try RecoveryKey.wrap(key, passphrase: "correct horse battery", rounds: 1000)
    let restored = try RecoveryKey.unwrap(envelope, passphrase: "correct horse battery")
    #expect(restored.withUnsafeBytes { Data($0) } == key.withUnsafeBytes { Data($0) })
    #expect(throws: KeyProviderError.self) { try RecoveryKey.unwrap(envelope, passphrase: "wrong horse battery!") }
    #expect(throws: KeyProviderError.self) { try RecoveryKey.wrap(key, passphrase: "short") }
}

@Test func deviceKeyIsSealedToTheSecureEnclaveAndReopens() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let provider = DeviceKeyProvider(url: url, legacy: nil)
    let first = try provider.loadOrCreateKey()
    let again = try DeviceKeyProvider(url: url, legacy: nil).loadOrCreateKey()
    #expect(first.withUnsafeBytes { Data($0) } == again.withUnsafeBytes { Data($0) })
    let stored = try Data(contentsOf: url)
    // The raw key never appears in the file when a Secure Enclave seals it.
    if SecureEnclave.isAvailable { #expect(stored.range(of: first.withUnsafeBytes { Data($0) }) == nil) }
    let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    #expect(mode == 0o600)
}

@Test func deviceKeyWithoutASecureEnclaveKeepsTheKeyInAPrivateFile() throws {
    let key = SymmetricKey(size: .bits256)
    let sealed = try DeviceKeyProvider.seal(key, enclave: false)
    #expect(sealed.enclave == nil && sealed.plain?.count == 32)
    #expect(try DeviceKeyProvider.open(sealed).withUnsafeBytes { Data($0) } == key.withUnsafeBytes { Data($0) })
}

@Test func anUnreadableDeviceKeyIsNeverReplaced() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: dir.appendingPathComponent("device-key").path)
        try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    _ = try DeviceKeyProvider(url: url, legacy: nil).loadOrCreateKey()
    let original = try Data(contentsOf: url)
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
    #expect(throws: (any Error).self) { try DeviceKeyProvider(url: url, legacy: nil).loadOrCreateKey() }
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    #expect(try Data(contentsOf: url) == original)
}

@Test func aSnapshotIsVerifiedWithoutChangingIt() async throws {
    let dir = tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    let attachment = "11111111-2222-3333-4444-555555555555"
    try await store.put(Sample(name: "note", secret: "![x](lima-attachment:\(attachment)) and lima-attachment:99999999-2222-3333-4444-555555555555"), collection: "notes", id: "1")
    try await store.put(Sample(name: "other", secret: "s"), collection: "settings", id: "a")
    try await store.putAttachment(Data("png".utf8), id: attachment)
    let snapshot = dir.appendingPathComponent("snap.db")
    try await store.snapshot(to: snapshot)
    let check = try await store.verifySnapshot(database: snapshot, blobs: await store.attachmentDirectory, referencesIn: "notes")
    #expect(check.records == 2)
    #expect(check.unreadable == 0)
    #expect(check.collections == ["notes": 1, "settings": 1])
    #expect(check.attachments == 1)
    #expect(check.missingAttachments == 1)
    // Another Mac's key can't read it, and says so.
    let otherDir = tempDir()
    defer { try? FileManager.default.removeItem(at: otherDir) }
    let other = try EncryptedStore(directory: otherDir, keyProvider: FileKeyProvider(url: otherDir.appendingPathComponent("key")))
    let failed = try await other.verifySnapshot(database: snapshot)
    #expect(failed.unreadable == 2)
}
