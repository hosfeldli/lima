import Foundation
import LocalAuthentication
import Security

/// The one place Lima uses a keychain (docs/architecture/secrets.md, finding
/// L-2 of the December 2026 security review): the store's data key and the
/// secrets key, as items in the Data Protection keychain under Lima's own
/// access group.
///
/// That keychain never shows a prompt and has no password to type: an item
/// belongs to an access group, and only code signed by Lima's team with that
/// group in its provisioning profile can read it. Other apps running as you
/// can't, which a key sealed by the Secure Enclave in a file couldn't
/// promise (any process of yours can ask the Secure Enclave to use it).
///
/// Only Lima's helper app (`lima-helper.app … key-store`, `KeyStoreHelper`)
/// runs this, because only a bundle can carry a provisioning profile. A
/// build without the entitlement (development builds, tests, a release
/// before the profile exists) gets `KeyVaultError.unavailable` and Lima keeps
/// the key in its sealed file, as before.
///
/// Every query is: the Data Protection keychain, Lima's access group,
/// "after first unlock, this device only", never synchronised, and an
/// `LAContext` that forbids any interaction. Items are only added, never
/// changed or deleted, so a key in use can't be replaced.
public struct DataProtectionKeychain: KeyVault {
    public static let service = "dev.lima.keys"
    /// The access group's suffix; the full group is `<Team ID>.dev.lima.keys`.
    public static let groupSuffix = ".dev.lima.keys"

    public let accessGroup: String

    public init(accessGroup: String) {
        self.accessGroup = accessGroup
    }

    /// The group this process's signature grants, or nil (no entitlement:
    /// nothing is asked of the keychain at all).
    public static func signedAccessGroup() -> String? {
        guard let task = SecTaskCreateFromSelf(nil),
              let groups = SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil) as? [String]
        else { return nil }
        return groups.first { $0.hasSuffix(groupSuffix) && $0.count == 10 + groupSuffix.count }
    }

    private func query(_ account: String) -> [String: Any] {
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrAccessGroup as String: accessGroup,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context,
        ]
    }

    public func read(_ account: String) throws -> Data? {
        var request = query(account)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw KeyVaultError(status: status) }
        return data
    }

    public func add(_ account: String, _ key: Data) throws {
        var request = query(account)
        request[kSecValueData as String] = key
        request[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        request[kSecAttrLabel as String] = "Lima"
        let status = SecItemAdd(request as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeyVaultError(status: status) }
    }
}
