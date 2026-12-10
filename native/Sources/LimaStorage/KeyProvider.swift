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
    /// The key moved to Lima's keychain item and this build can't open it.
    case inKeychain(String)

    public var description: String {
        switch self {
        case .keychain(let status): "keychain error \(status): \(SecCopyErrorMessageString(status, nil) as String? ?? "unknown")"
        case .corruptKey: "stored key has the wrong length"
        case .recovery(let message): "recovery: \(message)"
        case .inKeychain(let reason): "the key is kept in Lima's keychain item, and \(reason). Open Lima from Applications (a signed release) to use this data."
        }
    }
}

/// Where Lima 5 and early Lima 6 kept the data key: the login Keychain.
/// Lima no longer writes there. `DeviceKeyProvider` reads it once, seals it
/// to the Secure Enclave and removes it (`existingKey`, `remove` below).
public struct KeychainKeyProvider: Sendable {
    public let service: String
    public let account: String

    public init(service: String = "dev.lima.runtime", account: String = "data-encryption-key") {
        self.service = service
        self.account = account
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

    /// The sealed file: `SealedKey` with no gate (opening never asks).
    typealias Sealed = SealedKey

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
        try EnclaveSeal.seal(key, info: info, gate: .none, enclave: available)
    }

    static func open(_ sealed: Sealed) throws -> SymmetricKey {
        do { return try EnclaveSeal.open(sealed, info: info) } catch SealedKeyError.corrupt { throw KeyProviderError.corruptKey }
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
        // A write a kill cut short is finished or rolled back before reading.
        let journal = JournaledFile.journal(for: url)
        if FileManager.default.fileExists(atPath: journal.path) { JournaledFile.recover(journal: journal) }
        do {
            return try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        } catch let error as NSError where error.domain == NSPOSIXErrorDomain && error.code == Int(ENOENT) {
            return nil
        }
    }

    /// Written through `JournaledFile`: an intent, the bytes to a temporary
    /// file, fsync, rename, so a kill mid-write leaves the old file or the
    /// new one, never part of either.
    public static func write(_ data: Data, to url: URL) throws {
        let folder = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(folder.path, 0o700)
        try JournaledFile.write(data, to: url, permissions: 0o600)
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
