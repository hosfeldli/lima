import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

/// The vault: one container whose sign-ins are kept encrypted while it's
/// locked (browser side: `LimaVault.sys.mjs`; design and limits:
/// docs/architecture/secrets.md, "The vault").
///
/// The runtime keeps the vault key and the sealed bundle; it never reads
/// what's inside (the browser's cookies for the vault's container). The key
/// is random, sealed to the Secure Enclave with a Touch ID-only gate
/// (`biometryCurrentSet`) where the Mac has Touch ID, or Touch ID-or-password
/// (`userPresence`) where it has a Secure Enclave but no Touch ID. Only
/// Lima's unlock card opens it: the card unwraps in its own process after
/// Touch ID. A Mac without a Secure Enclave keeps the key in the encrypted
/// store and the card checks it's you (a check, not a seal).
///
/// While unlocked the key is in this process's memory only; locking, the
/// last window closing and the runtime stopping forget it.
actor VaultState {
    private(set) var key: SymmetricKey?
    func set(_ key: SymmetricKey?) { self.key = key }
}

struct VaultKeyRecord: Codable, Sendable {
    var sealed: SealedKey
    var createdAt: Double
}

enum Vault {
    static let keyID = "vault.key"
    static let info = Data("lima-vault-key-v1".utf8)
    static let bundleInfo = Data("lima-vault-bundle-v1".utf8)
    /// Cookies for one container fit easily; this stops a runaway page.
    static let maxBundle = 8 * 1_048_576

    static func bundleURL(_ data: URL) -> URL { data.appendingPathComponent("vault/bundle.sealed") }

    /// The gate a new vault key gets on this Mac.
    static func gate(biometrics: Bool, enclave: Bool) -> KeyGate {
        guard enclave else { return .presence }
        return biometrics ? .biometry : .presence
    }

    /// Development and test profiles (`LIMA_KEY_FILE`) never use the
    /// Secure Enclave, so tests run without a person.
    static var enclaveAllowed: Bool {
        ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] == nil && SecureEnclave.isAvailable
    }

    static func seal(_ payload: JSONValue, key: SymmetricKey) throws -> Data {
        let plain = try JSONEncoder().encode(payload)
        guard plain.count <= maxBundle else { throw BridgeError(.badRequest, "The vault's data is too large to keep.") }
        return try AES.GCM.seal(plain, using: key, authenticating: bundleInfo).combined!
    }

    static func open(_ sealed: Data, key: SymmetricKey) throws -> JSONValue {
        let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: bundleInfo)
        return try JSONDecoder().decode(JSONValue.self, from: plain)
    }
}

extension Runtime {
    func vaultRecord() async -> VaultKeyRecord? {
        try? await store.get(VaultKeyRecord.self, collection: "settings", id: Vault.keyID)
    }

    func vaultStatus(_ record: VaultKeyRecord?, extra: [String: JSONValue] = [:]) async -> JSONValue {
        let unlocked = await vaultState.key != nil
        let bundle = Vault.bundleURL(paths.data)
        let saved = (try? FileManager.default.attributesOfItem(atPath: bundle.path)[.modificationDate] as? Date) ?? nil
        var fields: [String: JSONValue] = [
            "exists": .bool(record != nil),
            "unlocked": .bool(record != nil && unlocked),
            "gate": record.map { .string($0.sealed.effectiveGate.rawValue) } ?? .null,
            "enclave": .bool(record?.sealed.inEnclave == true),
            "biometrics": .bool(AppLock.biometricsAvailable),
            "savedAt": saved.map { .number(($0.timeIntervalSince1970 * 1000).rounded()) } ?? .null,
        ]
        fields.merge(extra) { _, new in new }
        return .object(fields)
    }

    /// Opens the vault key through the unlock card.
    private func openVaultKey(_ record: VaultKeyRecord, frame: UnlockCard.Frame?, pid: Int32?, detail: String?) async throws -> (UnlockCard.Outcome, SymmetricKey?) {
        let sealed = record.sealed
        if sealed.inEnclave, let handle = sealed.enclave, let peer = sealed.ephemeral {
            let request = UnlockCard.Request(purpose: .vault, detail: detail, frame: frame, pid: pid,
                                             agreement: .init(handle: handle, peer: peer, info: Vault.info, gate: sealed.effectiveGate))
            let outcome = await UnlockCardPresenter.shared.present(request, data: paths.data)
            guard outcome.result == .authenticated, let wrapping = outcome.key, wrapping.count == 32 else { return (outcome, nil) }
            return (outcome, try EnclaveSeal.open(sealed, info: Vault.info, wrapping: SymmetricKey(data: wrapping)))
        }
        // No Secure Enclave: the card confirms it's you, then the key opens.
        let outcome = await UnlockCardPresenter.shared.present(.init(purpose: .vault, detail: detail, frame: frame, pid: pid), data: paths.data)
        guard outcome.result == .authenticated else { return (outcome, nil) }
        return (outcome, try EnclaveSeal.open(sealed, info: Vault.info))
    }

    func registerVault() {
        register("vault.status") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return await vaultStatus(await vaultRecord())
        }
        // Makes the vault's key (unlocked, since you just made it).
        register("vault.create") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            if let record = await vaultRecord() { return await vaultStatus(record) }
            let key = SymmetricKey(size: .bits256)
            let enclave = Vault.enclaveAllowed
            let sealed = try EnclaveSeal.seal(key, info: Vault.info, gate: Vault.gate(biometrics: AppLock.biometricsAvailable, enclave: enclave), enclave: enclave)
            let record = VaultKeyRecord(sealed: sealed, createdAt: Date().timeIntervalSince1970 * 1000)
            try await store.put(record, collection: "settings", id: Vault.keyID)
            try? FileManager.default.removeItem(at: Vault.bundleURL(paths.data))
            await vaultState.set(key)
            return await vaultStatus(record)
        }
        // Touch ID in Lima's card, then what the vault kept (`payload`).
        register("vault.unlock") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let record = await vaultRecord() else { throw BridgeError(.badRequest, "There's no vault.") }
            var key = await vaultState.key
            var extra: [String: JSONValue] = [:]
            if key == nil {
                let frame = params?["frame"].flatMap { try? $0.decode(as: UnlockCard.Frame.self) }
                let pid = params?["pid"]?.doubleValue.map { Int32(clamping: Int($0)) }
                let outcome: UnlockCard.Outcome, opened: SymmetricKey?
                do {
                    (outcome, opened) = try await openVaultKey(record, frame: frame, pid: pid, detail: params.optionalString("detail"))
                } catch {
                    // A biometry key after the fingers changed can't open.
                    return await vaultStatus(record, extra: ["ok": .bool(false), "result": .string("failed"),
                        "message": .string("The vault's key can't be opened on this Mac any more. Reset the vault to use it again.")])
                }
                guard let opened else {
                    return await vaultStatus(record, extra: ["ok": .bool(false), "result": .string(outcome.result.rawValue),
                                                             "message": outcome.message.map(JSONValue.string) ?? .null])
                }
                key = opened
                await vaultState.set(opened)
                if let method = outcome.method { extra["method"] = .string(method.rawValue) }
            }
            var payload: JSONValue = .null
            if let sealed = try PrivateFile.readIfPresent(Vault.bundleURL(paths.data)), let key {
                do { payload = try Vault.open(sealed, key: key) } catch {
                    extra["message"] = .string("The vault's saved sign-ins were damaged and couldn't be opened.")
                }
            }
            extra["ok"] = .bool(true)
            extra["result"] = .string("authenticated")
            extra["payload"] = payload
            return await vaultStatus(record, extra: extra)
        }
        // Keeps `payload` sealed; `lock` forgets the key afterwards.
        register("vault.save") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let record = await vaultRecord() else { throw BridgeError(.badRequest, "There's no vault.") }
            guard let key = await vaultState.key else { throw BridgeError(.notAuthorized, "The vault is locked.") }
            let payload = params?["payload"] ?? .null
            try PrivateFile.write(try Vault.seal(payload, key: key), to: Vault.bundleURL(paths.data))
            if params.bool("lock", default: false) { await vaultState.set(nil) }
            return await vaultStatus(record)
        }
        register("vault.lock") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            await vaultState.set(nil)
            return await vaultStatus(await vaultRecord())
        }
        // Forgets the vault: its key and what it kept (sign in again).
        register("vault.reset") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            await vaultState.set(nil)
            try await store.delete(collection: "settings", id: Vault.keyID)
            try? FileManager.default.removeItem(at: Vault.bundleURL(paths.data))
            return await vaultStatus(nil)
        }
    }
}
