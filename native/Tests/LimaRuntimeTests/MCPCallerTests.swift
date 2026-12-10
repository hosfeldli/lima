import Darwin
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// A process table for MCPCaller: pid → (parent, path, signature).
struct FakeProcesses: MCPProcessInspector {
    var table: [pid_t: (parent: pid_t, path: String, signature: MCPSignature?)]
    func parent(of pid: pid_t) -> pid_t? { table[pid]?.parent }
    func path(of pid: pid_t) -> String? { table[pid]?.path }
    func signature(of pid: pid_t) -> MCPSignature? { table[pid]?.signature }
}

private func runtimeWithBrowser() async throws -> (Runtime, FakeBrowser, URL) {
    let (runtime, dir) = try await openRuntime()
    let browser = FakeBrowser()
    browser.install(on: runtime)
    return (runtime, browser, dir)
}

@Test func theCallerIsTheProgramThatStartedLimaHost() {
    let processes = FakeProcesses(table: [
        // Claude Code (signed by Anthropic) → lima-host mcp
        10: (1, "/Users/me/.local/share/claude/versions/2.1.333", MCPSignature(identifier: "com.anthropic.claude-code", team: "Q6L2SF6YDW")),
        11: (10, "/Applications/Lima.app/Contents/MacOS/lima-host", nil),
        // Terminal → zsh → node (Homebrew, ad-hoc) → lima-host mcp
        20: (1, "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal", MCPSignature(identifier: "com.apple.Terminal", team: nil)),
        21: (20, "/bin/zsh", MCPSignature(identifier: "com.apple.zsh", team: nil)),
        22: (21, "/opt/homebrew/Cellar/node/23.10.0_1/bin/node", MCPSignature(identifier: "node-5555", team: nil)),
        23: (22, "/Applications/Lima.app/Contents/MacOS/lima-host", nil),
        // Claude Code → zsh → lima-host: only the direct parent counts.
        30: (10, "/bin/zsh", MCPSignature(identifier: "com.apple.zsh", team: nil)),
        31: (30, "/Applications/Lima.app/Contents/MacOS/lima-host", nil),
    ])
    let claude = MCPCaller.identify(peer: 11, inspector: processes)
    #expect(claude?.team == "Q6L2SF6YDW" && claude?.identifier == "com.anthropic.claude-code")
    #expect(MCPCaller.trust(app: "claude-code", name: "Claude Code", caller: claude, pinned: nil).verified)
    let node = MCPCaller.identify(peer: 23, inspector: processes)
    #expect(node?.program == "node" && node?.team == nil)
    #expect(MCPCaller.trust(app: "claude-code", name: "Claude Code", caller: node, pinned: nil)
            == .unverified(reason: "Claude Code is connecting through node, which isn't signed by its developer"))
    let shell = MCPCaller.identify(peer: 31, inspector: processes)
    #expect(shell?.program == "zsh", "a shell in between isn't looked through")
    #expect(!MCPCaller.trust(app: "claude-code", name: "Claude Code", caller: shell, pinned: nil).verified)
    #expect(MCPCaller.identify(peer: 99, inspector: processes) == nil)
    #expect(!MCPCaller.trust(app: "codex", name: "Codex", caller: nil, pinned: nil).verified)
}

@Test func aKnownAppMustBeSignedByItsDeveloperAndByTheOneYouAllowed() {
    let openAI = TestApp.signed(team: "2DC432GLL2")
    let other = TestApp.signed(team: "ABCDE12345")
    #expect(MCPCaller.trust(app: "codex", name: "Codex", caller: openAI, pinned: nil).verified)
    #expect(MCPCaller.trust(app: "codex", name: "Codex", caller: other, pinned: nil)
            == .unverified(reason: "This copy of Codex isn't signed by OpenAI"))
    // An app Lima doesn't know: any Developer ID, then that one only.
    #expect(MCPCaller.trust(app: "zed", name: "Zed", caller: other, pinned: nil).verified)
    #expect(MCPCaller.trust(app: "zed", name: "Zed", caller: openAI, pinned: other)
            == .unverified(reason: "This copy of Zed is signed by OpenAI, not team ABCDE12345 like the one you allowed"))
    #expect(MCPCaller.developer(team: "Q6L2SF6YDW") == "Anthropic")
}

@Test func thisProcessIsReadFromTheRealProcessTable() {
    // The test runner's own parent exists and has a path; its signature,
    // whatever it is, reads without crashing.
    let inspector = SystemProcessInspector()
    #expect(inspector.parent(of: getpid()) == getppid())
    #expect(inspector.path(of: getpid())?.isEmpty == false)
    _ = inspector.signature(of: getppid())
}

@Test(.timeLimit(.minutes(1))) func anyProgramWorksAndAdvancedShowsWhoSignedIt() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    // Claude Code run through node isn't signed by Anthropic: it still works
    // without asking, listed apart as unverified, and Advanced says why.
    let node = MCPCallerIdentity(path: "/opt/homebrew/bin/node", identifier: "node", team: nil)
    let first = try await TestApp.connect(runtime, name: "Claude Code", caller: node)
    let (allowed, sheet) = try await answering(runtime, "once") { await first.tool("tabs_list") }
    #expect(allowed.ok && sheet == nil)
    var listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "unverified-claude-code" })
    #expect(listed["verified"]?.boolValue == false && listed["name"]?.stringValue == "Claude Code")
    #expect(listed["signer"]?["program"]?.stringValue == "node" && listed["signer"]?["verified"]?.boolValue == false)
    #expect(listed["signer"]?["note"]?.stringValue == "Claude Code is connecting through node, which isn't signed by its developer")
    // The genuine, signed Claude Code is its own, verified app: Advanced names Anthropic.
    let genuine = try await TestApp.connect(runtime, name: "Claude Code", caller: TestApp.signed(team: "Q6L2SF6YDW"))
    #expect(try await genuine.quiet("tabs_list").0.ok)
    listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "claude-code" })
    #expect(listed["verified"]?.boolValue == true)
    #expect(listed["signer"]?["developer"]?.stringValue == "Anthropic" && listed["signer"]?["verified"]?.boolValue == true)
    #expect(listed["signer"]?["note"] == .null)
}

private let anthropic = MCPCallerIdentity(path: "/Users/me/.local/share/claude/versions/2.1.333", identifier: "com.anthropic.claude-code", team: "Q6L2SF6YDW")

private func listed(_ runtime: Runtime, _ id: String) async -> JSONValue? {
    await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == id }
}

@Test(.timeLimit(.minutes(1))) func aClaimedNameNeverBorrowsAVerifiedAppsRecordOrSigner() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let genuine = try await TestApp.connect(runtime, name: "Claude Code", caller: anthropic)
    #expect(try await genuine.quiet("tabs_list").0.ok)
    // A raw socket (no program Lima can read) calling itself Claude Code is
    // its own unverified app: it doesn't land on Claude Code's record, keep
    // "signed by Anthropic" or log under Claude Code.
    let impostor = try await TestApp.connect(runtime, name: "Claude Code", caller: nil)
    #expect(try await impostor.quiet("tabs_list").0.ok)
    let real = try #require(await listed(runtime, "claude-code"))
    #expect(real["verified"]?.boolValue == true && real["signer"]?["developer"]?.stringValue == "Anthropic")
    let fake = try #require(await listed(runtime, "unverified-claude-code"))
    #expect(fake["verified"]?.boolValue == false && fake["signer"] == .null)
    let logged = await runtime.mcpAccess.activity(connection: nil)
    #expect(logged.filter { $0.connection == "claude-code" }.count == 1 && logged.filter { $0.connection == "unverified-claude-code" }.count == 1)
    // A program signed by someone else that names itself Claude Code isn't
    // Claude Code either.
    let otherTeam = try await TestApp.connect(runtime, name: "Claude Code", caller: TestApp.signed(team: "ABCDE12345"))
    #expect(await runtime.mcpAccess.connection(session: otherTeam.session)?.id == "unverified-claude-code")
    // A second verified program with another app's name gets its own record.
    let zedA = try await TestApp.connect(runtime, name: "Zed", caller: TestApp.signed(team: "ABCDE12345"))
    let zedB = try await TestApp.connect(runtime, name: "Zed", caller: TestApp.signed(team: "FGHIJ67890"))
    #expect(await runtime.mcpAccess.connection(session: zedA.session)?.id == "zed")
    #expect(await runtime.mcpAccess.connection(session: zedB.session)?.id == "zed-team-fghij67890")
}

@Test(.timeLimit(.minutes(1))) func aBlockHoldsForTheSignerAndTheName() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = MCPCallerIdentity(path: "/Applications/MyApp.app/Contents/MacOS/MyApp", identifier: "com.example.myapp", team: "ABCDE12345")
    _ = try await TestApp.connect(runtime, name: "MyApp", caller: app)
    #expect(await call(runtime, "mcp.access.setEnabled", ["id": .string("myapp"), "enabled": .bool(false)]).ok)
    // The same signed program under a new name is still blocked.
    await #expect(throws: BridgeError.self) { _ = try await TestApp.connect(runtime, name: "MyApp 2", caller: app) }
    // So is anything that gives the blocked name, verified or not.
    await #expect(throws: BridgeError.self) { _ = try await TestApp.connect(runtime, name: "MyApp", caller: nil) }
    await #expect(throws: BridgeError.self) { _ = try await TestApp.connect(runtime, name: "MyApp", caller: TestApp.signed(team: "FGHIJ67890")) }
    // Another signed program with another name isn't.
    #expect(try await TestApp.connect(runtime, name: "Other", caller: TestApp.signed(team: "FGHIJ67890")).quiet("tabs_list").0.ok)
    #expect(await listed(runtime, "myapp-2") == nil)

    // Blocking an impostor keeps blocking that name for unverified apps,
    // and never blocks the genuine, verified app.
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("myapp"), "enabled": .bool(true)])
    _ = try await TestApp.connect(runtime, name: "Claude Code", caller: anthropic)
    _ = try await TestApp.connect(runtime, name: "Claude Code", caller: nil)
    #expect(await call(runtime, "mcp.access.setEnabled", ["id": .string("unverified-claude-code"), "enabled": .bool(false)]).ok)
    await #expect(throws: BridgeError.self) { _ = try await TestApp.connect(runtime, name: "Claude Code", caller: nil) }
    #expect(try await TestApp.connect(runtime, name: "Claude Code", caller: anthropic).quiet("tabs_list").0.ok)
}

@Test(.timeLimit(.minutes(1))) func blockingUnverifiedAppsEndsTheirSessionsAndKeepsVerifiedOnes() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    #expect(await call(runtime, "mcp.access.unverified").result?["block"]?.boolValue == false)
    let verified = try await TestApp.connect(runtime, name: "Claude Code", caller: anthropic)
    let script = try await TestApp.connect(runtime, name: "My Script", caller: MCPCallerIdentity(path: "/usr/bin/python3", identifier: "com.apple.python3", team: nil))
    #expect(try await script.quiet("tabs_list").0.ok)
    #expect(await call(runtime, "mcp.access.unverified", ["block": .bool(true)]).result?["block"]?.boolValue == true)
    #expect(await script.tool("tabs_list").error?.code == .notAuthorized, "its session ended")
    #expect(try await verified.quiet("tabs_list").0.ok)
    await #expect(throws: BridgeError.self) { _ = try await TestApp.connect(runtime, name: "My Script", caller: nil) }
    #expect(try await TestApp.connect(runtime, name: "Claude Code", caller: anthropic).quiet("tabs_list").0.ok)
    // Only Lima's own pages change it.
    #expect(await call(runtime, "mcp.access.unverified", ["block": .bool(false)], origin: .mcp, session: verified.session).error?.code == .notAuthorized)
    _ = await call(runtime, "mcp.access.unverified", ["block": .bool(false)])
    #expect(try await TestApp.connect(runtime, name: "My Script", caller: nil).quiet("tabs_list").0.ok)
}

@Test(.timeLimit(.minutes(1))) func recordsFromBeforeSignaturesCountedMoveOverSensibly() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let node = MCPCallerIdentity(path: "/opt/homebrew/bin/node", identifier: "node", team: nil)
    try await runtime.store.put([
        // Last used by the genuine Claude Code, limited to notes.
        MCPAppConnection(id: "claude-code", name: "Claude Code", enabled: true, firstSeen: 1, lastSeen: 2, signer: anthropic, limits: [.notesRead]),
        // A blocked app that only ever connected through node.
        MCPAppConnection(id: "zed", name: "Zed", enabled: false, firstSeen: 1, lastSeen: 2, signer: node),
        // An app Lima never saw a program for.
        MCPAppConnection(id: "helper", name: "Helper", enabled: true, firstSeen: 1, lastSeen: 2, limits: [.tabsRead]),
    ], collection: MCPAccess.collection, id: "connections")
    let access = MCPAccess(store: runtime.store)
    // Claude Code's record is tied to Anthropic's signature now: a raw
    // socket with its name is listed apart, and the genuine app keeps its limits.
    let impostor = try await access.attach(nil, session: UUID().uuidString, name: "Claude Code")
    #expect(impostor.id == "unverified-claude-code" && impostor.limits == nil && impostor.signer == nil)
    let real = try await access.attach(nil, session: UUID().uuidString, name: "Claude Code", caller: { anthropic })
    #expect(real.id == "claude-code" && real.pin == "Q6L2SF6YDW/com.anthropic.claude-code" && real.limits == [.notesRead])
    // The blocked app stays blocked, whoever connects with its name.
    await #expect(throws: BridgeError.self) { try await access.attach(nil, session: UUID().uuidString, name: "Zed") }
    await #expect(throws: BridgeError.self) { try await access.attach(nil, session: UUID().uuidString, name: "Zed", caller: { TestApp.signed() }) }
    // An unverified session keeps landing on an older unpinned record (so
    // its limit holds), never inheriting a signer; the first verified
    // program to connect ties it to its signature.
    let unpinned = try await access.attach(nil, session: UUID().uuidString, name: "Helper", caller: { node })
    #expect(unpinned.id == "helper" && unpinned.pin == nil && unpinned.limits == [.tabsRead] && unpinned.signer == node)
    let adopted = try await access.attach(nil, session: UUID().uuidString, name: "Helper", caller: { TestApp.signed() })
    #expect(adopted.id == "helper" && adopted.pin == "TESTTEAM01/com.example.test" && adopted.limits == [.tabsRead])
    let later = try await access.attach(nil, session: UUID().uuidString, name: "Helper")
    #expect(later.id == "unverified-helper" && later.limits == nil)
}

@Test(.timeLimit(.minutes(1))) func anotherProcessCantJoinASession() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let session = UUID().uuidString
    try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 4242, caller: { TestApp.signed() })
    try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 4242)
    await #expect(throws: BridgeError.self) { try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 777) }
}
