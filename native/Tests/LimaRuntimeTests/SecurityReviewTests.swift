import Darwin
import Foundation
import LimaAuthorization
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

// Fixes from the December 9 security review.

private func openRuntime(_ dir: URL) async throws -> Runtime {
    try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
}

private func standIn(_ dir: URL, _ answer: String) throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try Data(answer.utf8).write(to: dir.appendingPathComponent("unlock-card-standin"))
}

// MARK: L-1: Shortcuts actions only from Lima's helper app

@Test func onlyLimasHelperAppMayClaimTheShortcutsOrigin() {
    // A lima-host started from a shell (`lima-host shortcut …`) is signed
    // like the runtime but isn't the helper app macOS starts for a Shortcut.
    #expect(!OriginRules.allows(.shortcuts, peerIsLimaHost: true, peerIsLimaHelper: false))
    #expect(!OriginRules.allows(.shortcuts, peerIsLimaHost: false, peerIsLimaHelper: false))
    #expect(OriginRules.allows(.shortcuts, peerIsLimaHost: true, peerIsLimaHelper: true))
    #expect(OriginRules.allows(.browser, peerIsLimaHost: true, peerIsLimaHelper: false))
    #expect(!OriginRules.allows(.browser, peerIsLimaHost: false, peerIsLimaHelper: false))
    #expect(OriginRules.allows(.mcp, peerIsLimaHost: false, peerIsLimaHelper: false))

    let helper = "/Applications/Lima.app/Contents/MacOS/lima-helper.app"
    #expect(CodeTrust.isHelperPath(helper, helperBundle: helper))
    #expect(CodeTrust.isHelperPath(helper + "/Contents/MacOS/lima-host", helperBundle: helper))
    #expect(!CodeTrust.isHelperPath("/Applications/Lima.app/Contents/MacOS/lima-host", helperBundle: helper))
}

@Test(.timeLimit(.minutes(2))) func shortcutsActionsRefuseEveryOtherOrigin() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    let params: [String: JSONValue] = ["action": .string("searchNotes"), "query": .string("password")]
    #expect(await call(runtime, "shortcuts.run", params, origin: .mcp).error?.code == .notAuthorized)
    // The shortcuts origin itself reaches nothing but the Shortcuts actions.
    #expect(await call(runtime, "notes.list", origin: .shortcuts).error?.code == .notAuthorized)
}

// MARK: L-5: privileged subcommands need the runtime's one-time token

@Test func launchTokensWorkOnceForTheirPurposeWithinAMinute() {
    let tokens = LaunchTokens(lifetime: 60)
    let now = Date()
    let update = tokens.issue(.update, now: now)
    #expect(update.count == 64)
    #expect(!tokens.redeem(update, purpose: .rollback, now: now), "an update's token can't roll back")
    let rollback = tokens.issue(.rollback, now: now)
    #expect(tokens.redeem(rollback, purpose: .rollback, now: now))
    #expect(!tokens.redeem(rollback, purpose: .rollback, now: now), "once")
    let late = tokens.issue(.hotkeys, now: now)
    #expect(!tokens.redeem(late, purpose: .hotkeys, now: now.addingTimeInterval(61)))
    #expect(!tokens.redeem(String(repeating: "0", count: 64), purpose: .update, now: now))
    let fromParams = tokens.issue(.hotkeys, now: Date())
    #expect(!tokens.redeem(.object(["token": .string(fromParams), "purpose": .string("eraseDisk")])))
    #expect(tokens.redeem(.object(["token": .string(fromParams), "purpose": .string("hotkeys")])))
}

@Test func theTokenReachesTheChildOnStandardInputNotItsArguments() throws {
    let tokens = LaunchTokens()
    let child = Process()
    child.executableURL = URL(fileURLWithPath: "/bin/cat")
    let output = Pipe()
    child.standardOutput = output
    try tokens.run(child, purpose: .update)
    child.waitUntilExit()
    #expect(child.arguments?.isEmpty ?? true)
    let line = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    let token = line.trimmingCharacters(in: .newlines)
    #expect(tokens.redeem(token, purpose: .update))

    // The child's reader takes one line of 64 hex digits and nothing else.
    var fds: [Int32] = [0, 0]
    #expect(pipe(&fds) == 0)
    _ = (token + "\nmore").withCString { write(fds[1], $0, strlen($0)) }
    #expect(LaunchTokens.readToken(from: fds[0]) == token)
    close(fds[0]); close(fds[1])
    #expect(pipe(&fds) == 0)
    _ = "not a token\n".withCString { write(fds[1], $0, strlen($0)) }
    #expect(LaunchTokens.readToken(from: fds[0]) == nil)
    close(fds[1])
    #expect(LaunchTokens.readToken(from: fds[0], timeout: 100) == nil)
    close(fds[0])
}

@Test func aProcessTheRuntimeDidNotStartCantDriveAnInstall() {
    // This test's parent isn't lima-host, and nothing was issued.
    #expect(!LaunchTokens.verifyLaunch(.update, paths: RuntimePaths(data: URL(fileURLWithPath: "/nonexistent"), socket: "/nonexistent/s", lock: "/nonexistent/l")))
}

@Test func anUpdateOnlyMovesForwardAndOnlyARollbackGoesBack() throws {
    let root = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    func app(_ name: String, build: String) throws -> URL {
        let url = root.appendingPathComponent("\(name)/Lima.app")
        try FileManager.default.createDirectory(at: url.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        let plist: [String: Any] = ["CFBundleIdentifier": "app.lima.browser", "CFBundleVersion": build]
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: url.appendingPathComponent("Contents/Info.plist"))
        return url
    }
    let installed = try app("installed", build: "640")
    let older = try app("older", build: "630")
    let same = try app("same", build: "640")
    let newer = try app("newer", build: "641")
    #expect(UpdateApplier.buildOrderProblem(source: newer, target: installed, allowOlder: false) == nil)
    #expect(UpdateApplier.buildOrderProblem(source: older, target: installed, allowOlder: false) != nil)
    #expect(UpdateApplier.buildOrderProblem(source: same, target: installed, allowOlder: false) != nil)
    #expect(UpdateApplier.buildOrderProblem(source: older, target: installed, allowOlder: true) == nil)

    // apply refuses the older build before touching anything.
    let exited = Process()
    exited.executableURL = URL(fileURLWithPath: "/usr/bin/true")
    try exited.run()
    exited.waitUntilExit()
    let state = root.appendingPathComponent("state")
    let problem = UpdateApplier.apply(source: older, target: installed, state: state, waitFor: exited.processIdentifier, keepBackup: true, allowOlder: false)
    #expect(problem?.contains("isn't newer") == true)
    #expect(UpdateVerifier.bundleBuild(installed)?.build == 640)
}

// MARK: App lock: the runtime's own evidence

@Test(.timeLimit(.minutes(2))) func theBrowsersWordAloneNoLongerTurnsThingsOff() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("2468")]).ok)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).ok)
    _ = await call(runtime, "security.lock.lock")

    // The card can be shown (a stand-in here), so `deviceOwner` is refused.
    try standIn(dir, "cancelled")
    #expect(await call(runtime, "security.lock.release").error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.release", ["deviceOwner": .bool(true)]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "deviceOwner": .bool(true)]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.disable", ["deviceOwner": .bool(true)]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.status").result?["locked"]?.boolValue == true)
    #expect(await call(runtime, "security.censor.status").result?["on"]?.boolValue == true)

    // The card says yes: a one-time grant for that purpose.
    try standIn(dir, "touchid")
    let censor = await call(runtime, "security.auth.present", ["purpose": .string("censor")])
    let grant = try #require(censor.result?["grant"]?.stringValue)
    #expect(censor.result?["resume"] == nil, "only unlocking starts a session")
    #expect(await call(runtime, "security.lock.disable", ["grant": .string(grant)]).error?.code == .notAuthorized, "wrong purpose")
    let settings = try #require(await call(runtime, "security.auth.present", ["purpose": .string("settings")]).result?["grant"]?.stringValue)
    let censor2 = try #require(await call(runtime, "security.auth.present", ["purpose": .string("censor")]).result?["grant"]?.stringValue)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "grant": .string(censor2)]).result?["on"]?.boolValue == false)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).ok)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "grant": .string(censor2)]).error?.code == .notAuthorized, "once")
    #expect(await call(runtime, "security.lock.disable", ["grant": .string("forged")]).error?.code == .notAuthorized)
    #expect(await call(runtime, "security.lock.disable", ["grant": .string(settings)]).result?["pinSet"]?.boolValue == false)

    // The card unavailable: macOS's prompt in the browser stands in, once.
    try standIn(dir, "unavailable")
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("censor")]).result?["result"]?.stringValue == "unavailable")
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "deviceOwner": .bool(true)]).result?["on"]?.boolValue == false)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(true)]).ok)
    #expect(await call(runtime, "security.censor.set", ["on": .bool(false), "deviceOwner": .bool(true)]).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(2))) func aRestartedRuntimeResumesOnlyTheSessionItInterrupted() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("1357")]).ok)
    _ = await call(runtime, "security.lock.lock")
    let unlocked = await call(runtime, "security.lock.verify", ["pin": .string("1357")])
    let resume = try #require(unlocked.result?["resume"]?.stringValue)
    #expect(await call(runtime, "security.lock.verify", ["pin": .string("0000")]).result?["resume"] == nil)

    // A new runtime starts locked; the session's token puts it back.
    let restarted = try await openRuntime(dir)
    #expect(await call(restarted, "security.lock.status").result?["locked"]?.boolValue == true)
    #expect(await call(restarted, "security.lock.release", ["resume": .string(String(repeating: "a", count: 64))]).error?.code == .notAuthorized)
    #expect(await call(restarted, "security.lock.release", ["resume": .string(resume)]).result?["locked"]?.boolValue == false)

    // Once Lima locks, the token is void.
    _ = await call(restarted, "security.lock.lock")
    let again = try await openRuntime(dir)
    #expect(await call(again, "security.lock.release", ["resume": .string(resume)]).error?.code == .notAuthorized)
    #expect(await call(again, "security.lock.status").result?["locked"]?.boolValue == true)
}

// MARK: I-3: approvals retired

@Test(.timeLimit(.minutes(2))) func approvalMethodsAreGone() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(!runtime.methods.contains("auth.approve") && !runtime.methods.contains("auth.evaluate"))
    #expect(await call(runtime, "auth.approve").error?.code == .unknownMethod)
}
