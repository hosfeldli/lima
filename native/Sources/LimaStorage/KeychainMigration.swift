import Foundation
import Security

/// Where earlier versions kept secrets: generic-password items in the login
/// Keychain. Only `KeychainMigration` reads it, once, to move them out.
public protocol LegacySecretSource: Sendable {
    /// Every account saved under `service`.
    func accounts(service: String) throws -> [String]
    func read(service: String, account: String) throws -> Data?
    func delete(service: String, account: String) throws
}

public enum LegacySecretError: Error, CustomStringConvertible {
    case keychain(OSStatus)
    public var description: String {
        switch self { case .keychain(let status): "Keychain error \(status)" }
    }
}

/// The login Keychain, for the one-time move only.
public struct LoginKeychain: LegacySecretSource {
    public init() {}

    public func accounts(service: String) throws -> [String] {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
        var items: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &items)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess else { throw LegacySecretError.keychain(status) }
        return ((items as? [[String: Any]]) ?? []).compactMap { $0[kSecAttrAccount as String] as? String }
    }

    public func read(service: String, account: String) throws -> Data? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true,
                                    kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw LegacySecretError.keychain(status) }
        return data
    }

    public func delete(service: String, account: String) throws {
        let status = SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account] as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw LegacySecretError.keychain(status) }
    }
}

/// Moves the secrets earlier versions kept in the Keychain into Lima's
/// secrets store, then deletes them from the Keychain.
///
/// Never loses one: each secret is written to the store and read back
/// before its Keychain item is deleted, and a secret the store already has
/// (a move cut short last time) is kept, not replaced. Anything that fails
/// stays in the Keychain and the move runs again next launch; once every
/// item has moved, a marker means Lima never looks in the Keychain again.
public enum KeychainMigration {
    public struct Item: Sendable, Equatable {
        public var service: String
        /// The secret's name: `prefix` + the Keychain account, or `name`
        /// for a service with one fixed account.
        public var prefix: String
        public var account: String?
    }

    /// Every Keychain item Lima 6.2 and earlier saved (the notes key moves
    /// separately, in `DeviceKeyProvider`).
    public static let items: [Item] = [
        Item(service: "dev.lima.browser.google", prefix: "google.tokens", account: "default"),
        Item(service: "dev.lima.browser.mcp.connection", prefix: "mcp.connection/", account: nil),
        Item(service: "dev.lima.browser.mcp.oauth", prefix: "mcp.oauth/", account: nil),
    ]

    public static let marker = "migration/keychain-v1"

    public struct Report: Sendable, Equatable {
        public var moved = 0
        public var kept = 0
        public var failed = 0
        public var skipped = false
    }

    @discardableResult
    public static func run(into secrets: SecretStore, from keychain: LegacySecretSource = LoginKeychain(), items: [Item] = items) -> Report {
        var report = Report()
        if (try? secrets.get(marker)) != nil { report.skipped = true; return report }
        for item in items {
            let accounts: [String]
            if let account = item.account { accounts = [account] }
            else {
                do { accounts = try keychain.accounts(service: item.service) } catch { report.failed += 1; continue }
            }
            for account in accounts {
                let name = item.account == nil ? item.prefix + account : item.prefix
                do {
                    guard let value = try keychain.read(service: item.service, account: account) else { continue }
                    if let existing = try secrets.get(name) {
                        // Moved last time; only the Keychain copy was left.
                        if existing != value { report.kept += 1 }
                    } else {
                        try secrets.set(value, for: name)
                        secrets.reload()
                        guard try secrets.get(name) == value else { report.failed += 1; continue }
                        report.moved += 1
                    }
                    try keychain.delete(service: item.service, account: account)
                } catch {
                    report.failed += 1
                }
            }
        }
        if report.failed == 0 { try? secrets.set(Data("done".utf8), for: marker) }
        return report
    }
}
