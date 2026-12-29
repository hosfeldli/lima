import CryptoKit
import Foundation

/// Lima's own secrets: sign-in tokens, connection credentials and Google's
/// `gws` files. Lima never keeps them in the macOS Keychain.
///
/// They live in one file in Lima's data folder (`secrets`, 0600), sealed
/// with AES-GCM under a key of its own. In a release signed with Lima's
/// helper profile that key is an item in Lima's Data Protection keychain
/// group, which only Lima can read and which never prompts
/// (`BoundKeyProvider`); otherwise it's in `secrets-key`, sealed to this
/// Mac's Secure Enclave where it has one (`DeviceKeyProvider`), or readable
/// only by you where it hasn't (docs/architecture/secrets.md explains both).
///
/// The secrets key is separate from the notes key on purpose: a recovery
/// key exported for your notes never opens your sign-ins. Neither file is
/// in Lima's backups (Snapshots copy only the store) or in Time Machine: a
/// restored copy couldn't be opened, and tokens are easy to get again.
public final class SecretStore: @unchecked Sendable {
    public let url: URL
    public let keyProvider: KeyProvider
    private let lock = NSLock()
    private var cache: [String: Data]?

    static let aad = Data("lima-secrets-v1".utf8)

    struct Sealed: Codable {
        var v = 1
        var box: Data
    }

    public init(url: URL, keyProvider: KeyProvider) {
        self.url = url
        self.keyProvider = keyProvider
    }

    /// The store Lima uses: `secrets`, its key bound to Lima's signature
    /// through `vault` where the build can, or in `secrets-key` otherwise.
    public static func standard(data: URL, vault: KeyVault = NoKeyVault(reason: "no keychain item")) -> SecretStore {
        SecretStore(url: data.appendingPathComponent("secrets"),
                    keyProvider: BoundKeyProvider(file: DeviceKeyProvider(url: data.appendingPathComponent("secrets-key"), legacy: nil), vault: vault))
    }

    public var keyURL: URL? {
        (keyProvider as? BoundKeyProvider)?.url ?? (keyProvider as? DeviceKeyProvider)?.url ?? (keyProvider as? FileKeyProvider)?.url
    }

    // MARK: Reading and writing

    public func get(_ name: String) throws -> Data? {
        try lock.withLock { try load()[name] }
    }

    public func string(_ name: String) throws -> String? {
        try get(name).map { String(decoding: $0, as: UTF8.self) }
    }

    /// Sets (or, with nil, removes) one secret. Written before it returns.
    public func set(_ value: Data?, for name: String) throws {
        try update { $0[name] = value }
    }

    public func set(_ value: String?, for name: String) throws {
        try set(value.map { Data($0.utf8) }, for: name)
    }

    /// Forgets what's in memory, so the next read comes from the file.
    public func reload() { lock.withLock { cache = nil } }

    /// The names that start with `prefix`.
    public func names(prefix: String = "") throws -> [String] {
        try lock.withLock { try load().keys.filter { $0.hasPrefix(prefix) }.sorted() }
    }

    /// Several changes in one write.
    public func update(_ change: (inout [String: Data]) throws -> Void) throws {
        try lock.withLock {
            var values = try load()
            try change(&values)
            try save(values)
            cache = values
        }
    }

    // MARK: The file

    private func load() throws -> [String: Data] {
        if let cache { return cache }
        // Only a missing file means "no secrets yet". A file that won't open
        // stops here, so nothing overwrites secrets that are still there.
        guard let data = try PrivateFile.readIfPresent(url) else { cache = [:]; return [:] }
        let sealed = try JSONDecoder().decode(Sealed.self, from: data)
        let key = try keyProvider.loadOrCreateKey()
        let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed.box), using: key, authenticating: Self.aad)
        let values = try JSONDecoder().decode([String: Data].self, from: plain)
        cache = values
        return values
    }

    private func save(_ values: [String: Data]) throws {
        let key = try keyProvider.loadOrCreateKey()
        let plain = try JSONEncoder().encode(values)
        guard let box = try AES.GCM.seal(plain, using: key, authenticating: Self.aad).combined else { throw KeyProviderError.corruptKey }
        try PrivateFile.write(try JSONEncoder().encode(Sealed(box: box)), to: url)
        Self.excludeFromBackup(url)
        if let keyURL { Self.excludeFromBackup(keyURL) }
    }

    public static func excludeFromBackup(_ url: URL) {
        var file = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? file.setResourceValues(values)
    }
}
