import CryptoKit
import Foundation
import Testing
@testable import LimaStorage

private func folder() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("lima-secrets-\(UUID().uuidString)")
}

@Test func secretsAreSealedInAPrivateFileOutsideBackups() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secrets = SecretStore.standard(data: dir)
    #expect(try secrets.get("google.tokens") == nil)
    try secrets.set("refresh-1//very-secret", for: "google.tokens")
    try secrets.set(Data([1, 2, 3]), for: "mcp.oauth/abc")

    // Another store on the same files (Lima's next launch) reads them back.
    let again = SecretStore.standard(data: dir)
    #expect(try again.string("google.tokens") == "refresh-1//very-secret")
    #expect(try again.names(prefix: "mcp.") == ["mcp.oauth/abc"])

    let file = dir.appendingPathComponent("secrets")
    let raw = try Data(contentsOf: file)
    #expect(raw.range(of: Data("very-secret".utf8)) == nil, "secrets are sealed, never plain")
    #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int == 0o600)
    #expect(try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    let key = dir.appendingPathComponent("secrets-key")
    #expect(try key.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    if SecureEnclave.isAvailable {
        // The key file holds only the Secure Enclave's handle and a sealed box.
        let sealed = try JSONDecoder().decode(DeviceKeyProvider.Sealed.self, from: Data(contentsOf: key))
        #expect(sealed.plain == nil && sealed.enclave != nil)
    }

    try again.set(nil as Data?, for: "google.tokens")
    #expect(try SecretStore.standard(data: dir).get("google.tokens") == nil)
}

@Test func secretsNeverOpenWithAnotherKey() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appendingPathComponent("secrets")
    try SecretStore(url: url, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("a"))).set("x", for: "n")
    let other = SecretStore(url: url, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("b")))
    #expect(throws: (any Error).self) { try other.get("n") }
    // A file that won't open is never overwritten.
    #expect(throws: (any Error).self) { try other.set("y", for: "m") }
    #expect(try SecretStore(url: url, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("a"))).string("n") == "x")
}

/// A Keychain stand-in: tests never touch the real one.
final class FakeKeychain: LegacySecretSource, @unchecked Sendable {
    let lock = NSLock()
    var items: [String: [String: Data]] = [:]
    var failReads: Set<String> = []
    var failDeletes = false
    var deleted: [String] = []

    func accounts(service: String) throws -> [String] { lock.withLock { Array(items[service, default: [:]].keys).sorted() } }
    func read(service: String, account: String) throws -> Data? {
        try lock.withLock {
            if failReads.contains(account) { throw LegacySecretError.keychain(-25293) }
            return items[service]?[account]
        }
    }
    func delete(service: String, account: String) throws {
        try lock.withLock {
            if failDeletes { throw LegacySecretError.keychain(-25244) }
            items[service]?[account] = nil
            deleted.append("\(service)/\(account)")
        }
    }
}

private func keychainWithEarlierItems() -> FakeKeychain {
    let keychain = FakeKeychain()
    keychain.items = [
        "dev.lima.browser.google": ["default": Data(#"{"refreshToken":"1//r"}"#.utf8)],
        "dev.lima.browser.mcp.connection": ["c1": Data("bearer-one".utf8), "c2": Data("bearer-two".utf8)],
        "dev.lima.browser.mcp.oauth": ["c3": Data(#"{"accessToken":"a"}"#.utf8)],
        "some.other.app": ["x": Data("not Lima's".utf8)],
    ]
    return keychain
}

@Test func keychainSecretsMoveOnceAndAreDeletedThere() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secrets = SecretStore.standard(data: dir)
    let keychain = keychainWithEarlierItems()

    let report = KeychainMigration.run(into: secrets, from: keychain)
    #expect(report.moved == 4 && report.failed == 0)
    let fresh = SecretStore.standard(data: dir)
    #expect(try fresh.string("google.tokens") == #"{"refreshToken":"1//r"}"#)
    #expect(try fresh.string("mcp.connection/c1") == "bearer-one")
    #expect(try fresh.string("mcp.connection/c2") == "bearer-two")
    #expect(try fresh.string("mcp.oauth/c3") == #"{"accessToken":"a"}"#)
    // Lima's items are gone from the Keychain; another app's are untouched.
    #expect(keychain.items["dev.lima.browser.google"]?.isEmpty == true)
    #expect(keychain.items["dev.lima.browser.mcp.connection"]?.isEmpty == true)
    #expect(keychain.items["some.other.app"]?["x"] != nil)

    // Once moved, Lima never looks in the Keychain again.
    keychain.items["dev.lima.browser.google"] = ["default": Data("stale".utf8)]
    #expect(KeychainMigration.run(into: fresh, from: keychain).skipped)
    #expect(try fresh.string("google.tokens") == #"{"refreshToken":"1//r"}"#)
}

@Test func keychainMoveNeverLosesASecret() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secrets = SecretStore.standard(data: dir)
    let keychain = keychainWithEarlierItems()

    // A read that fails (you said no to macOS) leaves that item where it is
    // and the move runs again next launch.
    keychain.failReads = ["c2"]
    let first = KeychainMigration.run(into: secrets, from: keychain)
    #expect(first.failed == 1 && first.moved == 3)
    #expect(keychain.items["dev.lima.browser.mcp.connection"]?["c2"] == Data("bearer-two".utf8))
    #expect(try secrets.get(KeychainMigration.marker) == nil)

    // A move cut short after writing but before deleting: the store's copy
    // (which may be newer) wins and the Keychain copy goes.
    try secrets.set("bearer-two-newer", for: "mcp.connection/c2")
    keychain.failReads = []
    let second = KeychainMigration.run(into: secrets, from: keychain)
    #expect(second.failed == 0 && second.kept == 1)
    #expect(try SecretStore.standard(data: dir).string("mcp.connection/c2") == "bearer-two-newer")
    #expect(keychain.items["dev.lima.browser.mcp.connection"]?.isEmpty == true)
    #expect(try secrets.get(KeychainMigration.marker) != nil)
}

@Test func keychainItemsStayWhenTheStoreCantKeepThem() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appendingPathComponent("secrets")
    try SecretStore(url: url, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("a"))).set("x", for: "n")
    // The store won't open (wrong key): nothing may be deleted from the Keychain.
    let broken = SecretStore(url: url, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("b")))
    let keychain = keychainWithEarlierItems()
    let report = KeychainMigration.run(into: broken, from: keychain)
    #expect(report.moved == 0 && report.failed == 4)
    #expect(keychain.deleted.isEmpty)
    // And a delete that fails leaves the secret both places, to try again.
    let secrets = SecretStore.standard(data: folder())
    keychain.failDeletes = true
    #expect(KeychainMigration.run(into: secrets, from: keychain).failed == 4)
    #expect(try secrets.get(KeychainMigration.marker) == nil)
    #expect(try secrets.string("mcp.connection/c1") == "bearer-one")
    try? FileManager.default.removeItem(at: secrets.url.deletingLastPathComponent())
}
