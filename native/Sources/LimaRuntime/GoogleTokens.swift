import Foundation
import LimaProtocol
import LimaStorage
import Security

/// Google sign-in tokens (Settings → Integrations → Google): the refresh
/// token and the current access token, kept as one JSON value in the
/// Keychain, like other connection tokens. The browser does the OAuth
/// exchange and the read-only API calls; this only keeps the tokens.
///
/// Test and development profiles that bring their own data key
/// (`LIMA_KEY_FILE`) keep them in the encrypted store instead, so a test
/// never writes to the login Keychain.
enum GoogleTokens {
    static let service = "dev.lima.browser.google"
    static let account = "default"
    static let collection = "googleTokens"
    static let maximumBytes = 16_384

    /// Unit tests set this so they never touch the Keychain.
    nonisolated(unsafe) static var storeForTests = false
    static var usesStore: Bool { storeForTests || ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] != nil }

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func read(store: EncryptedStore) async -> String? {
        if usesStore { return try? await store.get(String.self, collection: collection, id: account) }
        var options = query
        options[kSecReturnData as String] = true
        options[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(options as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ text: String, store: EncryptedStore) async throws {
        if usesStore { try await store.put(text, collection: collection, id: account); return }
        var entry = query
        let update = [kSecValueData as String: Data(text.utf8)]
        let status = SecItemUpdate(entry as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return }
        if status == errSecItemNotFound {
            entry.merge(update) { _, data in data }
            entry[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            if SecItemAdd(entry as CFDictionary, nil) == errSecSuccess { return }
        }
        throw BridgeError(.notAuthorized, "Lima could not save your Google sign-in to the Keychain.")
    }

    static func remove(store: EncryptedStore) async {
        if usesStore { try? await store.delete(collection: collection, id: account); return }
        SecItemDelete(query as CFDictionary)
    }
}

extension Runtime {
    /// Browser-only: apps connected over MCP never reach Google tokens.
    func registerGoogleTokens() {
        register("google.tokens.get") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            return await GoogleTokens.read(store: self.store).map(JSONValue.string) ?? .null
        }
        register("google.tokens.set") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let value = try params.string("value")
            guard value.utf8.count <= GoogleTokens.maximumBytes else { throw BridgeError(.badRequest, "That sign-in is too large to keep.") }
            try await GoogleTokens.write(value, store: self.store)
            return .null
        }
        register("google.tokens.delete") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            await GoogleTokens.remove(store: self.store)
            return .null
        }
    }
}
