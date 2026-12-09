import CryptoKit
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

private func openRuntime(_ dir: URL) async throws -> Runtime {
    try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
}

private func answer(_ dir: URL, _ text: String) throws {
    try Data(text.utf8).write(to: dir.appendingPathComponent("unlock-card-standin"))
}

@Test(.timeLimit(.minutes(2))) func theVaultKeepsItsSignInsSealedAndOpensOnlyThroughTheCard() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)

    #expect(await call(runtime, "vault.status").result?["exists"]?.boolValue == false)
    #expect(await call(runtime, "vault.create", origin: .mcp).error?.code == .notAuthorized)
    let made = await call(runtime, "vault.create")
    #expect(made.result?["exists"]?.boolValue == true && made.result?["unlocked"]?.boolValue == true)
    // Test profiles never use the Secure Enclave; real ones seal there.
    #expect(made.result?["enclave"]?.boolValue == false)

    let cookies: JSONValue = .object(["cookies": .array([.object(["host": .string(".bank.example"), "name": .string("sid"), "value": .string("secret-session-value")])])])
    #expect(await call(runtime, "vault.save", ["payload": cookies, "lock": .bool(true)]).result?["unlocked"]?.boolValue == false)
    // On disk: sealed, never the cookie.
    let bundle = try Data(contentsOf: Vault.bundleURL(dir))
    #expect(!String(decoding: bundle, as: UTF8.self).contains("secret-session-value"))
    let mode = try FileManager.default.attributesOfItem(atPath: Vault.bundleURL(dir).path)[.posixPermissions] as? Int
    #expect(mode == 0o600)

    // Locked: nothing saves, and apps connected over MCP can't open it.
    #expect(await call(runtime, "vault.save", ["payload": .null]).error?.code == .notAuthorized)
    #expect(await call(runtime, "vault.unlock", origin: .mcp).error?.code == .notAuthorized)

    // Cancelled or "use PIN" in the card: still locked, nothing returned.
    try answer(dir, "cancelled")
    let refused = await call(runtime, "vault.unlock", ["detail": .string("Touch ID to open Bank.")])
    #expect(refused.result?["ok"]?.boolValue == false && refused.result?["payload"] == nil)
    #expect(await call(runtime, "vault.status").result?["unlocked"]?.boolValue == false)
    let asked = try JSONDecoder().decode(UnlockCard.Request.self, from: Data(contentsOf: dir.appendingPathComponent("unlock-card-standin.request.json")))
    #expect(asked.purpose == .vault && !asked.allowPIN && asked.detail == "Touch ID to open Bank.")

    try answer(dir, "authenticated")
    let opened = await call(runtime, "vault.unlock")
    #expect(opened.result?["ok"]?.boolValue == true && opened.result?["payload"] == cookies)
    #expect(await call(runtime, "vault.status").result?["unlocked"]?.boolValue == true)

    // The last window closing forgets the key.
    await runtime.relockIfPINSet()
    #expect(await call(runtime, "vault.status").result?["unlocked"]?.boolValue == false)

    // A new runtime starts locked and still opens it.
    let reopened = try await openRuntime(dir)
    #expect(await call(reopened, "vault.status").result?["unlocked"]?.boolValue == false)
    #expect(await call(reopened, "vault.unlock").result?["payload"] == cookies)

    // Reset forgets the key and what it kept.
    #expect(await call(reopened, "vault.reset").result?["exists"]?.boolValue == false)
    #expect(!FileManager.default.fileExists(atPath: Vault.bundleURL(dir).path))
}

@Test func aNewVaultKeyIsTouchIDOnlyWhereTheMacHasTouchID() {
    #expect(Vault.gate(biometrics: true, enclave: true) == .biometry)
    #expect(Vault.gate(biometrics: false, enclave: true) == .presence)
    #expect(Vault.gate(biometrics: true, enclave: false) == .presence)
}

@Test func aDamagedBundleOpensToNothingRatherThanFailing() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    _ = await call(runtime, "vault.create")
    _ = await call(runtime, "vault.save", ["payload": .object(["cookies": .array([])]), "lock": .bool(true)])
    try PrivateFile.write(Data("not sealed".utf8), to: Vault.bundleURL(dir))
    try answer(dir, "authenticated")
    let opened = await call(runtime, "vault.unlock")
    #expect(opened.result?["ok"]?.boolValue == true && opened.result?["payload"] == .null)
    #expect(opened.result?["message"]?.stringValue?.contains("damaged") == true)
}

@Test(.timeLimit(.minutes(2))) func firefoxsEncryptedStorageKeepsItsSecretInLimasStoreNotTheKeychain() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    let label: JSONValue = .string("Zen Encrypted Storage")
    #expect(await call(runtime, "keystore.get", ["label": label]).result?["secret"] == .null)
    let secret = Data((0..<32).map { UInt8($0) }).base64EncodedString()
    #expect(await call(runtime, "keystore.set", ["label": label, "secret": .string(secret)], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "keystore.set", ["label": label, "secret": .string("c2hvcnQ=")]).error?.code == .badRequest)
    #expect(await call(runtime, "keystore.set", ["label": label, "secret": .string(secret)]).ok)
    #expect(await call(runtime, "keystore.get", ["label": label]).result?["secret"]?.stringValue == secret)
    #expect(try runtime.secrets.get("oskeystore/Zen Encrypted Storage")?.base64EncodedString() == secret)
    #expect(await call(runtime, "keystore.get", ["label": label], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "keystore.delete", ["label": label]).ok)
    #expect(await call(runtime, "keystore.get", ["label": label]).result?["secret"] == .null)
}
