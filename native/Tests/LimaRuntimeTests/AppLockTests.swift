import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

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
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("2468")]).ok)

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
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("97531")]).ok)
    _ = await call(runtime, "security.lock.lock")
    for _ in 0..<5 { _ = await call(runtime, "security.lock.verify", ["pin": .string("00000")]) }
    // Now even the right PIN has to wait.
    let waiting = await call(runtime, "security.lock.verify", ["pin": .string("97531")])
    #expect(waiting.error?.code == .notAuthorized && waiting.error?.message.contains("Try again in") == true)
    #expect(await call(runtime, "security.lock.status").result?["wait"]?.doubleValue ?? 0 > 0)
    // Changing or removing the PIN is refused too.
    #expect(!(await call(runtime, "security.lock.setPIN", ["pin": .string("1234"), "current": .string("97531")]).ok))
    // macOS confirmed it's you: unlocked, and the count starts over.
    let released = await call(runtime, "security.lock.release")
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
    let (allowed, sheet) = try await answering(runtime, "once") { await app.tool("notes_search", ["query": .string("anything")]) }
    #expect(sheet != nil)
    #expect(allowed.error?.message.contains("locked") != true)
}
