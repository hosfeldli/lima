import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

private func openRuntime(_ dir: URL) async throws -> Runtime {
    try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
}

@Test(.timeLimit(.minutes(2))) func pinLocksLimaAndOnlyTheRightPINUnlocksIt() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)

    let off = await call(runtime, "security.lock.status")
    #expect(off.result?["enabled"]?.boolValue == false && off.result?["locked"]?.boolValue == false)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("12a")]).error?.code == .badRequest)
    // A new PIN is exactly 4 digits.
    for bad in ["123", "12345", "123456789012", "12a4", " 1234"] {
        let refused = await call(runtime, "security.lock.setPIN", ["pin": .string(bad)])
        #expect(refused.error?.code == .badRequest && refused.error?.message == "A PIN is 4 digits (0–9).", "\(bad)")
    }
    let set = await call(runtime, "security.lock.setPIN", ["pin": .string("2468")])
    #expect(set.ok && set.result?["pinLength"]?.doubleValue == 4 && set.result?["pinNeedsUpdate"]?.boolValue == false)

    // Only Lima's own interface manages the lock.
    #expect(await call(runtime, "security.lock.verify", ["pin": .string("2468")], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.release", origin: .mcp).error?.code == .notAuthorized)

    let locked = await call(runtime, "security.lock.lock")
    #expect(locked.result?["locked"]?.boolValue == true)
    let wrong = await call(runtime, "security.lock.verify", ["pin": .string("1111")])
    #expect(wrong.result?["ok"]?.boolValue == false && wrong.result?["attemptsBeforeWait"]?.doubleValue == 3)
    #expect(await call(runtime, "security.lock.status").result?["locked"]?.boolValue == true)
    let right = await call(runtime, "security.lock.verify", ["pin": .string("2468")])
    #expect(right.result?["ok"]?.boolValue == true)
    #expect(await call(runtime, "security.lock.status").result?["locked"]?.boolValue == false)

    // The hash, never the PIN, is what's stored.
    let record = try #require(await runtime.pinRecord())
    let encoded = String(decoding: try JSONEncoder().encode(record), as: UTF8.self)
    #expect(record.hash.count == 32 && !encoded.contains("2468"))

    // A new runtime starts locked while a PIN is set.
    let reopened = try await openRuntime(dir)
    #expect(await call(reopened, "security.lock.status").result?["locked"]?.boolValue == true)
}

@Test(.timeLimit(.minutes(2))) func wrongPINsLockOutUntilTheMacPasswordReleasesLima() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("9753")]).ok)
    _ = await call(runtime, "security.lock.lock")
    for _ in 0..<5 { _ = await call(runtime, "security.lock.verify", ["pin": .string("0000")]) }
    // Now even the right PIN has to wait.
    let waiting = await call(runtime, "security.lock.verify", ["pin": .string("9753")])
    #expect(waiting.error?.code == .notAuthorized && waiting.error?.message.contains("Try again in") == true)
    #expect(await call(runtime, "security.lock.status").result?["wait"]?.doubleValue ?? 0 > 0)
    // Changing or removing the PIN is refused too.
    #expect(!(await call(runtime, "security.lock.setPIN", ["pin": .string("1234"), "current": .string("9753")]).ok))
    // The browser's word alone doesn't unlock.
    #expect(await call(runtime, "security.lock.release").error?.code == .notAuthorized)
    // macOS confirmed it's you (a test profile has no card to ask): unlocked, and the count starts over.
    let released = await call(runtime, "security.lock.release", ["deviceOwner": .bool(true)])
    #expect(released.result?["locked"]?.boolValue == false && released.result?["wait"]?.doubleValue == 0)
    // Turning it off needs the PIN, or your Mac's password.
    #expect(await call(runtime, "security.lock.disable", ["pin": .string("1")]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.disable", ["deviceOwner": .bool(true)]).ok)
    #expect(await call(runtime, "security.lock.status").result?["enabled"]?.boolValue == false)
}

@Test(.timeLimit(.minutes(2))) func connectedAppsWaitWhileLimaIsLocked() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    let app = try await TestApp.connect(runtime)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("8080")]).ok)
    _ = await call(runtime, "security.lock.lock")
    let refused = await app.tool("notes_search", ["query": .string("anything")])
    #expect(refused.error?.code == .notAuthorized && refused.error?.message.contains("locked") == true)
    _ = await call(runtime, "security.lock.verify", ["pin": .string("8080")])
    let allowed = await app.tool("notes_search", ["query": .string("anything")])
    #expect(allowed.ok, "unlocked, the app goes on without asking")
}

@Test(.timeLimit(.minutes(2))) func aCensorModePINChecksWithoutLockingLimaWhenItOpens() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    // Set from Censor Mode's sheet: a PIN, but Lima still opens without one.
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("4321"), "lockOnOpen": .bool(false)]).ok)
    let status = await call(runtime, "security.lock.status")
    #expect(status.result?["pinSet"]?.boolValue == true && status.result?["enabled"]?.boolValue == false)
    let reopened = try await openRuntime(dir)
    #expect(await call(reopened, "security.lock.status").result?["locked"]?.boolValue == false)

    // Checking the PIN counts wrong tries but never unlocks or locks Lima.
    #expect(await call(reopened, "security.lock.check", ["pin": .string("4321")]).result?["ok"]?.boolValue == true)
    let wrong = await call(reopened, "security.lock.check", ["pin": .string("0000")])
    #expect(wrong.result?["ok"]?.boolValue == false && wrong.result?["attemptsBeforeWait"]?.doubleValue == 3)
    #expect(await call(reopened, "security.lock.check", ["pin": .string("4321")], origin: .mcp).error?.code == .notAuthorized)
    for _ in 0..<4 { _ = await call(reopened, "security.lock.check", ["pin": .string("0000")]) }
    #expect(await call(reopened, "security.lock.check", ["pin": .string("4321")]).error?.message.contains("Try again in") == true)
    // macOS confirmed it's you: the wait is over.
    #expect(await call(reopened, "security.lock.check", ["deviceOwner": .bool(true)]).ok)
    #expect(await call(reopened, "security.lock.check", ["pin": .string("4321")]).result?["ok"]?.boolValue == true)

    // Turning on "Require a PIN to open Lima" reuses it, after entering it.
    #expect(await call(reopened, "security.lock.requireOnOpen", ["pin": .string("9999")]).error?.code == .notAuthorized)
    #expect(await call(reopened, "security.lock.requireOnOpen", ["pin": .string("4321")]).result?["enabled"]?.boolValue == true)
    let third = try await openRuntime(dir)
    #expect(await call(third, "security.lock.status").result?["locked"]?.boolValue == true)
}

@Test(.timeLimit(.minutes(2))) func aLongerPINFromBeforeKeepsWorkingAndAsksForFourDigits() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    // Saved by an earlier Lima: six digits and no length on the record.
    let old = try AppLockPIN.seal("482916", rounds: 1_000, lockOnOpen: true, length: nil)
    try await runtime.store.put(old, collection: "settings", id: AppLock.pinID)
    _ = await call(runtime, "security.lock.lock")
    let before = await call(runtime, "security.lock.status")
    #expect(before.result?["locked"]?.boolValue == true && before.result?["pinNeedsUpdate"]?.boolValue == true)
    #expect(before.result?["pinLength"] == .null, "unknown until it's entered")

    // A wrong try learns nothing.
    #expect(await call(runtime, "security.lock.verify", ["pin": .string("4829")]).result?["ok"]?.boolValue == false)
    #expect(try #require(await runtime.pinRecord()).length == nil)

    // The old PIN unlocks, says it's due for 4 digits, and its length is noted.
    let right = await call(runtime, "security.lock.verify", ["pin": .string("482916")])
    #expect(right.result?["ok"]?.boolValue == true && right.result?["pinNeedsUpdate"]?.boolValue == true)
    let after = await call(runtime, "security.lock.status")
    #expect(after.result?["pinLength"]?.doubleValue == 6 && after.result?["pinNeedsUpdate"]?.boolValue == true)
    let record = try #require(await runtime.pinRecord())
    #expect(record.length == 6 && record.hash == old.hash, "only the length is new")
    let encoded = String(decoding: try JSONEncoder().encode(record), as: UTF8.self)
    #expect(!encoded.contains("482916"))

    // Changing it needs a 4-digit PIN; the old one is the current PIN.
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("135790"), "current": .string("482916")]).error?.code == .badRequest)
    let changed = await call(runtime, "security.lock.setPIN", ["pin": .string("1357"), "current": .string("482916")])
    #expect(changed.result?["pinLength"]?.doubleValue == 4 && changed.result?["pinNeedsUpdate"]?.boolValue == false)
    #expect(await call(runtime, "security.lock.verify", ["pin": .string("1357")]).result?["pinNeedsUpdate"]?.boolValue == false)
}

@Test(.timeLimit(.minutes(2))) func censorModeTurnsOffOnlyWithThePINOrTheMacAndSurvivesReopening() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    // Nothing saved yet: the browser's pref decides, once.
    let fresh = await call(runtime, "security.censor.status")
    #expect(fresh.result?["known"]?.boolValue == false && fresh.result?["on"]?.boolValue == false)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).result?["on"]?.boolValue == true)

    // No PIN: only macOS's check (the browser's deviceOwner) turns it off.
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "pin": .string("1234")]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.censor.status").result?["on"]?.boolValue == true)

    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("4321"), "lockOnOpen": .bool(false)]).ok)
    let wrong = await call(runtime, "security.censor.set", ["on": .bool(false), "pin": .string("0000")])
    #expect(wrong.result?["ok"]?.boolValue == false && wrong.result?["on"]?.boolValue == true && wrong.result?["attemptsBeforeWait"]?.doubleValue == 3)
    // Connected apps can't touch it.
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "deviceOwner": .bool(true)], origin: .mcp).error?.code == .notAuthorized)

    // Still on after reopening: it lives in the encrypted store, not a pref.
    let reopened = try await openRuntime(dir)
    let saved = await call(reopened, "security.censor.status")
    #expect(saved.result?["known"]?.boolValue == true && saved.result?["on"]?.boolValue == true)
    let right = await call(reopened, "security.censor.set", ["on": .bool(false), "pin": .string("4321")])
    #expect(right.result?["ok"]?.boolValue == true && right.result?["on"]?.boolValue == false)
    #expect(await call(reopened, "security.censor.set", ["on": .bool(true)]).ok)
    #expect(await call(reopened, "security.censor.set", ["on": .bool(false), "deviceOwner": .bool(true)]).result?["on"]?.boolValue == false)
    #expect(await call(reopened, "security.censor.status").result?["on"]?.boolValue == false)
}

@Test(.timeLimit(.minutes(2))) func lockingLimaHoldsConnectedAppsUntilItsUnlocked() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("2580"), "lockOnOpen": .bool(false)]).ok)
    #expect(runtime.appLock.isLocked == false)

    // Locking (⌃⌘H, Lock Lima, away or asleep) holds connected apps.
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).result?["on"]?.boolValue == true)
    #expect(runtime.appLock.isLocked)
    #expect(await call(runtime, "mcp.tool", ["name": .string("tabs_list")], origin: .mcp).error?.message.contains("Lima is locked") == true)

    // A wrong PIN keeps it locked; the right one unlocks and starts a session.
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "pin": .string("0000")]).result?["ok"]?.boolValue == false)
    #expect(runtime.appLock.isLocked)
    let unlocked = await call(runtime, "security.censor.set", ["on": .bool(false), "pin": .string("2580")])
    #expect(unlocked.result?["on"]?.boolValue == false && unlocked.result?["resume"]?.stringValue?.count == 64)
    #expect(runtime.appLock.isLocked == false)

    // Locked when Lima closed: still locked when the runtime opens again.
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).ok)
    let reopened = try await openRuntime(dir)
    #expect(reopened.appLock.isLocked)
}
