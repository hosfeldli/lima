import CryptoKit
import Foundation
import Security

/// Where a key can be kept so only Lima reads it: the Data Protection
/// keychain under Lima's access group (`DataProtectionKeychain`, through
/// Lima's helper app). Accounts are added once and never changed.
public protocol KeyVault: Sendable {
    /// The key saved as `account`, or nil. Throws `.unavailable` when this
    /// build can't use the keychain item (no entitlement or profile).
    func read(_ account: String) throws -> Data?
    /// Adds `account`. Never replaces one that's there.
    func add(_ account: String, _ key: Data) throws
}

public enum KeyVaultError: Error, Equatable, CustomStringConvertible {
    /// This build can't use Lima's keychain item: a development or test
    /// build, or a release signed without the provisioning profile.
    case unavailable(String)
    case failed(Int32)

    public init(status: OSStatus) {
        switch status {
        case errSecMissingEntitlement: self = .unavailable("this build isn't signed for Lima's keychain item (\(status))")
        case errSecNotAvailable: self = .unavailable("the keychain isn't available (\(status))")
        default: self = .failed(status)
        }
    }

    public var description: String {
        switch self {
        case .unavailable(let reason): "unavailable: \(reason)"
        case .failed(let status): "keychain error \(status)"
        }
    }
}

/// A build with no way to the keychain item (tests, `swift run`, builds
/// without the helper app).
public struct NoKeyVault: KeyVault {
    public let reason: String
    public init(reason: String) { self.reason = reason }
    public func read(_ account: String) throws -> Data? { throw KeyVaultError.unavailable(reason) }
    public func add(_ account: String, _ key: Data) throws { throw KeyVaultError.unavailable(reason) }
}

/// The data key or the secrets key, bound to Lima's signature where the
/// build can do that, and in the Secure Enclave–sealed file otherwise.
///
/// - **Keychain** (a release signed with Lima's helper profile): the key is
///   an item in the Data Protection keychain that only Lima's signed helper
///   can read, and the file holds only a note saying so (`MovedKey`: the
///   item's account and a check of the key, no key material). Nothing asks.
/// - **Sealed file** (today's path, unchanged: `DeviceKeyProvider`): when the
///   keychain item is unavailable. Other processes running as you can open
///   a Secure Enclave–sealed file, so Diagnostics says which one is in use.
///
/// The move happens once, the first time a build that can use the item
/// opens the key, in a crash-safe order: add the item under a new account,
/// read it back, then replace the file with the note (one atomic write).
/// A crash before the note leaves the sealed file, so the next launch moves
/// it again (the unused item is harmless). An earlier version or a
/// development build that finds the note can't open it and stops, instead
/// of making a new key that would orphan your data.
public final class BoundKeyProvider: KeyProvider, @unchecked Sendable {
    public enum Binding: String, Sendable {
        /// Lima's Data Protection keychain item.
        case keychain
        /// Sealed by this Mac's Secure Enclave, in a file.
        case enclaveFile
        /// A Mac without a Secure Enclave: the key in a 0600 file.
        case plainFile
        /// Not opened yet.
        case unknown
    }

    public let file: DeviceKeyProvider
    public let vault: KeyVault
    private let lock = NSLock()
    private var cached: SymmetricKey?
    private var _binding = Binding.unknown
    private var _note: String?

    public init(file: DeviceKeyProvider, vault: KeyVault) {
        self.file = file
        self.vault = vault
    }

    public var url: URL { file.url }
    /// Where the key is, once it has been opened.
    public var binding: Binding { lock.withLock { _binding } }
    /// Why the keychain item isn't in use, when it isn't.
    public var note: String? { lock.withLock { _note } }

    public func loadOrCreateKey() throws -> SymmetricKey {
        try lock.withLock {
            if let cached { return cached }
            let key = try resolve()
            cached = key
            return key
        }
    }

    private func resolve() throws -> SymmetricKey {
        let data = try PrivateFile.readIfPresent(file.url)
        if let data, let moved = try? JSONDecoder().decode(MovedKey.self, from: data) {
            return try openMoved(moved)
        }
        // Today's path: the sealed file, made the first time.
        let key = try file.loadOrCreateKey()
        let sealed = try? JSONDecoder().decode(SealedKey.self, from: PrivateFile.readIfPresent(file.url) ?? Data())
        _binding = sealed?.inEnclave == false ? .plainFile : .enclaveFile
        move(key)
        return key
    }

    private func openMoved(_ moved: MovedKey) throws -> SymmetricKey {
        let stored: Data?
        do {
            stored = try vault.read(moved.keychain)
        } catch {
            _note = Self.reason(error)
            throw KeyProviderError.inKeychain("this build of Lima can't read the keychain item that holds it (\(error))")
        }
        guard let stored, stored.count == 32 else {
            throw KeyProviderError.inKeychain("its keychain item is missing")
        }
        let key = SymmetricKey(data: stored)
        guard MovedKey.check(key) == moved.check else { throw KeyProviderError.inKeychain("its keychain item holds a different key") }
        _binding = .keychain
        _note = nil
        return key
    }

    /// Best effort: anything that fails leaves the sealed file in use.
    private func move(_ key: SymmetricKey) {
        let raw = key.withUnsafeBytes { Data($0) }
        // A new account every time: an item is never replaced, so a move
        // cut short, or an item left from a deleted data folder, can't
        // stand in for this key.
        let account = "\(file.url.lastPathComponent)/\(UUID().uuidString)"
        do {
            try vault.add(account, raw)
            guard try vault.read(account) == raw else {
                _note = "the keychain item didn't read back the same"
                return
            }
            try PrivateFile.write(try JSONEncoder().encode(MovedKey(keychain: account, check: MovedKey.check(key))), to: file.url)
            _binding = .keychain
            _note = nil
        } catch {
            _note = Self.reason(error)
        }
    }

    static func reason(_ error: Error) -> String {
        if case KeyVaultError.unavailable(let reason) = error { return reason }
        return "\(error)"
    }
}

/// What the key file holds once the key is in the keychain: the item's
/// account and a SHA-256 check of the key (so a wrong item is never used),
/// no key material. Earlier versions read it as a sealed key with nothing
/// inside and stop with "stored key has the wrong length".
public struct MovedKey: Codable, Equatable, Sendable {
    public var v = 2
    public var keychain: String
    public var check: String

    public init(keychain: String, check: String) {
        self.keychain = keychain
        self.check = check
    }

    public static func check(_ key: SymmetricKey) -> String {
        var hash = SHA256()
        hash.update(data: Data("lima-key-check-v1".utf8))
        key.withUnsafeBytes { hash.update(bufferPointer: $0) }
        return Data(hash.finalize()).base64EncodedString()
    }
}
