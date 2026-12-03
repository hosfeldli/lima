import CommonCrypto
import CryptoKit
import Foundation
import Security

/// Supplies the data-encryption key. The key is generated locally and never
/// leaves the device except through an explicit, passphrase-wrapped
/// recovery export (spec v2 §7). No network is ever involved.
public protocol KeyProvider: Sendable {
    func loadOrCreateKey() throws -> SymmetricKey
}

public enum KeyProviderError: Error, CustomStringConvertible {
    case keychain(OSStatus)
    case corruptKey
    case recovery(String)

    public var description: String {
        switch self {
        case .keychain(let status): "keychain error \(status): \(SecCopyErrorMessageString(status, nil) as String? ?? "unknown")"
        case .corruptKey: "stored key has the wrong length"
        case .recovery(let message): "recovery: \(message)"
        }
    }
}

/// Stores the 256-bit key in the login Keychain, readable only on this
/// device after first unlock. Release builds signed with a stable identity
/// keep Keychain access silent; ad-hoc dev builds may prompt after rebuilds.
public struct KeychainKeyProvider: KeyProvider {
    public let service: String
    public let account: String

    public init(service: String = "dev.lima.runtime", account: String = "data-encryption-key") {
        self.service = service
        self.account = account
    }

    public func loadOrCreateKey() throws -> SymmetricKey {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data {
            guard data.count == 32 else { throw KeyProviderError.corruptKey }
            return SymmetricKey(data: data)
        }
        guard status == errSecItemNotFound else { throw KeyProviderError.keychain(status) }

        let key = SymmetricKey(size: .bits256)
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrLabel as String: "Lima data encryption key",
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: key.withUnsafeBytes { Data($0) }
        ]
        let addStatus = SecItemAdd(add as CFDictionary, nil)
        guard addStatus == errSecSuccess else { throw KeyProviderError.keychain(addStatus) }
        return key
    }
}

/// The data key, sealed to this Mac's Secure Enclave and kept in a file
/// beside Lima's data. Opening it never asks anything, so updates can't stall
/// on a Keychain prompt. The file is useless on another Mac or to anyone who
/// copies it: only this Mac's Secure Enclave can unseal it, as a Keychain
/// item marked "this device only" was. Macs without a Secure Enclave keep
/// the key in the file, readable only by you (0600).
///
/// The first time, a key earlier versions kept in the Keychain moves here
/// (macOS may ask once), and the Keychain copy is removed.
public struct DeviceKeyProvider: KeyProvider {
    public let url: URL
    public let legacy: KeychainKeyProvider?

    public init(url: URL, legacy: KeychainKeyProvider? = KeychainKeyProvider()) {
        self.url = url
        self.legacy = legacy
    }

    struct Sealed: Codable {
        var v = 1
        /// The Secure Enclave key's opaque handle, the ephemeral public key
        /// and the AES-GCM box holding the data key.
        var enclave: Data?
        var ephemeral: Data?
        var box: Data?
        /// Without a Secure Enclave: the key itself.
        var plain: Data?
    }

    static let info = Data("lima-device-key-v1".utf8)

    public func loadOrCreateKey() throws -> SymmetricKey {
        // Only a missing file means "no key yet". Any other failure to read
        // it stops here: a new key would orphan every record sealed with
        // the old one.
        if let data = try PrivateFile.readIfPresent(url) {
            return try Self.open(try JSONDecoder().decode(Sealed.self, from: data))
        }
        let key = try legacy?.existingKey() ?? SymmetricKey(size: .bits256)
        let sealed = try Self.seal(key)
        // The Keychain copy goes only once the sealed copy is known to open.
        guard let reopened = try? Self.open(sealed), reopened.withUnsafeBytes({ Data($0) }) == key.withUnsafeBytes({ Data($0) }) else { throw KeyProviderError.corruptKey }
        try write(sealed)
        // The Keychain copy has moved; remove it so it can't prompt again.
        legacy?.remove()
        return key
    }

    func write(_ sealed: Sealed) throws {
        try PrivateFile.write(try JSONEncoder().encode(sealed), to: url)
    }

    static func seal(_ key: SymmetricKey, enclave available: Bool = SecureEnclave.isAvailable) throws -> Sealed {
        let raw = key.withUnsafeBytes { Data($0) }
        guard available else { return Sealed(plain: raw) }
        let device = try SecureEnclave.P256.KeyAgreement.PrivateKey()
        let ephemeral = P256.KeyAgreement.PrivateKey()
        let wrapping = try ephemeral.sharedSecretFromKeyAgreement(with: device.publicKey)
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
        let box = try AES.GCM.seal(raw, using: wrapping, authenticating: info)
        return Sealed(enclave: device.dataRepresentation, ephemeral: ephemeral.publicKey.x963Representation, box: box.combined)
    }

    static func open(_ sealed: Sealed) throws -> SymmetricKey {
        if let plain = sealed.plain {
            guard plain.count == 32 else { throw KeyProviderError.corruptKey }
            return SymmetricKey(data: plain)
        }
        guard let enclave = sealed.enclave, let ephemeral = sealed.ephemeral, let box = sealed.box else { throw KeyProviderError.corruptKey }
        let device = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: enclave)
        let wrapping = try device.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: ephemeral))
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
        let raw = try AES.GCM.open(AES.GCM.SealedBox(combined: box), using: wrapping, authenticating: info)
        guard raw.count == 32 else { throw KeyProviderError.corruptKey }
        return SymmetricKey(data: raw)
    }
}

extension KeychainKeyProvider {
    /// The key earlier versions kept in the Keychain, if there is one.
    func existingKey() throws -> SymmetricKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw KeyProviderError.keychain(status) }
        guard data.count == 32 else { throw KeyProviderError.corruptKey }
        return SymmetricKey(data: data)
    }

    func remove() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                       kSecAttrAccount as String: account] as CFDictionary)
    }
}

/// File-backed key for tests and for `LIMA_KEY_FILE` development overrides.
public struct FileKeyProvider: KeyProvider {
    public let url: URL
    public init(url: URL) { self.url = url }

    public func loadOrCreateKey() throws -> SymmetricKey {
        if let data = try PrivateFile.readIfPresent(url) {
            guard data.count == 32 else { throw KeyProviderError.corruptKey }
            return SymmetricKey(data: data)
        }
        let key = SymmetricKey(size: .bits256)
        try PrivateFile.write(key.withUnsafeBytes { Data($0) }, to: url)
        return key
    }
}

/// Files only you can read, never readable by anyone else even for a
/// moment: a 0600 temporary file in a 0700 folder, renamed into place.
public enum PrivateFile {
    /// The file's contents, or nil only when it doesn't exist.
    public static func readIfPresent(_ url: URL) throws -> Data? {
        do {
            return try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        } catch let error as NSError where error.domain == NSPOSIXErrorDomain && error.code == Int(ENOENT) {
            return nil
        }
    }

    public static func write(_ data: Data, to url: URL) throws {
        let folder = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(folder.path, 0o700)
        let temporary = folder.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
        let fd = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission, userInfo: [NSFilePathErrorKey: temporary.path]) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            try handle.synchronize()
            try handle.close()
            guard rename(temporary.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path]) }
        } catch {
            unlink(temporary.path)
            throw error
        }
    }
}

/// Passphrase-wrapped recovery key (spec v2 §7, "Local key recovery").
/// Format: JSON { v, salt, rounds, sealed } where sealed = AES-GCM(key) under
/// PBKDF2-SHA256(passphrase, salt, rounds).
public enum RecoveryKey {
    public struct Envelope: Codable, Sendable {
        public var v: Int
        public var salt: Data
        public var rounds: UInt32
        public var sealed: Data
    }

    public static let defaultRounds: UInt32 = 600_000

    public static func wrap(_ key: SymmetricKey, passphrase: String, rounds: UInt32 = defaultRounds) throws -> Envelope {
        guard passphrase.count >= 12 else { throw KeyProviderError.recovery("passphrase must be at least 12 characters") }
        var salt = Data(count: 16)
        _ = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        let wrapping = try derive(passphrase: passphrase, salt: salt, rounds: rounds)
        let sealed = try AES.GCM.seal(key.withUnsafeBytes { Data($0) }, using: wrapping, authenticating: Data("lima-recovery-v1".utf8))
        return Envelope(v: 1, salt: salt, rounds: rounds, sealed: sealed.combined!)
    }

    public static func unwrap(_ envelope: Envelope, passphrase: String) throws -> SymmetricKey {
        let wrapping = try derive(passphrase: passphrase, salt: envelope.salt, rounds: envelope.rounds)
        do {
            let box = try AES.GCM.SealedBox(combined: envelope.sealed)
            return SymmetricKey(data: try AES.GCM.open(box, using: wrapping, authenticating: Data("lima-recovery-v1".utf8)))
        } catch {
            throw KeyProviderError.recovery("wrong passphrase or damaged recovery file")
        }
    }

    static func derive(passphrase: String, salt: Data, rounds: UInt32) throws -> SymmetricKey {
        var derived = Data(count: 32)
        let password = Array(passphrase.utf8)
        let status = derived.withUnsafeMutableBytes { out in
            salt.withUnsafeBytes { saltBytes in
                CCKeyDerivationPBKDF(
                    CCPBKDFAlgorithm(kCCPBKDF2), password.map { Int8(bitPattern: $0) }, password.count,
                    saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count,
                    CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), rounds,
                    out.bindMemory(to: UInt8.self).baseAddress, 32
                )
            }
        }
        guard status == kCCSuccess else { throw KeyProviderError.recovery("key derivation failed (\(status))") }
        return SymmetricKey(data: derived)
    }
}
