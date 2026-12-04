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

@Test(.timeLimit(.minutes(1))) func anUnverifiedCallerIsAllowedForItsSessionOnly() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let node = MCPCallerIdentity(path: "/opt/homebrew/bin/node", identifier: "node", team: nil)
    let first = try await TestApp.connect(runtime, name: "Claude Code", caller: node)
    let (allowed, sheet) = try await answering(runtime, "once") { await first.tool("tabs_list") }
    #expect(allowed.ok && sheet?["kind"]?.stringValue == "signoff")
    #expect(sheet?["confirmButton"]?.stringValue == "Allow This Session")
    #expect(sheet?["detail"]?.stringValue?.hasPrefix(
        "Claude Code is connecting through node, which isn't signed by its developer, so this lasts until it disconnects") == true)
    // Asked once: the rest of the session doesn't ask.
    #expect(try await first.quiet("page_read", ["tab": .string("t2")]).1 == nil)
    let grants = await runtime.mcpAccess.grants().filter { $0.grant.connection == "claude-code" }
    #expect(grants.count == MCPCapability.signOffOrder.count && grants.allSatisfy { $0.grant.duration == .session })
    let listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "claude-code" })
    #expect(listed["sessionOnly"]?.boolValue == true && listed["signedOff"] == .null, "Settings says it's allowed for this session")
    // The next session asks again, and nothing lasting was recorded.
    let second = try await TestApp.connect(runtime, name: "Claude Code", caller: node)
    #expect(try await second.quiet("tabs_list").1 != nil)
    #expect(await runtime.mcpAccess.signedOff("claude-code") == false)
    // The genuine, signed Claude Code signs off for good, and is remembered.
    let genuine = try await TestApp.connect(runtime, name: "Claude Code", caller: TestApp.signed(team: "Q6L2SF6YDW"))
    let (_, lasting) = try await answering(runtime, "once") { await genuine.tool("tabs_list") }
    #expect(lasting?["confirmButton"]?.stringValue == "Allow")
    let connection = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "claude-code" })
    #expect(connection["signer"]?.stringValue == "Anthropic")
    let again = try await TestApp.connect(runtime, name: "Claude Code", caller: TestApp.signed(team: "Q6L2SF6YDW"))
    #expect(try await again.quiet("tabs_list").1 == nil)
    // node still asks, once per session, even after that.
    let third = try await TestApp.connect(runtime, name: "Claude Code", caller: node)
    #expect(try await third.quiet("tabs_list").1 != nil)
}

@Test(.timeLimit(.minutes(1))) func connectInSettingsRemembersTheFirstVerifiedProgram() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    #expect(await call(runtime, "mcp.access.signOff", ["id": .string("zed"), "name": .string("Zed")]).ok)
    let mine = try await TestApp.connect(runtime, name: "Zed", caller: TestApp.signed(team: "ABCDE12345"))
    #expect(try await mine.quiet("tabs_list").1 == nil)
    // Another developer's program calling itself Zed doesn't get the sign-off.
    let impostor = try await TestApp.connect(runtime, name: "Zed", caller: TestApp.signed(team: "ZZZZZ99999"))
    let (_, asked) = try await answering(runtime, "deny") { await impostor.tool("tabs_list") }
    #expect(asked?["confirmButton"]?.stringValue == "Allow This Session")
    #expect(asked?["detail"]?.stringValue?.contains("not team ABCDE12345 like the one you allowed") == true)
    // Turning the app off forgets who it was.
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("zed"), "enabled": .bool(false)])
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("zed"), "enabled": .bool(true)])
    let connection = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "zed" })
    #expect(connection["signer"] == .null)
}

@Test(.timeLimit(.minutes(1))) func anotherProcessCantJoinASession() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let session = UUID().uuidString
    try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 4242, caller: { TestApp.signed() })
    try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 4242)
    await #expect(throws: BridgeError.self) { try await runtime.mcpAccess.attach(nil, session: session, name: "Claude", peer: 777) }
}
