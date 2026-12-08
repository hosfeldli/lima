import Foundation
import LimaProtocol
import LimaStorage

/// Google sign-in tokens (Settings → Integrations → Google): the refresh
/// token and the current access token, kept as one JSON value in Lima's
/// secrets store (`SecretStore`), never the Keychain. The browser does the
/// OAuth exchange and the read-only API calls; this only keeps the tokens.
enum GoogleTokens {
    static let secret = "google.tokens"
    /// Where test profiles of earlier versions kept them (moved on launch).
    static let collection = "googleTokens"
    static let account = "default"
    static let maximumBytes = 16_384

    static func read(_ secrets: SecretStore) -> String? { try? secrets.string(secret) }

    static func write(_ text: String, _ secrets: SecretStore) throws {
        do { try secrets.set(text, for: secret) }
        catch { throw BridgeError(.internalError, "Lima could not save your Google sign-in.") }
    }

    static func remove(_ secrets: SecretStore) { try? secrets.set(nil as Data?, for: secret) }
}

extension Runtime {
    /// Browser-only: apps connected over MCP never reach Google tokens.
    func registerGoogleTokens() {
        register("google.tokens.get") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            return GoogleTokens.read(self.secrets).map(JSONValue.string) ?? .null
        }
        register("google.tokens.set") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let value = try params.string("value")
            guard value.utf8.count <= GoogleTokens.maximumBytes else { throw BridgeError(.badRequest, "That sign-in is too large to keep.") }
            try GoogleTokens.write(value, self.secrets)
            return .null
        }
        register("google.tokens.delete") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            GoogleTokens.remove(self.secrets)
            return .null
        }
    }
}
