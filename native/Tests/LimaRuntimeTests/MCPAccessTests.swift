import Darwin
import Foundation
import Testing
import LimaAuthorization
@testable import LimaProtocol
@testable import LimaRuntime

/// Stands in for Lima's browser window: answers the gate's browser requests.
final class FakeBrowser: @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [String] = []
    /// One regular-window tab per site, and one tab the browser marks private
    /// (the real browser never sends those; the runtime must drop them).
    let tabs: [JSONValue] = [
        .object(["id": .string("t1"), "title": .string("Lima on GitHub"), "url": .string("https://github.com/lima/lima"), "selected": .bool(true)]),
        .object(["id": .string("t2"), "title": .string("Example"), "url": .string("https://example.com/")]),
        .object(["id": .string("t3"), "title": .string("Settings"), "url": .string("about:preferences")]),
        .object(["id": .string("t4"), "title": .string("Saved passwords"), "url": .string("about:logins")]),
        .object(["id": .string("p1"), "title": .string("Private page"), "url": .string("https://bank.example/"), "private": .bool(true)]),
    ]
    var noteFolders: [String: String] = [:]
    /// What `mcp.page.read` returns as the page's text.
    var pageText = "Page text"

    var requests: [String] { lock.withLock { _requests } }

    func install(on runtime: Runtime) {
        runtime.browserCalls.responder = { [self] kind, payload in try respond(kind, payload) }
    }

    func respond(_ kind: String, _ payload: [String: JSONValue]) throws -> JSONValue {
        lock.withLock { _requests.append(kind) }
        switch kind {
        case "mcp.tabs.list":
            return .object(["tabs": .array(tabs)])
        case "mcp.tabs.describe":
            let ids = (payload["ids"]?.arrayValue ?? []).compactMap(\.stringValue)
            // Any other tN is an ordinary page on its own site.
            let found = ids.map { id in tabs.first { $0["id"]?.stringValue == id }
                ?? (id.hasPrefix("t") ? .object(["id": .string(id), "title": .string("Page \(id)"), "url": .string("https://\(id).example/")]) : nil) }
            return .object(["tabs": .array(ids.isEmpty ? [tabs[0]] : found.compactMap { $0 })])
        case "mcp.tabs.close":
            return .object(["closed": .number(Double(payload["ids"]?.arrayValue?.count ?? 0)), "run": .string("run-1")])
        case "mcp.page.read":
            return .object(["url": payload["url"] ?? .null, "title": .string("A page"), "part": payload["part"] ?? .string("text"),
                            "headings": .array([.object(["level": .number(1), "text": .string("A page")])]), "text": .string(pageText)])
        case "mcp.context":
            return .object(["tab": tabs[0], "tabCount": .number(Double(tabs.count - 1)),
                            "folders": .array([.object(["id": .string("f1"), "name": .string("Work"), "parent": .null, "live": .bool(false), "tabs": .number(2)])])])
        case "notesOutline":
            let grouped = Dictionary(grouping: noteFolders.keys, by: { noteFolders[$0]! })
            return .array(grouped.map { folder, ids in
                .object(["folder": .string(folder), "notes": .array(ids.map { .object(["id": .string($0), "title": .string($0)]) })])
            })
        default:
            return .object(["ok": .bool(true)])
        }
    }
}

private func runtimeWithBrowser() async throws -> (Runtime, FakeBrowser, URL) {
    let (runtime, dir) = try await openRuntime()
    let browser = FakeBrowser()
    browser.install(on: runtime)
    return (runtime, browser, dir)
}

private func message(_ response: BridgeResponse) -> String { response.error?.message ?? "" }

@Test(.timeLimit(.minutes(1))) func hardDenialsCannotBeGrantedBySheetSettingOrAutomation() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    // No capability an app can hold falls under a hard denial, and none of
    // the denied ones exist as a capability to grant.
    for capability in MCPCapability.allCases { #expect(MCPHardDenial.forCapability(capability.rawValue) == nil, "\(capability)") }
    for name in ["passwords", "cookies", "private.windows", "shell", "settings", "updates"] {
        #expect(MCPCapability(rawValue: name) == nil)
        #expect(MCPHardDenial.forCapability(name) != nil, "\(name)")
    }
    // A grant planted in the store for a denied capability never loads.
    let planted: JSONValue = .array([.object(["id": .string("g"), "connection": .string("test-client"), "capability": .string("passwords"),
                                              "scope": .string("*"), "duration": .string("always"), "at": .number(0)])])
    try await runtime.store.put(planted, collection: MCPAccess.collection, id: "grants")

    // Even an app granted everything, everywhere, always…
    let app = try await TestApp.connect(runtime)
    for capability in MCPCapability.allCases {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .always)
    }
    #expect(await runtime.mcpAccess.grants().allSatisfy { $0.grant.capability.rawValue != "passwords" })
    // …can't read the password manager or Lima's settings, or open browser
    // internals or scripts, and is never asked about it.
    let attempts: [(String, [String: JSONValue], MCPHardDenial)] = [
        ("page_read", ["tab": .string("t4")], .passwords),
        ("page_read", ["tab": .string("t3")], .settings),
        ("page_screenshot", ["tab": .string("t3")], .settings),
        ("tabs_open", ["url": .string("about:logins")], .passwords),
        ("tabs_navigate", ["url": .string("about:config")], .settings),
        ("tabs_navigate", ["url": .string("javascript:alert(1)")], .shellCommands),
        ("bookmarks_add", ["url": .string("file:///etc/passwd")], .shellCommands),
    ]
    for (tool, arguments, denial) in attempts {
        let (refused, sheet) = try await app.quiet(tool, arguments)
        #expect(sheet == nil, "\(tool) asked")
        #expect(refused.error?.code == .notAuthorized && message(refused) == denial.message, "\(tool) \(arguments)")
    }
    #expect(!browser.requests.contains("mcp.page.read") && !browser.requests.contains("mcp.tabs.open"))
    // Lima's settings, updates, the recovery key and shell-like system
    // methods are out of reach, from an app or an automation.
    let methods: [(String, MCPHardDenial)] = [("update.check", .updates), ("update.install", .updates), ("storage.exportRecoveryKey", .passwords),
                                              ("mcp.external", .settings), ("mcp.access.grants", .settings), ("pages.setPref", .settings),
                                              ("system.openApp", .shellCommands)]
    for origin in [ActionOrigin.mcp, .automation] {
        for (method, denial) in methods {
            let (refused, sheet) = try await answering(runtime, "once") { await call(runtime, method, [:], origin: origin, session: app.session) }
            #expect(sheet == nil && refused.error?.code == .notAuthorized && message(refused) == denial.message, "\(origin) \(method)")
        }
        let (gate, _) = try await answering(runtime, "once") {
            await call(runtime, "mcp.tool", ["name": .string("tabs_list")], origin: origin == .mcp ? .chat : origin, session: app.session)
        }
        #expect(gate.error?.code == .notAuthorized)
    }
}

@Test(.timeLimit(.minutes(1))) func grantsAreScopedToOneAppCapabilityAndScope() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    // The sheet says exactly what, and offers the site.
    let (read, sheet) = try await answering(runtime, "scope") { await app.tool("page_read", ["tab": .string("t1")]) }
    #expect(read.ok)
    #expect(sheet?["question"]?.stringValue == "Claude wants to read the page github.com/lima/lima")
    #expect(sheet?["scopeButton"]?.stringValue == "Allow for This Site")
    #expect(sheet?["kind"]?.stringValue == "grant")
    // The site is granted for this session; another site asks again.
    let (again, none) = try await app.quiet("page_read", ["tab": .string("t1")])
    #expect(again.ok && none == nil)
    let (other, otherSheet) = try await answering(runtime, "deny") { await app.tool("page_read", ["tab": .string("t2")]) }
    #expect(otherSheet?["question"]?.stringValue == "Claude wants to read the page example.com")
    #expect(other.error?.code == .notAuthorized)
    // Reading pages doesn't let it see the tab list.
    let (list, listSheet) = try await answering(runtime, "deny") { await app.tool("tabs_list") }
    #expect(listSheet != nil && list.error?.code == .notAuthorized)
    // Another app, and a new session of the same app, start with nothing.
    let cursor = try await TestApp.connect(runtime, name: "Cursor")
    let (_, cursorSheet) = try await answering(runtime, "deny") { await cursor.tool("page_read", ["tab": .string("t1")]) }
    #expect(cursorSheet?["question"]?.stringValue == "Cursor wants to read the page github.com/lima/lima")
    let later = try await TestApp.connect(runtime, name: "Claude")
    let (_, laterSheet) = try await answering(runtime, "deny") { await later.tool("page_read", ["tab": .string("t1")]) }
    #expect(laterSheet != nil, "a session grant ends with its session")
    // "Remember" keeps it for later sessions; Settings lists it.
    _ = try await answering(runtime, "scope", remember: true) { await later.tool("page_read", ["tab": .string("t1")]) }
    let third = try await TestApp.connect(runtime, name: "Claude")
    #expect(try await third.quiet("page_read", ["tab": .string("t1")]).1 == nil)
    let listed = await call(runtime, "mcp.access.grants")
    let grant = try #require(listed.result?.arrayValue?.first { $0["duration"]?.stringValue == "always" })
    #expect(grant["app"]?.stringValue == "Claude" && grant["scope"]?.stringValue == "github.com" && grant["label"]?.stringValue == "Read pages")
    // Allow Once grants nothing.
    _ = try await answering(runtime, "once") { await third.tool("tabs_list") }
    #expect(try await answering(runtime, "deny") { await third.tool("tabs_list") }.1 != nil)
    // Note folders: a folder covers the folders inside it, not its neighbours.
    let recipe = try await runtime.notes.create(title: "Pie", kind: .classic)
    let dessert = try await runtime.notes.create(title: "Cake", kind: .classic)
    let work = try await runtime.notes.create(title: "Plan", kind: .classic)
    browser.noteFolders = [recipe.id: "Notes/Recipes", dessert.id: "Notes/Recipes/Desserts", work.id: "Notes/Work"]
    let (_, noteSheet) = try await answering(runtime, "scope") { await third.tool("notes_get", ["id": .string(recipe.id)]) }
    #expect(noteSheet?["question"]?.stringValue == "Claude wants to read the note “Pie”")
    #expect(noteSheet?["scopeButton"]?.stringValue == "Allow for This Folder")
    #expect(try await third.quiet("notes_get", ["id": .string(dessert.id)]).1 == nil)
    #expect(try await third.quiet("notes_get", ["id": .string(work.id)]).1 != nil)
    // Lists show only notes in granted folders; reading isn't writing.
    let notes = TestApp.text(try await third.quiet("notes_list").0)
    #expect(notes.contains("Pie") && notes.contains("Cake") && !notes.contains("Plan"))
    #expect(try await third.quiet("notes_append", ["id": .string(recipe.id), "markdown": .string("More")]).1 != nil)
}

@Test(.timeLimit(.minutes(1))) func turningAnAppOffEndsItsSessionsAndGrants() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    var pair = [Int32](repeating: -1, count: 2)
    #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0)
    let live = ClientConnection(fd: pair[0])
    defer { live.close(); Darwin.close(pair[1]) }
    let session = UUID().uuidString
    try await runtime.mcpAccess.attach(live, session: session, name: "Claude")
    let app = TestApp(runtime: runtime, session: session)
    let bystander = try await TestApp.connect(runtime, name: "Cursor")
    try await runtime.mcpAccess.grant("claude", session: session, .tabsRead, scope: MCPScope.all, duration: .always)
    try await runtime.mcpAccess.grant("cursor", session: bystander.session, .tabsRead, scope: MCPScope.all, duration: .always)
    #expect(try await app.quiet("tabs_list").0.ok)
    // A sheet waiting for Claude closes too.
    let waiting = Task { await app.tool("page_read", ["tab": .string("t2")]) }
    for _ in 0..<50 where await runtime.mcpApprovals.list().isEmpty { try await Task.sleep(for: .milliseconds(20)) }

    let off = await call(runtime, "mcp.access.setEnabled", ["id": .string("claude"), "enabled": .bool(false)])
    #expect(off.ok)
    #expect(await waiting.value.error?.code == .notAuthorized)
    #expect(await runtime.mcpApprovals.list().isEmpty)
    // Its live socket ends now: the other side reads end-of-file.
    var byte: UInt8 = 0
    #expect(read(pair[1], &byte, 1) == 0)
    let after = await app.tool("tabs_list")
    #expect(after.error?.code == .notAuthorized)
    await #expect(throws: BridgeError.self) { try await runtime.mcpAccess.attach(nil, session: UUID().uuidString, name: "Claude") }
    #expect(await runtime.mcpAccess.grants().allSatisfy { $0.grant.connection != "claude" })
    // Other apps keep going.
    #expect(try await bystander.quiet("tabs_list").0.ok)
    // Back on, it connects again with nothing granted.
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("claude"), "enabled": .bool(true)])
    let fresh = try await TestApp.connect(runtime, name: "Claude")
    #expect(try await fresh.quiet("tabs_list").1 != nil)
    let connections = await call(runtime, "mcp.access.connections")
    #expect(connections.result?.arrayValue?.contains { $0["id"]?.stringValue == "claude" && $0["enabled"]?.boolValue == true } == true)
    // Only Lima's own windows manage connections.
    #expect(await call(runtime, "mcp.access.setEnabled", ["id": .string("cursor"), "enabled": .bool(false)], origin: .mcp, session: bystander.session).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func privateWindowsAreInvisibleToApps() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    for capability in [MCPCapability.tabsRead, .tabsManage, .pageRead, .navigation] {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .session)
    }
    let tabs = TestApp.text(try await app.quiet("tabs_list").0)
    #expect(tabs.contains("t1") && !tabs.contains("p1") && !tabs.contains("bank.example") && !tabs.contains("private"))
    for (tool, arguments) in [("page_read", ["tab": JSONValue.string("p1")]), ("page_screenshot", ["tab": .string("p1")]),
                              ("tabs_switch", ["tab": .string("p1")]), ("tabs_close", ["ids": .array([.string("p1")])]),
                              ("tabs_navigate", ["tab": .string("p1"), "action": .string("reload")])] {
        let refused = await app.tool(tool, arguments)
        #expect(refused.error?.code == .badRequest, "\(tool)")
    }
    #expect(!browser.requests.contains("mcp.page.read") && !browser.requests.contains("mcp.page.screenshot") && !browser.requests.contains("mcp.tabs.close"))
}

@Test(.timeLimit(.minutes(1))) func bulkActionsPreviewEvenWhenGranted() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    for capability in [MCPCapability.tabsManage, .notesWrite] {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .always)
    }
    // Five tabs close without a sheet.
    let five = (11...15).map { JSONValue.string("t\($0)") }
    let (closed, none) = try await app.quiet("tabs_close", ["ids": .array(five)])
    #expect(closed.ok && none == nil)
    // The sixth within two minutes is a bulk close: previewed, and refused unless confirmed.
    let (refused, preview) = try await answering(runtime, "deny") { await app.tool("tabs_close", ["ids": .array([.string("t16")])]) }
    #expect(preview?["kind"]?.stringValue == "preview")
    #expect(preview?["question"]?.stringValue == "Test Client wants to close these tabs")
    #expect(preview?["confirmButton"]?.stringValue == "Close Tabs")
    #expect(refused.error?.code == .notAuthorized)
    #expect(browser.requests.filter { $0 == "mcp.tabs.close" }.count == 1)
    #expect(preview?["items"]?.arrayValue?.count == 6)
    let (confirmed, _) = try await answering(runtime, "once") { await app.tool("tabs_close", ["ids": .array([.string("t16")])]) }
    #expect(confirmed.ok)
    #expect(browser.requests.filter { $0 == "mcp.tabs.close" }.count == 2)
    // Editing a fourth note in a short time previews too.
    var created: [String] = []
    for index in 1...4 { created.append(try await runtime.notes.create(title: "Note \(index)", kind: .classic).id) }
    let ids = created
    for id in ids.prefix(3) { #expect(try await app.quiet("notes_append", ["id": .string(id), "markdown": .string("x")]).1 == nil) }
    let (fourth, notesPreview) = try await answering(runtime, "deny") { await app.tool("notes_append", ["id": .string(ids[3]), "markdown": .string("x")]) }
    #expect(notesPreview?["kind"]?.stringValue == "preview" && notesPreview?["items"]?.arrayValue?.count == 4)
    #expect(fourth.error?.code == .notAuthorized)
    #expect(try await runtime.notes.get(ids[3]).markdown.isEmpty)
}

@Test(.timeLimit(.minutes(1))) func appCallsAreLoggedForThirtyDaysWithUndo() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    try await runtime.mcpAccess.grant("claude", session: app.session, .notesWrite, scope: MCPScope.all, duration: .always)
    try await runtime.mcpAccess.grant("claude", session: app.session, .tabsManage, scope: MCPScope.all, duration: .always)
    let note = try await runtime.notes.create(title: "Groceries", kind: .classic, markdown: "Milk")
    #expect(try await app.quiet("notes_update", ["id": .string(note.id), "markdown": .string("Milk, eggs")]).0.ok)
    #expect(try await app.quiet("tabs_close", ["ids": .array([.string("t2")])]).0.ok)
    _ = try await answering(runtime, "deny") { await app.tool("tabs_list") }
    let log = await call(runtime, "mcp.access.activity", ["connection": .string("claude")])
    let entries = try #require(log.result?.arrayValue)
    #expect(entries.map { $0["tool"]?.stringValue } == ["tabs_list", "tabs_close", "notes_update"])
    #expect(entries.map { $0["result"]?.stringValue } == ["denied", "done", "done"])
    #expect(entries[1]["target"]?.stringValue == "tab “Example”" && entries[2]["target"]?.stringValue == "note “Groceries”")
    #expect(entries.map { $0["canUndo"]?.boolValue } == [false, true, true])
    // Undo puts the note back, once.
    let undone = await call(runtime, "mcp.access.undo", ["id": entries[2]["id"] ?? .null])
    #expect(undone.ok)
    #expect(try await runtime.notes.get(note.id).markdown == "Milk")
    #expect(await call(runtime, "mcp.access.undo", ["id": entries[2]["id"] ?? .null]).error?.code == .badRequest)
    // Undo of a tab close asks the browser to undo the run.
    #expect(await call(runtime, "mcp.access.undo", ["id": entries[1]["id"] ?? .null]).ok)
    #expect(browser.requests.contains("mcp.undo.cleanup"))
    // A note changed since isn't overwritten.
    #expect(try await app.quiet("notes_append", ["id": .string(note.id), "markdown": .string("Bread")]).0.ok)
    _ = try await runtime.notes.apply([.setMarkdown("Mine now")], to: note.id, author: .user)
    let latest = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude")]).result?.arrayValue?.first)
    #expect(await call(runtime, "mcp.access.undo", ["id": latest["id"] ?? .null]).error?.code == .badRequest)
    #expect(try await runtime.notes.get(note.id).markdown == "Mine now")
    // Only Lima's own windows read the log, and entries older than 30 days go.
    #expect(await call(runtime, "mcp.access.activity", origin: .mcp, session: app.session).error?.code == .notAuthorized)
    let old = MCPActivityEntry(id: "old", connection: "claude", at: MCPAccess.now() - 31 * 86_400_000, tool: "tabs_list", target: "", result: "done")
    await runtime.mcpAccess.log(old)
    #expect(await runtime.mcpAccess.activity(connection: "claude").contains { $0.id == "old" } == false)
}

@Test func mcpChecksArgumentsAndNegotiatesVersions() throws {
    let search = try #require(MCPTools.catalog.first { $0.name == "notes_search" })
    let validate = { (arguments: JSONValue?) in MCPTools.validate(arguments, properties: search.properties, required: search.required) }
    #expect(validate(nil) != nil, "query is required")
    #expect(validate(.object(["query": .string("  ")])) != nil)
    #expect(validate(.object(["query": .number(3)])) != nil)
    #expect(validate(.object(["query": .string("notes"), "extra": .bool(true)])) != nil)
    #expect(validate(.object(["query": .string("notes")])) == nil)
    let close = try #require(MCPTools.catalog.first { $0.name == "tabs_close" })
    #expect(MCPTools.validate(.object(["ids": .array([])]), properties: close.properties, required: close.required) != nil)
    #expect(MCPTools.validate(.object(["ids": .array([.number(1)])]), properties: close.properties, required: close.required) != nil)
    let navigate = try #require(MCPTools.catalog.first { $0.name == "tabs_navigate" })
    #expect(MCPTools.validate(.object(["action": .string("delete")]), properties: navigate.properties, required: navigate.required) != nil)
    let limit: [String: JSONValue] = ["limit": .object(["type": .string("integer"), "minimum": .number(1), "maximum": .number(1000)])]
    for bad in [JSONValue.number(-1), .number(1e300), .number(2.5)] {
        #expect(MCPTools.validate(.object(["limit": bad]), properties: limit, required: []) != nil)
    }
    #expect(MCPTools.validate(.object(["limit": .number(20)]), properties: limit, required: []) == nil)
    #expect(MCPServer.negotiate("2025-06-18") == "2025-06-18")
    #expect(MCPServer.negotiate("2024-11-05") == "2024-11-05")
    #expect(MCPServer.negotiate("1999-01-01") == "2025-06-18", "an unsupported version isn't echoed back")
    #expect(MCPServer.clientName(.object(["clientInfo": .object(["name": .string("claude-ai"), "title": .string("Claude")])])) == "Claude")
    // The catalog stays on browsing: no screenshots of the Mac, files,
    // shell, settings or image tools.
    let names = Set(MCPTools.catalog.map(\.name))
    #expect(names.isDisjoint(with: ["lima_screenshot_region", "lima_canvas_new", "automation_run", "image_convert", "files_read", "lima_github_inbox"]))
    #expect(names.isSuperset(of: ["tabs_list", "tabs_close", "page_read", "cleanup_preview", "cleanup_apply", "notes_get", "bookmarks_search", "history_search"]))
}
