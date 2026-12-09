import Foundation
import LimaProtocol
import LimaStorage

/// The secrets behind Firefox's encrypted storage (saved card numbers,
/// encrypted backups), which Firefox would keep in the macOS Keychain. The
/// browser's `LimaKeyStore.sys.mjs` replaces Firefox's OSKeyStore service
/// and keeps them here, in Lima's secrets store, under `oskeystore/<label>`.
/// Only Lima's own browser interface can read them.
enum KeyStoreSecrets {
    static let prefix = "oskeystore/"

    static func name(_ params: JSONValue?) throws -> String {
        let label = try params.string("label")
        guard !label.isEmpty, label.count <= 200 else { throw BridgeError(.badRequest, "That isn't a key store label.") }
        return prefix + label
    }
}

extension Runtime {
    func registerKeyStore() {
        register("keystore.get") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            let secret = try secrets.get(try KeyStoreSecrets.name(params))
            return .object(["secret": secret.map { .string($0.base64EncodedString()) } ?? .null])
        }
        register("keystore.set") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let secret = Data(base64Encoded: try params.string("secret")), secret.count == 32 else {
                throw BridgeError(.badRequest, "A key store secret is 32 bytes.")
            }
            try secrets.set(secret, for: try KeyStoreSecrets.name(params))
            return .object(["ok": .bool(true)])
        }
        register("keystore.delete") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            try secrets.set(nil as Data?, for: try KeyStoreSecrets.name(params))
            return .object(["ok": .bool(true)])
        }
    }
}
