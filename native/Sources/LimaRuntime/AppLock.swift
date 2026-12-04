import Foundation
import LimaProtocol
import LimaStorage
import LocalAuthentication

/// "Require a PIN to open Lima" (Settings → Privacy & Security). The
/// browser draws the lock screen; the runtime keeps the PIN's hash, counts
/// wrong tries, and refuses connected apps (MCP) while Lima is locked.
///
/// Lima starts locked whenever a PIN is set, and locks again when its last
/// window closes, so an app connected over MCP can't use Lima while you're
/// away from it.
final class AppLock: @unchecked Sendable {
    private let lock = NSLock()
    private var locked = false

    var isLocked: Bool { lock.withLock { locked } }
    func set(_ value: Bool) { lock.withLock { locked = value } }

    static let pinID = "security.pin"
    static let lockoutID = "security.pinLockout"

    /// Whether this Mac can use Touch ID (no prompt).
    static var biometricsAvailable: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }
}

extension Runtime {
    func pinRecord() async -> PINRecord? {
        try? await store.get(PINRecord.self, collection: "settings", id: AppLock.pinID)
    }

    func pinLockout() async -> PINLockout {
        (try? await store.get(PINLockout.self, collection: "settings", id: AppLock.lockoutID)) ?? PINLockout()
    }

    /// Called as the runtime opens and when the last window closes.
    func relockIfPINSet() async {
        // Locked notes you opened close too.
        await notes.relock()
        if await pinRecord() != nil { appLock.set(true) }
    }

    func lockStatus(_ record: PINRecord?, _ lockout: PINLockout) -> JSONValue {
        .object([
            "enabled": .bool(record != nil),
            "locked": .bool(record != nil && appLock.isLocked),
            "biometrics": .bool(AppLock.biometricsAvailable),
            "wait": .number(lockout.wait().rounded(.up)),
            "failures": .number(Double(lockout.failures)),
            "attemptsBeforeWait": .number(Double(lockout.attemptsBeforeWait)),
        ])
    }

    /// One PIN attempt, rate limited. Returns whether it matched.
    private func attempt(_ pin: String, record: PINRecord) async throws -> Bool {
        var lockout = await pinLockout()
        let wait = lockout.wait()
        guard wait <= 0 else {
            throw BridgeError(.notAuthorized, "Too many wrong PINs. Try again in \(Self.waitText(wait)), or use your Mac's password.")
        }
        let matched = AppLockPIN.verify(pin, against: record)
        if matched { lockout.succeed() } else { lockout.fail() }
        try await store.put(lockout, collection: "settings", id: AppLock.lockoutID)
        return matched
    }

    static func waitText(_ seconds: TimeInterval) -> String {
        let seconds = Int(seconds.rounded(.up))
        if seconds < 60 { return "\(seconds) second\(seconds == 1 ? "" : "s")" }
        let minutes = (seconds + 59) / 60
        return "\(minutes) minute\(minutes == 1 ? "" : "s")"
    }

    func registerAppLock() {
        register("security.lock.status") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return lockStatus(await pinRecord(), await pinLockout())
        }
        // Lock now (the lock screen is up).
        register("security.lock.lock") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            await relockIfPINSet()
            return lockStatus(await pinRecord(), await pinLockout())
        }
        register("security.lock.verify") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let record = await pinRecord() else {
                appLock.set(false)
                return .object(["ok": .bool(true)])
            }
            let matched = try await attempt(try params.string("pin"), record: record)
            if matched { appLock.set(false) }
            let lockout = await pinLockout()
            return .object(["ok": .bool(matched), "wait": .number(lockout.wait().rounded(.up)),
                            "attemptsBeforeWait": .number(Double(lockout.attemptsBeforeWait))])
        }
        // The browser confirmed it's you with Touch ID or your Mac's
        // password (macOS's own prompt): unlock and forget wrong PINs.
        register("security.lock.release") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
            appLock.set(false)
            return lockStatus(await pinRecord(), PINLockout())
        }
        // Set or change the PIN. Changing needs the current one.
        register("security.lock.setPIN") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            let pin = try params.string("pin")
            guard AppLockPIN.isAcceptable(pin) else { throw BridgeError(.badRequest, "Use 4 to 12 digits.") }
            if let record = await pinRecord() {
                guard try await attempt(params.optionalString("current") ?? "", record: record) else {
                    throw BridgeError(.notAuthorized, "That isn't your current PIN.")
                }
            }
            try await store.put(try AppLockPIN.make(pin), collection: "settings", id: AppLock.pinID)
            try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
            appLock.set(false)
            return lockStatus(await pinRecord(), PINLockout())
        }
        register("security.lock.disable") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            // `deviceOwner`: the browser just confirmed your Mac's password or
            // Touch ID, the way back when you've forgotten the PIN.
            if !params.bool("deviceOwner", default: false), let record = await pinRecord() {
                guard try await attempt(params.optionalString("pin") ?? "", record: record) else {
                    throw BridgeError(.notAuthorized, "That isn't your PIN.")
                }
            }
            try await store.delete(collection: "settings", id: AppLock.pinID)
            try await store.delete(collection: "settings", id: AppLock.lockoutID)
            appLock.set(false)
            return lockStatus(nil, PINLockout())
        }
    }
}
