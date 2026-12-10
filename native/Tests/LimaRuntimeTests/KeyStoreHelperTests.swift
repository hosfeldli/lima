import CryptoKit
import Foundation
import Security
import Testing
@testable import LimaRuntime
@testable import LimaStorage

/// A keychain stand-in for the helper's side.
private final class MemoryVault: KeyVault, @unchecked Sendable {
    var items: [String: Data] = [:]
    var status: OSStatus?
    func read(_ account: String) throws -> Data? {
        if let status { throw KeyVaultError(status: status) }
        return items[account]
    }
    func add(_ account: String, _ key: Data) throws {
        if let status { throw KeyVaultError(status: status) }
        items[account] = key
    }
}

private func request(_ op: String, _ account: String = "device-key/a", key: Data? = nil) -> Data {
    try! JSONEncoder().encode(KeyStoreHelper.Request(op: op, account: account, key: key))
}

@Test func theKeyHelperAnswersOnlyLimasRuntime() {
    let vault = MemoryVault()
    vault.items["device-key/a"] = Data(repeating: 7, count: 32)
    // Another app that starts the helper gets nothing.
    let stranger = KeyStoreHelper.answer(request("read"), parentTrusted: false, inHelper: true, vault: vault)
    #expect(stranger.status == "unavailable" && stranger.key == nil)
    // Lima-host run outside the helper app has no entitlement to use.
    #expect(KeyStoreHelper.answer(request("read"), parentTrusted: true, inHelper: false, vault: vault).status == "unavailable")
    // Lima's runtime does.
    let answer = KeyStoreHelper.answer(request("read"), parentTrusted: true, inHelper: true, vault: vault)
    #expect(answer.status == "ok" && answer.key == Data(repeating: 7, count: 32))
    #expect(KeyStoreHelper.answer(request("read", "secrets-key/b"), parentTrusted: true, inHelper: true, vault: vault).status == "missing")
    #expect(KeyStoreHelper.answer(request("add", "secrets-key/b", key: Data(repeating: 1, count: 32)),
                                  parentTrusted: true, inHelper: true, vault: vault).status == "ok")
    #expect(KeyStoreHelper.answer(request("add", "x", key: Data([1])), parentTrusted: true, inHelper: true, vault: vault).status == "failed")
    #expect(KeyStoreHelper.answer(request("delete"), parentTrusted: true, inHelper: true, vault: vault).status == "failed")
}

@Test func aBuildWithoutTheEntitlementSaysUnavailableNeverFails() {
    // No entitlement at all: the keychain isn't asked.
    #expect(KeyStoreHelper.answer(request("read"), parentTrusted: true, inHelper: true, vault: nil).status == "unavailable")
    // The entitlement without a matching profile: -34018 from the keychain.
    let vault = MemoryVault()
    vault.status = errSecMissingEntitlement
    let answer = KeyStoreHelper.answer(request("read"), parentTrusted: true, inHelper: true, vault: vault)
    #expect(answer.status == "unavailable")
    #expect(HelperKeyVault.error(answer) == .unavailable(answer.reason ?? ""))
    // Test profiles never start the helper.
    #expect(HelperKeyVault.standard(environment: ["LIMA_KEY_FILE": "/tmp/k"]) is NoKeyVault)
}

@Test func diagnosticsSayWhereTheKeysAre() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lima-keycheck-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let vault = MemoryVault()
    let store = BoundKeyProvider(file: DeviceKeyProvider(url: dir.appendingPathComponent("device-key"), legacy: nil), vault: vault)
    let secrets = BoundKeyProvider(file: DeviceKeyProvider(url: dir.appendingPathComponent("secrets-key"), legacy: nil), vault: vault)
    _ = try store.loadOrCreateKey()
    _ = try secrets.loadOrCreateKey()
    let bound = Runtime.keyStorageCheck(store: store, secrets: secrets)
    #expect(bound.state == "ok" && bound.detail.contains("keychain item"))

    let unsigned = MemoryVault()
    unsigned.status = errSecMissingEntitlement
    let fallback = BoundKeyProvider(file: DeviceKeyProvider(url: dir.appendingPathComponent("other-key"), legacy: nil), vault: unsigned)
    _ = try fallback.loadOrCreateKey()
    let check = Runtime.keyStorageCheck(store: fallback, secrets: nil)
    #expect(check.state == "warn")
    #expect(check.detail.contains("Other apps running as you"))
    #expect(check.detail.contains("isn't signed for Lima's keychain item"))
    #expect(Runtime.keyStorageCheck(store: nil, secrets: nil).state == "unknown")
}
