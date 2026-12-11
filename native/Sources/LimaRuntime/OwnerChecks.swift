import CryptoKit
import Foundation
import LimaProtocol

/// Evidence that it's you, checked by the runtime rather than taken from
/// the browser's word.
///
/// The runtime runs Lima's unlock card itself (`security.auth.present`), so
/// when the card says it's you the runtime hands the browser a one-time
/// `grant` for that purpose. Methods that need the owner (turning Censor
/// Mode off, removing the PIN, unlocking) take that grant. A bare
/// `deviceOwner: true` counts only where the runtime couldn't show its card:
/// the card just reported `unavailable` for that purpose (the browser then
/// asks with macOS's own prompt), or a test profile with no stand-in.
///
/// After the runtime restarts while you're using Lima it starts locked; the
/// browser puts it back with the `resume` token the runtime gave it when it
/// last unlocked. Only its hash is kept (in the encrypted store), and it's
/// forgotten when Lima locks.
final class OwnerChecks: @unchecked Sendable {
    typealias Purpose = UnlockCard.Purpose
    static let resumeID = "security.lockResume"
    static let lifetime: TimeInterval = 120

    private let lock = NSLock()
    private var grants: [String: (Purpose, Date)] = [:]
    private var fallbacks: [Purpose: Date] = [:]
    private var resume: String?

    static func token() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        arc4random_buf(&bytes, bytes.count)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func digest(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// The card confirmed it's you for `purpose`.
    func grant(_ purpose: Purpose, now: Date = Date()) -> String {
        let token = Self.token()
        lock.withLock {
            grants = grants.filter { $0.value.1 > now }
            grants[token] = (purpose, now.addingTimeInterval(Self.lifetime))
        }
        return token
    }

    /// The card couldn't be shown for `purpose`: the browser's own macOS
    /// prompt may stand in, once, for two minutes.
    func cardUnavailable(_ purpose: Purpose, now: Date = Date()) {
        lock.withLock { fallbacks[purpose] = now.addingTimeInterval(Self.lifetime) }
    }

    /// Whether `params` carry the owner's confirmation for one of `purposes`.
    /// Consumes what it uses.
    func confirmed(_ params: JSONValue?, for purposes: Set<Purpose>, cardAvailable: Bool, now: Date = Date()) -> Bool {
        if let grant = params?["grant"]?.stringValue {
            return lock.withLock {
                guard let (purpose, expiry) = grants.removeValue(forKey: grant) else { return false }
                return purposes.contains(purpose) && expiry > now
            }
        }
        guard params?["deviceOwner"]?.boolValue == true else { return false }
        if !cardAvailable { return true }
        return lock.withLock {
            for purpose in purposes {
                if let expiry = fallbacks.removeValue(forKey: purpose), expiry > now { return true }
            }
            return false
        }
    }

    // MARK: Resume

    var currentResume: String? { lock.withLock { resume } }

    /// A token for this unlocked session (the same one until Lima locks).
    func resumeToken() -> (token: String, isNew: Bool) {
        lock.withLock {
            if let resume { return (resume, false) }
            let token = Self.token()
            resume = token
            return (token, true)
        }
    }

    func adopt(_ token: String) { lock.withLock { resume = token } }
    func forgetResume() { lock.withLock { resume = nil } }
}

extension Runtime {
    /// Whether the runtime can show its own card here. Test profiles
    /// (`LIMA_KEY_FILE`) can only when a stand-in answers for it.
    var unlockCardAvailable: Bool {
        if ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] != nil {
            return UnlockCardPresenter.standIn(data: paths.data) != nil
        }
        return CodeTrust.helperExecutable != nil
    }

    func ownerConfirmed(_ params: JSONValue?, for purposes: Set<UnlockCard.Purpose>) -> Bool {
        ownerChecks.confirmed(params, for: purposes, cardAvailable: unlockCardAvailable)
    }

    /// Unlocked by a check the runtime made (the PIN, its card, a grant):
    /// returns this session's resume token for the browser.
    func markUnlocked() async -> String {
        appLock.set(false)
        let (token, isNew) = ownerChecks.resumeToken()
        if isNew { try? await store.put(OwnerChecks.digest(token), collection: "settings", id: OwnerChecks.resumeID) }
        return token
    }

    /// Lima locked (or its last window closed): the resume token is void.
    func forgetResume() async {
        ownerChecks.forgetResume()
        try? await store.delete(collection: "settings", id: OwnerChecks.resumeID)
    }

    /// A runtime that restarted while you were using Lima: the browser's
    /// token from before puts it back as it was.
    func resume(_ token: String) async -> Bool {
        guard token.count == 64, let saved = try? await store.get(String.self, collection: "settings", id: OwnerChecks.resumeID),
              saved == OwnerChecks.digest(token) else { return false }
        ownerChecks.adopt(token)
        appLock.set(false)
        return true
    }
}

extension JSONValue {
    /// The object with `resume` added.
    func withResume(_ token: String) -> JSONValue {
        guard var fields = objectValue else { return self }
        fields["resume"] = .string(token)
        return .object(fields)
    }
}
