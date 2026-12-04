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

    // Even an app with everything the switch allows…
    let app = try await TestApp.connect(runtime)
    #expect(await runtime.mcpAccess.allows("test-client", .pageRead))
    #expect(try await runtime.store.get([JSONValue].self, collection: MCPAccess.collection, id: "grants") == nil, "the planted grant is gone")
    // …can't read the password manager or Lima's settings, or open browser
    // internals or scripts, and is never asked about it.
    let attempts: [(String, [String: JSONValue], MCPHardDenial)] = [
        ("page_read", ["tab": .string("t4")], .passwords),
        ("page_read", ["tab": .string("t3")], .settings),
        ("page_screenshot", ["tab": .string("t3")], .settings),
    ]
    for (tool, arguments, denial) in attempts {
        let (refused, sheet) = try await app.quiet(tool, arguments)
        #expect(sheet == nil, "\(tool) asked")
        #expect(refused.error?.code == .notAuthorized && message(refused) == denial.message, "\(tool) \(arguments)")
    }
    #expect(!browser.requests.contains("mcp.page.read"))
    // Lima's settings, updates, the recovery key and shell-like system
    // methods are out of reach, from an app or an automation.
    let methods: [(String, MCPHardDenial)] = [("update.check", .updates), ("update.install", .updates), ("storage.exportRecoveryKey", .passwords),
                                              ("mcp.external", .settings), ("mcp.access.disconnect", .settings), ("pages.setPref", .settings),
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

@Test(.timeLimit(.minutes(1))) func oneSwitchLetsEveryAppInWithoutAsking() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    // The switch is off until you turn it on, and the disclaimer says what
    // any app can and can never do.
    #expect(await call(runtime, "mcp.external").result?.boolValue == false)
    let disclaimer = try #require(await call(runtime, "mcp.access.disclaimer").result)
    let can = disclaimer["can"]?.arrayValue?.compactMap(\.stringValue) ?? []
    let never = (disclaimer["never"]?.arrayValue?.compactMap(\.stringValue) ?? []).joined(separator: " ")
    #expect(can.contains("Read the pages in your tabs") && can.contains("Create and edit notes, canvases and research boards"))
    #expect(never.contains("Control your browser") && never.contains("files") && never.contains("passwords") && never.contains("cookies")
            && never.contains("private windows"))
    #expect(await call(runtime, "mcp.access.disclaimer", origin: .mcp).error?.code == .notAuthorized)
    // Turn On records when you accepted it.
    #expect(await call(runtime, "mcp.external", ["enabled": .bool(true)]).result?.boolValue == true)
    #expect(try await runtime.store.get(Double.self, collection: "settings", id: MCPAccess.acceptedKey) != nil)
    // Then any app, signed or not, uses every tool without a sheet.
    let note = try await runtime.notes.create(title: "Plan", kind: .classic)
    browser.noteFolders = [note.id: "Notes/Work"]
    let node = MCPCallerIdentity(path: "/opt/homebrew/bin/node", identifier: "node", team: nil)
    for app in [try await TestApp.connect(runtime, name: "Claude"), try await TestApp.connect(runtime, name: "Zed", caller: node),
                try await TestApp.connect(runtime, name: "Raw Socket", caller: nil)] {
        for (tool, arguments) in [("page_read", ["tab": JSONValue.string("t2")]), ("tabs_list", [:]), ("notes_get", ["id": .string(note.id)]),
                                  ("notes_append", ["id": .string(note.id), "markdown": .string("More")])] {
            let (result, asked) = try await app.quiet(tool, arguments)
            #expect(result.ok && asked == nil, "\(tool)")
        }
    }
    // Every app shows in Settings, newest first, with nothing limited.
    let connections = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue)
    #expect(Set(connections.compactMap { $0["id"]?.stringValue }) == ["claude", "zed", "raw-socket"])
    #expect(connections.allSatisfy { $0["limited"]?.boolValue == false && $0["preset"]?.stringValue == "everything" })
    // Lima's one-click setup names the app on the command line.
    #expect(MCPServer.appArgument(["lima-host", "mcp", "--app", "claude-desktop"]) == "Claude Desktop")
    #expect(MCPServer.appArgument(["lima-host", "mcp"]) == nil)
    #expect(MCPAccess.connectionID("Claude Desktop") == "claude-desktop" && MCPAccess.connectionID("OpenCode") == "opencode")
}

@Test(.timeLimit(.minutes(1))) func blockingEndsAnAppsSessionsAndDisconnectForgetsIt() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    var pair = [Int32](repeating: -1, count: 2)
    #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0)
    let live = ClientConnection(fd: pair[0])
    defer { live.close(); Darwin.close(pair[1]) }
    let session = UUID().uuidString
    try await runtime.mcpAccess.attach(live, session: session, name: "Claude", caller: { TestApp.signed() })
    let app = TestApp(runtime: runtime, session: session)
    let bystander = try await TestApp.connect(runtime, name: "Cursor", caller: TestApp.signed(team: "VDXQ22DGB9"))
    #expect(try await app.quiet("tabs_list").0.ok)

    // Block: its live socket ends now (the other side reads end-of-file)
    // and it can't connect again.
    #expect(await call(runtime, "mcp.access.setEnabled", ["id": .string("claude"), "enabled": .bool(false)]).ok)
    var byte: UInt8 = 0
    #expect(read(pair[1], &byte, 1) == 0)
    #expect(await app.tool("tabs_list").error?.code == .notAuthorized)
    await #expect(throws: BridgeError.self) { try await runtime.mcpAccess.attach(nil, session: UUID().uuidString, name: "Claude") }
    // A blocked app stays listed (and blocked) even after Disconnect.
    #expect(await call(runtime, "mcp.access.disconnect", ["id": .string("claude")]).ok)
    var listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue)
    #expect(listed.contains { $0["id"]?.stringValue == "claude" && $0["enabled"]?.boolValue == false })
    // Other apps keep going.
    #expect(try await bystander.quiet("tabs_list").0.ok)
    // Unblocked, it connects again and works without asking.
    _ = await call(runtime, "mcp.access.setEnabled", ["id": .string("claude"), "enabled": .bool(true)])
    let fresh = try await TestApp.connect(runtime, name: "Claude")
    #expect(try await fresh.quiet("tabs_list").0.ok)
    // Disconnect ends Cursor's session and takes it off the list; it may connect again.
    #expect(await call(runtime, "mcp.access.disconnect", ["id": .string("cursor")]).ok)
    #expect(await bystander.tool("tabs_list").error?.code == .notAuthorized)
    listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue)
    #expect(!listed.contains { $0["id"]?.stringValue == "cursor" })
    #expect(try await TestApp.connect(runtime, name: "Cursor").quiet("tabs_list").0.ok)
    // Only Lima's own windows manage connections.
    #expect(await call(runtime, "mcp.access.setEnabled", ["id": .string("cursor"), "enabled": .bool(false)], origin: .mcp, session: bystander.session).error?.code == .notAuthorized)
    #expect(await call(runtime, "mcp.access.disconnect", ["id": .string("cursor")], origin: .mcp, session: bystander.session).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func turningTheSwitchOffEndsEverySessionAtOnce() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "mcp.external", ["enabled": .bool(true)])
    var sockets: [(ClientConnection, Int32)] = []
    for name in ["Claude", "Cursor"] {
        var pair = [Int32](repeating: -1, count: 2)
        #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0)
        let live = ClientConnection(fd: pair[0])
        try await runtime.mcpAccess.attach(live, session: UUID().uuidString, name: name)
        sockets.append((live, pair[1]))
    }
    defer { for (live, other) in sockets { live.close(); Darwin.close(other) } }
    #expect(await call(runtime, "mcp.external", ["enabled": .bool(false)]).result?.boolValue == false)
    for (_, other) in sockets {
        var byte: UInt8 = 0
        #expect(read(other, &byte, 1) == 0, "every session ends")
    }
    await #expect(throws: BridgeError.self) { try await runtime.requireExternalMCP() }
}

@Test(.timeLimit(.minutes(1))) func privateWindowsAreInvisibleToApps() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    let tabs = TestApp.text(try await app.quiet("tabs_list").0)
    #expect(tabs.contains("t1") && !tabs.contains("p1") && !tabs.contains("bank.example") && !tabs.contains("private"))
    for (tool, arguments) in [("page_read", ["tab": JSONValue.string("p1")]), ("page_screenshot", ["tab": .string("p1")]),
                              ("page_find", ["tab": .string("p1"), "query": .string("bank")])] {
        let refused = await app.tool(tool, arguments)
        #expect(refused.error?.code == .badRequest, "\(tool)")
    }
    #expect(!browser.requests.contains("mcp.page.read") && !browser.requests.contains("mcp.page.screenshot"))
}

/// Kinds a browser request may have when a tool changes nothing in the
/// browser: anything else would open, close, move or reload something.
private let browserReadKinds: Set<String> = MCPTools.browserReads

@Test(.timeLimit(.minutes(1))) func noToolCanChangeTheBrowser() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    // Every kind is read or create, and only create kinds change anything.
    #expect(Set(MCPCapability.allCases.map(\.rawValue)) == ["tabs.read", "page.read", "notes.read", "notes.write", "bookmarks", "history", "clipboard.read", "utilities"])
    #expect(MCPCapability.allCases.filter { $0.kind == .create } == [.notesWrite])
    for tool in MCPTools.catalog {
        // What a tool says about itself matches its kind.
        if tool.kind == .read { #expect(tool.hints.readOnly, "\(tool.name) reads, so it says it's read-only") }
        else { #expect(!tool.hints.readOnly && tool.grant == .notesWrite, "\(tool.name)") }
        #expect(!tool.name.hasPrefix("tabs_") || tool.kind == .read, "\(tool.name)")
    }
    // Run every tool with plausible arguments: the browser only ever hears
    // read requests, and the Notebook's own note moves from create tools.
    let note = try await runtime.notes.create(title: "Plan", kind: .classic, markdown: "x")
    let canvas = try await runtime.notes.create(title: "Board", kind: .canvas)
    browser.noteFolders = [note.id: "Notes", canvas.id: "Notes"]
    let samples: [String: JSONValue] = ["tab": .string("t1"), "query": .string("lima"), "id": .string(note.id), "markdown": .string("y"),
                                        "title": .string("New"), "input": .string("1+1"), "folder": .string("Work"), "transform": .string("json-format")]
    for tool in MCPTools.catalog {
        var arguments: [String: JSONValue] = [:]
        for name in tool.required { arguments[name] = samples[name] ?? .string("x") }
        if tool.name.hasPrefix("canvas_") { arguments["id"] = .string(canvas.id) }
        _ = await app.tool(tool.name, arguments)
    }
    // The tools really ran: pages were read and a note was moved.
    #expect(browser.requests.contains("mcp.page.read") && browser.requests.contains("notesOrganize") && browser.requests.contains("mcp.history.search"))
    let notReads = Set(browser.requests).subtracting(browserReadKinds).subtracting(MCPTools.browserNoteEdits)
    #expect(notReads.isEmpty, "browser requests that change it: \(notReads)")
    // A read tool can't reach note moves or note writes, whatever it tries.
    let lima = MCPAppConnection(id: "claude", name: "Claude", enabled: true, firstSeen: 0, lastSeen: 0)
    let reader = MCPCall(runtime: runtime, connection: lima, context: CallContext(client: nil, origin: .mcp), tool: "tabs_list", arguments: [:], kind: .read)
    await #expect(throws: BridgeError.self) { try await reader.browser("notesArchive", ["noteId": .string(note.id)]) }
    await #expect(throws: BridgeError.self) { try await reader.require(.notesWrite, "change a note") }
    await #expect(throws: BridgeError.self) { try await reader.method("notes.link", [:]) }
    // Neither a read nor a create tool can ask the browser to open, close or move anything.
    let writer = MCPCall(runtime: runtime, connection: lima, context: CallContext(client: nil, origin: .mcp), tool: "notes_create", arguments: [:], kind: .create)
    for kind in ["mcp.tabs.open", "mcp.tabs.close", "mcp.tabs.switch", "mcp.tabs.move", "mcp.tabs.navigate", "mcp.folders.create",
                 "mcp.cleanup.apply", "mcp.bookmarks.add", "mcp.history.reopen", "automation.run", "shortcut"] {
        await #expect(throws: BridgeError.self) { try await writer.browser(kind) }
        await #expect(throws: BridgeError.self) { try await reader.browser(kind) }
    }
    #expect(!browser.requests.contains { $0.hasPrefix("mcp.tabs.") && !["mcp.tabs.list", "mcp.tabs.describe"].contains($0) })
}

@Test(.timeLimit(.minutes(1))) func removedToolsAreRefusedCleanly() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    let attempts: [(String, [String: JSONValue])] = [
        ("tabs_open", ["url": .string("https://example.com")]), ("tabs_close", ["ids": .array([.string("t2")])]),
        ("tabs_switch", ["tab": .string("t2")]), ("tabs_move", ["tab": .string("t2"), "folder": .string("f1")]),
        ("tabs_navigate", ["tab": .string("t2"), "action": .string("reload")]), ("folders_create", ["name": .string("X")]),
        ("folders_rename", ["folder": .string("f1"), "name": .string("Y")]), ("cleanup_apply", ["keys": .array([.string("k")])]),
        ("bookmarks_add", ["url": .string("https://example.com")]), ("timeline_reopen", ["ids": .array([.string("b1")])]),
        ("automation_run", ["id": .string("a")]),
    ]
    for (tool, arguments) in attempts {
        let (refused, sheet) = try await app.quiet(tool, arguments)
        #expect(sheet == nil, "\(tool) asked")
        #expect(refused.error?.code == .badRequest && message(refused).hasPrefix("removed tool \(tool):"), "\(tool)")
        #expect(message(refused).contains("can't control the browser"))
    }
    #expect(browser.requests.isEmpty, "nothing reached the browser")
    // Each one is in the activity log as refused.
    let log = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude")]).result?.arrayValue)
    #expect(log.count == attempts.count && log.allSatisfy { $0["result"]?.stringValue == "denied" && $0["kind"]?.stringValue == "removed" })
    // tools/list never offers them.
    let listed = try #require(await call(runtime, "mcp.tools", origin: .mcp, session: app.session).result?.arrayValue)
    let listedNames: Set<String> = Set(listed.compactMap { $0["name"]?.stringValue })
    #expect(listedNames.isDisjoint(with: MCPTools.removed))
}

@Test(.timeLimit(.minutes(1))) func earlierSignOffsTurnTheSwitchOnAndKeepPresetsAsLimits() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    // Lima 6.1.0: Claude signed off with everything, Cursor with "Read only"
    // (and a retired 6.0 kind), Zed never signed off, the switch never set.
    let connections: JSONValue = .array(["claude", "cursor", "zed"].map { id in
        .object(["id": .string(id), "name": .string(id.capitalized), "enabled": .bool(true), "firstSeen": .number(0), "lastSeen": .number(0),
                 "signedOffAt": id == "zed" ? .null : .number(1)])
    })
    try await runtime.store.put(connections, collection: MCPAccess.collection, id: "connections")
    var saved: [JSONValue] = []
    for (app, kinds) in [("claude", MCPCapability.signOffOrder.map(\.rawValue)), ("cursor", ["tabs.read", "page.read", "notes.read", "bookmarks", "history", "clipboard.read", "tabs.manage"])] {
        for kind in kinds {
            saved.append(.object(["id": .string(app + kind), "connection": .string(app), "capability": .string(kind), "scope": .string("*"),
                                  "duration": .string("always"), "at": .number(0)]))
        }
    }
    try await runtime.store.put(JSONValue.array(saved), collection: MCPAccess.collection, id: "grants")
    #expect(MCPAccess.migrate(saved).contains { $0.capability.rawValue == "tabs.manage" } == false, "retired kinds are dropped")
    // Something was allowed, so the switch starts on with its disclaimer accepted.
    #expect(try await runtime.externalMCPEnabled())
    #expect(try await runtime.store.get(Double.self, collection: "settings", id: MCPAccess.acceptedKey) != nil)
    let listed = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue)
    let byID = Dictionary(uniqueKeysWithValues: listed.compactMap { item in item["id"]?.stringValue.map { ($0, item) } })
    #expect(byID["claude"]?["limited"]?.boolValue == false)
    #expect(byID["cursor"]?["limited"]?.boolValue == true && byID["cursor"]?["preset"]?.stringValue == "read-only")
    #expect(byID["zed"]?["limited"]?.boolValue == false, "an app you never signed off on now works like any other")
    #expect(await runtime.mcpAccess.allows("cursor", .notesWrite) == false)
    #expect(await runtime.mcpAccess.allows("cursor", .tabsRead))
    // Grants are gone from the store.
    #expect(try await runtime.store.get([JSONValue].self, collection: MCPAccess.collection, id: "grants") == nil)
}

@Test(.timeLimit(.minutes(1))) func aSwitchYouTurnedOffStaysOffAfterTheMove() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    try await runtime.store.put(false, collection: "settings", id: MCPAccess.switchKey)
    let connections: JSONValue = .array([.object(["id": .string("claude"), "name": .string("Claude"), "enabled": .bool(true),
                                                  "firstSeen": .number(0), "lastSeen": .number(0), "signedOffAt": .number(1)])])
    try await runtime.store.put(connections, collection: MCPAccess.collection, id: "connections")
    #expect(try await runtime.externalMCPEnabled() == false)
    // And nothing allowed before: off.
    let (empty, emptyDir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: emptyDir) }
    #expect(try await empty.externalMCPEnabled() == false)
}

@Test(.timeLimit(.minutes(1))) func presetsSetWhatAnAppMayReadAndCreate() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    let listed = try #require(await call(runtime, "mcp.access.presets").result)
    #expect(listed["presets"]?.arrayValue?.compactMap { $0["id"]?.stringValue } == ["everything", "read-only", "notes", "research"])
    #expect(listed["kinds"]?.arrayValue?.first { $0["id"]?.stringValue == "notes.write" }?["kind"]?.stringValue == "create")
    // Read only (Advanced): reads keep working without asking; creating a note is refused quietly.
    #expect(await call(runtime, "mcp.access.applyKinds", ["id": .string("claude"), "preset": .string("read-only")]).ok)
    let connection = try #require(await call(runtime, "mcp.access.connections").result?.arrayValue?.first { $0["id"]?.stringValue == "claude" })
    #expect(connection["preset"]?.stringValue == "read-only" && connection["kinds"]?.arrayValue?.contains(.string("notes.write")) == false)
    let (read, readSheet) = try await app.quiet("tabs_list")
    #expect(read.ok && readSheet == nil)
    let (created, createSheet) = try await app.quiet("notes_create", ["title": .string("Nope"), "markdown": .string("x")])
    #expect(createSheet == nil && created.error?.code == .notAuthorized && message(created).contains("limited what Claude may do"))
    // A preset you save is listed and can be applied; Lima's own can't be deleted.
    let saved = try #require(await call(runtime, "mcp.access.savePreset", ["name": .string("Tabs and notes"),
                                                                           "kinds": .array([.string("tabs.read"), .string("notes.read"), .string("tabs.manage")])]).result)
    #expect(saved["kinds"]?.arrayValue == [.string("tabs.read"), .string("notes.read")], "kinds Lima doesn't offer are left out")
    #expect(await call(runtime, "mcp.access.applyKinds", ["id": .string("claude"), "preset": saved["id"] ?? .null]).ok)
    #expect(try await app.quiet("page_read", ["tab": .string("t1")]).0.error?.code == .notAuthorized)
    #expect(await call(runtime, "mcp.access.deletePreset", ["id": .string("read-only")]).error?.code == .badRequest)
    #expect(await call(runtime, "mcp.access.deletePreset", ["id": saved["id"] ?? .null]).ok)
    // Everything again is the same as no limit.
    #expect(await call(runtime, "mcp.access.applyKinds", ["id": .string("claude"), "preset": .string("everything")]).ok)
    #expect(try await app.quiet("page_read", ["tab": .string("t1")]).0.ok)
    #expect(await call(runtime, "mcp.access.applyKinds", ["id": .string("claude"), "kinds": .array([])]).error?.code == .badRequest)
    // Only Lima's own windows change presets.
    #expect(await call(runtime, "mcp.access.applyKinds", ["id": .string("claude"), "preset": .string("everything")], origin: .mcp, session: app.session).error?.code == .notAuthorized)
    _ = browser
}

@Test(.timeLimit(.minutes(1))) func activityFiltersByAppToolKindAndDate() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let now = MCPAccess.now()
    let entries = [
        MCPActivityEntry(id: "a", connection: "claude", at: now - 1000, tool: "tabs_list", target: "", result: "done"),
        MCPActivityEntry(id: "b", connection: "claude", at: now - 2000, tool: "notes_create", target: "", result: "done"),
        MCPActivityEntry(id: "c", connection: "cursor", at: now - 3000, tool: "notes_create", target: "", result: "denied"),
        MCPActivityEntry(id: "d", connection: "cursor", at: now - 3 * 86_400_000, tool: "history_search", target: "", result: "done"),
        MCPActivityEntry(id: "e", connection: "claude", at: now - 4000, tool: "tabs_close", target: "", result: "denied"),
        MCPActivityEntry(id: "f", connection: "claude", at: now - 5000, tool: "notes_append", target: "", result: "done"),
    ]
    for entry in entries { await runtime.mcpAccess.log(entry) }
    func ids(_ params: [String: JSONValue]) async -> [String] {
        (await call(runtime, "mcp.access.activity", params).result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
    }
    #expect(await ids([:]) == ["a", "b", "c", "e", "f", "d"])
    #expect(await ids(["limit": .number(2)]) == ["a", "b"])
    #expect(await ids(["kind": .string("created")]) == ["b"])
    #expect(await ids(["kind": .string("edited")]) == ["f"])
    #expect(await ids(["connection": .string("cursor")]) == ["c", "d"])
    #expect(await ids(["tool": .string("notes_create")]) == ["b", "c"])
    #expect(await ids(["kind": .string("create")]) == ["b", "c", "f"])
    #expect(await ids(["kind": .string("read")]) == ["a", "d"])
    #expect(await ids(["kind": .string("denied")]) == ["c", "e"])
    #expect(await ids(["since": .number(now - 86_400_000)]) == ["a", "b", "c", "e", "f"])
    #expect(await ids(["until": .number(now - 86_400_000)]) == ["d"])
}

@Test(.timeLimit(.minutes(1))) func noteEditsNeverPreview() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    // Note edits never preview: each is undoable in the activity log.
    var created: [String] = []
    for index in 1...6 { created.append(try await runtime.notes.create(title: "Note \(index)", kind: .classic).id) }
    for id in created { #expect(try await app.quiet("notes_append", ["id": .string(id), "markdown": .string("x")]).1 == nil) }
    #expect(try await runtime.notes.get(created[5]).markdown == "x")
}

@Test(.timeLimit(.minutes(1))) func appCallsAreLoggedForThirtyDaysWithUndo() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    // Limited to notes under Advanced, so reading tabs is refused (and logged).
    try await runtime.mcpAccess.setKinds("claude", [.notesRead, .notesWrite])
    // Two entries from Lima 6.0, when apps could still close tabs and bookmark.
    await runtime.mcpAccess.log(MCPActivityEntry(id: "bookmark", connection: "claude", at: MCPAccess.now() - 5000, tool: "bookmarks_add", target: "",
                                                 result: "done", undo: .object(["kind": .string("bookmark"), "guid": .string("g")])))
    await runtime.mcpAccess.log(MCPActivityEntry(id: "closed", connection: "claude", at: MCPAccess.now() - 4000, tool: "tabs_close", target: "tab “Example”",
                                                 result: "done", undo: .object(["kind": .string("cleanup"), "run": .string("run-1")])))
    let note = try await runtime.notes.create(title: "Groceries", kind: .classic, markdown: "Milk")
    #expect(try await app.quiet("notes_update", ["id": .string(note.id), "markdown": .string("Milk, eggs")]).0.ok)
    _ = try await answering(runtime, "deny") { await app.tool("tabs_list") }
    let log = await call(runtime, "mcp.access.activity", ["connection": .string("claude")])
    let entries = try #require(log.result?.arrayValue)
    #expect(entries.map { $0["tool"]?.stringValue } == ["tabs_list", "notes_update", "tabs_close", "bookmarks_add"])
    #expect(entries.map { $0["result"]?.stringValue } == ["denied", "done", "done", "done"])
    #expect(entries.map { $0["kind"]?.stringValue } == ["read", "create", "removed", "removed"])
    #expect(entries[1]["target"]?.stringValue == "note “Groceries”")
    // An old Cleanup run can still be undone (your click); an old bookmark can't.
    #expect(entries.map { $0["canUndo"]?.boolValue } == [false, true, true, false])
    // Undo puts the note back, once.
    let undone = await call(runtime, "mcp.access.undo", ["id": entries[1]["id"] ?? .null])
    #expect(undone.ok)
    #expect(try await runtime.notes.get(note.id).markdown == "Milk")
    #expect(await call(runtime, "mcp.access.undo", ["id": entries[1]["id"] ?? .null]).error?.code == .badRequest)
    #expect(await call(runtime, "mcp.access.undo", ["id": .string("closed")]).ok)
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
    let delete = try #require(MCPTools.catalog.first { $0.name == "canvas_delete" })
    #expect(MCPTools.validate(.object(["id": .string("n"), "ids": .array([])]), properties: delete.properties, required: delete.required) != nil)
    #expect(MCPTools.validate(.object(["id": .string("n"), "ids": .array([.number(1)])]), properties: delete.properties, required: delete.required) != nil)
    let link = try #require(MCPTools.catalog.first { $0.name == "notes_link" })
    #expect(MCPTools.validate(.object(["from": .string("a"), "to": .string("b"), "kind": .string("delete")]), properties: link.properties, required: link.required) != nil)
    let limit: [String: JSONValue] = ["limit": .object(["type": .string("integer"), "minimum": .number(1), "maximum": .number(1000)])]
    for bad in [JSONValue.number(-1), .number(1e300), .number(2.5)] {
        #expect(MCPTools.validate(.object(["limit": bad]), properties: limit, required: []) != nil)
    }
    #expect(MCPTools.validate(.object(["limit": .number(20)]), properties: limit, required: []) == nil)
    #expect(MCPServer.negotiate("2025-06-18") == "2025-06-18")
    #expect(MCPServer.negotiate("2024-11-05") == "2024-11-05")
    #expect(MCPServer.negotiate("1999-01-01") == "2025-11-25", "an unsupported version isn't echoed back")
    #expect(MCPServer.clientName(.object(["clientInfo": .object(["name": .string("claude-ai"), "title": .string("Claude")])])) == "Claude")
    // The catalog stays on browsing: no screenshots of the Mac, files,
    // shell, settings or image tools.
    let names = Set(MCPTools.catalog.map(\.name))
    #expect(names.isDisjoint(with: ["lima_screenshot_region", "lima_canvas_new", "automation_run", "image_convert", "files_read", "lima_github_inbox"]))
    #expect(names.isSuperset(of: ["tabs_list", "page_read", "cleanup_preview", "notes_get", "bookmarks_search", "history_search"]))
    #expect(names.isDisjoint(with: MCPTools.removed))
}
