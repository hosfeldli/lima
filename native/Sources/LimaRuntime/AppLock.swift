import Foundation
import LimaProtocol
import LimaStorage
import LocalAuthentication

/// Lima's one Lock (Settings → Privacy & Security → Lock). The browser
/// draws the lock (the blur and the PIN card, LimaCensor); the runtime keeps
/// the PIN's hash, counts wrong tries, keeps whether Lima is locked
/// (`security.censor`, which survives a restart) and refuses connected apps
/// (MCP) and Shortcuts while Lima is locked.
///
/// With "Lock when Lima opens" Lima starts locked, and locks again when its
/// last window closes, so an app connected over MCP can't use Lima while
/// you're away from it.
final class AppLock: @unchecked Sendable {
    private let lock = NSLock()
    private var locked = false

    var isLocked: Bool { lock.withLock { locked } }
    func set(_ value: Bool) { lock.withLock { locked = value } }

    static let pinID = "security.pin"
    static let lockoutID = "security.pinLockout"
    /// Whether Lima is locked now (the record from Censor Mode, which became
    /// the Lock). The browser's `lima.censor.on` pref only mirrors it; this
    /// record turns off only after the right PIN or the unlock card's check,
    /// so editing prefs (about:config or prefs.js) can't unlock Lima.
    static let censorID = "security.censor"

    /// Whether this Mac can use Touch ID (no prompt).
    static var biometricsAvailable: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }
}

/// Censor Mode's saved state (AppLock.censorID).
struct CensorRecord: Codable, Sendable {
    var on: Bool
}

extension Runtime {
    func censorRecord() async -> CensorRecord? {
        try? await store.get(CensorRecord.self, collection: "settings", id: AppLock.censorID)
    }

    /// `known` false: nothing saved yet (Lima before 6.3), so the browser's
    /// pref decides, once.
    func censorStatus(_ record: CensorRecord?, ok: Bool = true, extra: [String: JSONValue] = [:]) -> JSONValue {
        var fields: [String: JSONValue] = ["ok": .bool(ok), "on": .bool(record?.on == true), "known": .bool(record != nil)]
        fields.merge(extra) { _, new in new }
        return .object(fields)
    }

    func pinRecord() async -> PINRecord? {
        try? await store.get(PINRecord.self, collection: "settings", id: AppLock.pinID)
    }

    func pinLockout() async -> PINLockout {
        (try? await store.get(PINLockout.self, collection: "settings", id: AppLock.lockoutID)) ?? PINLockout()
    }

    /// Called as the runtime opens and when the last window closes (or you
    /// lock Lima): then the session's resume token goes too (`endSession`).
    func relockIfPINSet(endSession: Bool = false) async {
        if endSession { await forgetResume() }
        // Locked notes you opened close too.
        await notes.relock()
        // So does the vault (the browser sealed it as its windows closed).
        await vaultState.set(nil)
        if let record = await pinRecord(), record.locksOnOpen { appLock.set(true) }
        // Locked when Lima last closed: still locked.
        if await censorRecord()?.on == true { appLock.set(true) }
    }

    func lockStatus(_ record: PINRecord?, _ lockout: PINLockout) -> JSONValue {
        .object([
            "enabled": .bool(record?.locksOnOpen == true),
            "pinSet": .bool(record != nil),
            // How many dots to show (nil: a PIN from before 6.2 whose length
            // Lima learns the next time it's entered), and whether to ask
            // once for a new 4-digit PIN.
            "pinLength": record?.length.map { .number(Double($0)) } ?? .null,
            "pinNeedsUpdate": .bool(record?.needsNewPIN == true),
            "locked": .bool(record?.locksOnOpen == true && appLock.isLocked),
            "biometrics": .bool(AppLock.biometricsAvailable),
            "wait": .number(lockout.wait().rounded(.up)),
            "failures": .number(Double(lockout.failures)),
            "attemptsBeforeWait": .number(Double(lockout.attemptsBeforeWait)),
        ])
    }

    /// One PIN attempt, rate limited. Returns whether it matched. A PIN from
    /// before 6.2 has its length noted the first time it matches, so the
    /// lock screen can check it as soon as its last digit is typed.
    private func attempt(_ pin: String, record: PINRecord) async throws -> Bool {
        var lockout = await pinLockout()
        let wait = lockout.wait()
        guard wait <= 0 else {
            throw BridgeError(.notAuthorized, "Too many wrong PINs. Try again in \(Self.waitText(wait)), or use your Mac's password.")
        }
        let matched = AppLockPIN.verify(pin, against: record)
        if matched { lockout.succeed() } else { lockout.fail() }
        try await store.put(lockout, collection: "settings", id: AppLock.lockoutID)
        if matched, record.length == nil {
            var learned = record
            learned.length = pin.count
            try await store.put(learned, collection: "settings", id: AppLock.pinID)
        }
        return matched
    }

    /// After a PIN try: whether it matched, any wait, and (once it matched)
    /// whether it's an older PIN that isn't 4 digits.
    private func attemptResult(_ matched: Bool, record: PINRecord) async -> JSONValue {
        let lockout = await pinLockout()
        return .object(["ok": .bool(matched), "wait": .number(lockout.wait().rounded(.up)),
                        "attemptsBeforeWait": .number(Double(lockout.attemptsBeforeWait)),
                        "pinNeedsUpdate": .bool(matched && record.needsNewPIN)])
    }

    static func waitText(_ seconds: TimeInterval) -> String {
        let seconds = Int(seconds.rounded(.up))
        if seconds < 60 { return "\(seconds) second\(seconds == 1 ? "" : "s")" }
        let minutes = (seconds + 59) / 60
        return "\(minutes) minute\(minutes == 1 ? "" : "s")"
    }

    /// The call says it's you (the card's `grant`, or `deviceOwner`).
    static func claimsOwner(_ params: JSONValue?) -> Bool {
        params?["grant"] != nil || params?["deviceOwner"]?.boolValue == true
    }

    func requireOwner(_ params: JSONValue?, for purposes: Set<UnlockCard.Purpose>) throws {
        guard ownerConfirmed(params, for: purposes) else {
            throw BridgeError(.notAuthorized, "Lima didn't confirm it's you. Try again.")
        }
    }

    func registerAppLock() {
        register("security.lock.status") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return lockStatus(await pinRecord(), await pinLockout())
        }
        // Lock now (the lock screen is up).
        register("security.lock.lock") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            await relockIfPINSet(endSession: true)
            return lockStatus(await pinRecord(), await pinLockout())
        }
        // Checks the PIN without unlocking anything: turning Censor Mode off.
        // Wrong PINs count, and wait, the same as on the lock screen.
        register("security.lock.check") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            if Self.claimsOwner(params) {
                try requireOwner(params, for: [.settings, .censor])
                try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
                return .object(["ok": .bool(true)])
            }
            guard let record = await pinRecord() else { throw BridgeError(.badRequest, "No PIN is set.") }
            let matched = try await attempt(try params.string("pin"), record: record)
            return await attemptResult(matched, record: record)
        }
        // Ask for the PIN when Lima opens, using a PIN already set for
        // Censor Mode (it has to be entered again), or stop asking while
        // keeping the PIN for Censor Mode.
        register("security.lock.requireOnOpen") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let found = await pinRecord() else { throw BridgeError(.badRequest, "No PIN is set.") }
            let on = params.bool("on", default: true)
            if Self.claimsOwner(params) {
                try requireOwner(params, for: [.settings])
            } else {
                guard try await attempt(params.optionalString("pin") ?? "", record: found) else {
                    throw BridgeError(.notAuthorized, "That isn't your PIN.")
                }
            }
            // Read again: a matching older PIN just had its length noted.
            var record = await pinRecord() ?? found
            record.lockOnOpen = on ? nil : false
            try await store.put(record, collection: "settings", id: AppLock.pinID)
            let resume = await markUnlocked()
            return lockStatus(record, await pinLockout()).withResume(resume)
        }
        register("security.lock.verify") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            guard let record = await pinRecord() else {
                appLock.set(false)
                return .object(["ok": .bool(true)])
            }
            let matched = try await attempt(try params.string("pin"), record: record)
            guard matched else { return await attemptResult(matched, record: record) }
            let resume = await markUnlocked()
            return await attemptResult(matched, record: record).withResume(resume)
        }
        // Unlock on the runtime's own evidence: a grant from its unlock card,
        // macOS's prompt where the card was unavailable (`deviceOwner`), or
        // the resume token of the session a restarted runtime interrupted.
        register("security.lock.release") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            if let token = params.optionalString("resume") {
                guard await resume(token) else { throw BridgeError(.notAuthorized, "Unlock Lima to continue.") }
                return lockStatus(await pinRecord(), await pinLockout()).withResume(token)
            }
            try requireOwner(params, for: [.unlock])
            try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
            let resume = await markUnlocked()
            return lockStatus(await pinRecord(), PINLockout()).withResume(resume)
        }
        // Set or change the PIN. Changing needs the current one.
        register("security.lock.setPIN") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            let pin = try params.string("pin")
            guard AppLockPIN.isAcceptable(pin) else { throw BridgeError(.badRequest, "A PIN is 4 digits (0–9).") }
            let existing = await pinRecord()
            if let existing {
                guard try await attempt(params.optionalString("current") ?? "", record: existing) else {
                    throw BridgeError(.notAuthorized, "That isn't your current PIN.")
                }
            }
            // A PIN set from Censor Mode's sheet doesn't lock Lima when it
            // opens; changing the PIN keeps whichever it was.
            let lockOnOpen = params?["lockOnOpen"]?.boolValue ?? (existing?.locksOnOpen ?? true)
            try await store.put(try AppLockPIN.make(pin, lockOnOpen: lockOnOpen), collection: "settings", id: AppLock.pinID)
            try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
            let resume = await markUnlocked()
            return lockStatus(await pinRecord(), PINLockout()).withResume(resume)
        }
        // The Lock: on needs nothing (and connected apps wait from then);
        // off is unlocking, and needs the PIN (counted like any other try)
        // or the unlock card's grant (`deviceOwner` only where the card
        // couldn't show), the only way when no PIN is set. Unlocking starts
        // a session, as `security.lock.verify` does.
        register("security.censor.status") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return censorStatus(await censorRecord())
        }
        register("security.censor.set") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            if params.bool("on", default: false) {
                try await store.put(CensorRecord(on: true), collection: "settings", id: AppLock.censorID)
                appLock.set(true)
                await forgetResume()
                return censorStatus(CensorRecord(on: true))
            }
            // Off already, or never saved: nothing to guard.
            if await censorRecord()?.on != true {
                try await store.put(CensorRecord(on: false), collection: "settings", id: AppLock.censorID)
                return censorStatus(CensorRecord(on: false))
            }
            var extra: [String: JSONValue] = [:]
            if Self.claimsOwner(params) {
                try requireOwner(params, for: [.censor, .unlock])
                try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
            } else {
                guard let record = await pinRecord() else {
                    throw BridgeError(.notAuthorized, "Unlock with Touch ID or your Mac's password.")
                }
                let matched = try await attempt(try params.string("pin"), record: record)
                let tried = await attemptResult(matched, record: record).objectValue ?? [:]
                if !matched { return censorStatus(CensorRecord(on: true), ok: false, extra: tried) }
                extra = tried
            }
            try await store.put(CensorRecord(on: false), collection: "settings", id: AppLock.censorID)
            let resume = await markUnlocked()
            return censorStatus(CensorRecord(on: false), extra: extra.merging(["ok": .bool(true)]) { _, new in new }).withResume(resume)
        }
        register("security.lock.disable") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            // The card's grant (or macOS's prompt where the card couldn't
            // show): the way back when you've forgotten the PIN.
            if Self.claimsOwner(params) {
                try requireOwner(params, for: [.settings])
            } else if let record = await pinRecord() {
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
