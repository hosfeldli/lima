import CryptoKit
import Foundation
import Security
import Testing
@testable import LimaStorage

/// A stand-in for Lima's Data Protection keychain item: tests never touch a
/// real keychain.
final class FakeVault: KeyVault, @unchecked Sendable {
    let lock = NSLock()
    var items: [String: Data] = [:]
    /// Every call throws this status (e.g. -34018, no entitlement).
    var status: OSStatus?
    /// Reads give back something else (a damaged item).
    var corruptReads = false
    var adds = 0

    func read(_ account: String) throws -> Data? {
        try lock.withLock {
            if let status { throw KeyVaultError(status: status) }
            return corruptReads ? items[account].map { Data($0.reversed()) } : items[account]
        }
    }

    func add(_ account: String, _ key: Data) throws {
        try lock.withLock {
            if let status { throw KeyVaultError(status: status) }
            guard items[account] == nil else { throw KeyVaultError(status: errSecDuplicateItem) }
            items[account] = key
            adds += 1
        }
    }
}

private func folder() -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("lima-bound-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func bytes(_ key: SymmetricKey) -> Data { key.withUnsafeBytes { Data($0) } }

/// An existing install: a sealed key file as Lima 6.0.1 to 6.4 wrote it.
private func existingKeyFile(_ url: URL) throws -> SymmetricKey {
    let key = SymmetricKey(size: .bits256)
    try PrivateFile.write(JSONEncoder().encode(DeviceKeyProvider.seal(key, enclave: false)), to: url)
    return key
}

private func provider(_ url: URL, _ vault: KeyVault) -> BoundKeyProvider {
    BoundKeyProvider(file: DeviceKeyProvider(url: url, legacy: nil), vault: vault)
}

@Test func anExistingKeyMovesToTheKeychainItemAndTheFileKeepsNoKey() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let key = try existingKeyFile(url)
    let vault = FakeVault()

    let bound = provider(url, vault)
    #expect(bytes(try bound.loadOrCreateKey()) == bytes(key))
    #expect(bound.binding == .keychain)
    #expect(vault.items.count == 1)
    #expect(vault.items.values.first == bytes(key))
    #expect(vault.items.keys.first?.hasPrefix("device-key/") == true)

    // The file now holds only where the key is and a check of it.
    let file = try Data(contentsOf: url)
    #expect(file.range(of: bytes(key)) == nil)
    #expect(file.range(of: Data(bytes(key).base64EncodedString().utf8)) == nil)
    let moved = try JSONDecoder().decode(MovedKey.self, from: file)
    #expect(moved.keychain == vault.items.keys.first)
    #expect(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int == 0o600)

    // The next launch opens the item, and moves nothing again.
    let again = provider(url, vault)
    #expect(bytes(try again.loadOrCreateKey()) == bytes(key))
    #expect(again.binding == .keychain)
    #expect(vault.adds == 1)
}

@Test func withoutTheEntitlementTheSealedFileStaysExactlyAsItWas() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let key = try existingKeyFile(url)
    let before = try Data(contentsOf: url)
    let vault = FakeVault()
    vault.status = errSecMissingEntitlement   // -34018: never a prompt, never a failure

    #expect(KeyVaultError(status: -34018) == .unavailable("this build isn't signed for Lima's keychain item (-34018)"))
    let bound = provider(url, vault)
    #expect(bytes(try bound.loadOrCreateKey()) == bytes(key))
    #expect(bound.binding == .plainFile)
    #expect(bound.note?.contains("-34018") == true)
    #expect(try Data(contentsOf: url) == before)

    // A new install without the entitlement makes the sealed file, as before.
    let fresh = dir.appendingPathComponent("secrets-key")
    let created = provider(fresh, vault)
    let made = try created.loadOrCreateKey()
    #expect(created.binding != .keychain)
    #expect(bytes(try DeviceKeyProvider(url: fresh, legacy: nil).loadOrCreateKey()) == bytes(made))
}

@Test func aMoveThatDoesntReadBackKeepsTheSealedFile() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let key = try existingKeyFile(url)
    let before = try Data(contentsOf: url)
    let vault = FakeVault()
    vault.corruptReads = true

    let bound = provider(url, vault)
    #expect(bytes(try bound.loadOrCreateKey()) == bytes(key))
    #expect(bound.binding != .keychain)
    #expect(try Data(contentsOf: url) == before, "the file goes only once the item reads back")

    // Other failures (a full disk, a keychain error) keep the file too.
    vault.corruptReads = false
    vault.status = errSecInteractionNotAllowed
    #expect(bytes(try provider(url, vault).loadOrCreateKey()) == bytes(key))
    #expect(try Data(contentsOf: url) == before)
}

@Test func aMoveCutShortBeforeTheFileChangedRunsAgainSafely() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let key = try existingKeyFile(url)
    let vault = FakeVault()
    // Last launch added the item, then stopped before writing the note.
    vault.items["device-key/\(UUID().uuidString)"] = bytes(key)

    let bound = provider(url, vault)
    #expect(bytes(try bound.loadOrCreateKey()) == bytes(key))
    #expect(bound.binding == .keychain)
    // A new item, never a replaced one.
    #expect(vault.items.count == 2)
    let moved = try JSONDecoder().decode(MovedKey.self, from: Data(contentsOf: url))
    #expect(vault.items[moved.keychain] == bytes(key))
}

@Test func aBuildThatCantReadTheItemStopsInsteadOfMakingANewKey() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    _ = try existingKeyFile(url)
    let vault = FakeVault()
    _ = try provider(url, vault).loadOrCreateKey()
    let moved = try Data(contentsOf: url)

    // A development build (no entitlement) on the same data.
    let unsigned = FakeVault()
    unsigned.status = errSecMissingEntitlement
    #expect(throws: KeyProviderError.self) { try provider(url, unsigned).loadOrCreateKey() }
    #expect(throws: KeyProviderError.self) { try provider(url, NoKeyVault(reason: "test")).loadOrCreateKey() }
    // The item is gone, or holds another key.
    #expect(throws: KeyProviderError.self) { try provider(url, FakeVault()).loadOrCreateKey() }
    let wrong = FakeVault()
    wrong.items = vault.items.mapValues { _ in bytes(SymmetricKey(size: .bits256)) }
    #expect(throws: KeyProviderError.self) { try provider(url, wrong).loadOrCreateKey() }
    // An earlier version reads the note as a key with nothing in it, and stops.
    #expect(throws: KeyProviderError.self) { try DeviceKeyProvider(url: url, legacy: nil).loadOrCreateKey() }
    #expect(try Data(contentsOf: url) == moved, "nothing replaced the note")
}

@Test func aNewInstallKeepsItsKeyInTheItemFromTheStart() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let vault = FakeVault()
    let bound = provider(url, vault)
    let key = try bound.loadOrCreateKey()
    #expect(bound.binding == .keychain)
    #expect(vault.items.values.first == bytes(key))
    #expect(try JSONDecoder().decode(MovedKey.self, from: Data(contentsOf: url)).check == MovedKey.check(key))
}

@Test func secretsMoveWithTheirKeyAndStillOpen() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    // Written by the sealed-file path (today's Lima, or a build without the profile).
    let before = SecretStore.standard(data: dir, vault: NoKeyVault(reason: "test"))
    try before.set("refresh-1//r", for: "google.tokens")
    try before.set(Data([9]), for: "oskeystore/Zen")

    let vault = FakeVault()
    let after = SecretStore.standard(data: dir, vault: vault)
    #expect(try after.string("google.tokens") == "refresh-1//r")
    #expect(try after.get("oskeystore/Zen") == Data([9]))
    #expect((after.keyProvider as? BoundKeyProvider)?.binding == .keychain)
    #expect(vault.items.keys.first?.hasPrefix("secrets-key/") == true)
    try after.set("refresh-2//r", for: "google.tokens")
    #expect(try SecretStore.standard(data: dir, vault: vault).string("google.tokens") == "refresh-2//r")
    #expect(try dir.appendingPathComponent("secrets-key").resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
}

@Test func theKeyOpensOncePerLaunch() throws {
    let dir = folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    _ = try existingKeyFile(url)
    let vault = FakeVault()
    _ = try provider(url, vault).loadOrCreateKey()
    final class Counting: KeyVault, @unchecked Sendable {
        let inner: FakeVault
        var reads = 0
        init(_ inner: FakeVault) { self.inner = inner }
        func read(_ account: String) throws -> Data? { reads += 1; return try inner.read(account) }
        func add(_ account: String, _ key: Data) throws { try inner.add(account, key) }
    }
    let counting = Counting(vault)
    let bound = provider(url, counting)
    for _ in 0..<5 { _ = try bound.loadOrCreateKey() }
    #expect(counting.reads == 1, "the helper runs once, not for every secret")
}
