import Foundation
import Testing
@testable import LimaAgentSupervisor
import LimaAuthorization
@testable import LimaProtocol
@testable import LimaRuntime

func workspaceRuntime() async throws -> (Runtime, URL) {
    let dir = TestEnvironment.freshDirectory()
    let runtime = try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
    return (runtime, dir)
}

/// Runs a call that should stop at an approval card, answers the card, and
/// returns the call's result with the card that was shown.
func answeringApproval(_ runtime: Runtime, approve: Bool, scope: String? = nil,
                       _ body: @escaping @Sendable () async -> BridgeResponse) async throws -> (BridgeResponse, JSONValue?) {
    let task = Task { await body() }
    var card: JSONValue?
    var mcp = false
    for _ in 0..<200 {
        if let first = await runtime.mcpApprovals.list().first { card = first; mcp = true; break }
        if let first = await runtime.workspacePrompts.list().arrayValue?.first { card = first; break }
        try await Task.sleep(for: .milliseconds(20))
    }
    if let id = card?["id"]?.stringValue {
        if mcp { await runtime.mcpApprovals.reply(runtime, id: id, allowed: approve, session: scope == "task") }
        else { try await runtime.workspacePrompts.answer(runtime, id: id, approved: approve, text: nil, scope: scope) }
    }
    return (await task.value, card)
}

func call(_ runtime: Runtime, _ method: String, _ params: [String: JSONValue] = [:], origin: ActionOrigin = .browser, workspace: String? = nil) async -> BridgeResponse {
    await runtime.handle(BridgeRequest(id: "t", method: method, params: .object(params)), context: CallContext(client: nil, origin: origin, workspaceID: workspace))
}

@Test(.timeLimit(.minutes(1))) func workspaceBindsFolderAndAgent() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let created = await call(runtime, "workspace.create", ["name": .string("Launch Research")])
    let id = try #require(created.result?["id"]?.stringValue)
    let directory = try #require(created.result?["directory"]?.stringValue)
    #expect(directory.hasSuffix("/launch-research"))
    #expect(FileManager.default.fileExists(atPath: directory))
    #expect(created.result?["token"]?.stringValue == "", "token must never reach the browser")

    let workspace = try await runtime.workspaces.get(id)
    let conversation = try await runtime.conversations.get(workspace.conversationID!)
    #expect(conversation.workspaceID == id && conversation.workingDirectory == directory)

    // The agent's CLI gets tools bound by workspace token.
    let config = await runtime.workspaceAgentConfiguration(conversation)
    let mcp = try #require(config.arguments.firstIndex(of: "--mcp-config").map { config.arguments[$0 + 1] })
    #expect(mcp.contains(workspace.token) && mcp.contains("\"mcp\""))
    #expect(config.arguments.contains("bypassPermissions"))
    #expect(await runtime.workspaces.id(forToken: workspace.token) == id)
}

@Test(.timeLimit(.minutes(1))) func agentIsConfinedToItsWorkspace() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let a = try #require(await call(runtime, "workspace.create", ["name": .string("A")]).result?["id"]?.stringValue)
    let b = try #require(await call(runtime, "workspace.create", ["name": .string("B")]).result?["id"]?.stringValue)

    let opened = await call(runtime, "workspace.openTab", ["url": .string("https://developer.apple.com"), "title": .string("Apple Docs")], origin: .chat, workspace: a)
    #expect(opened.ok)
    let filed = await call(runtime, "workspace.bookmark", ["url": .string("https://swift.org"), "title": .string("Swift"), "folder": .string(" Research / Lang ")], origin: .chat, workspace: a)
    #expect(filed.result?["filed"]?.stringValue == "A/Research/Lang")
    let crossed = await call(runtime, "workspace.openTab", ["id": .string(b), "url": .string("https://example.com")], origin: .chat, workspace: a)
    #expect(crossed.error?.code == .notAuthorized)
    let badScheme = await call(runtime, "workspace.openTab", ["url": .string("file:///etc/passwd")], origin: .chat, workspace: a)
    #expect(badScheme.error?.code == .badRequest)
    let unbound = await call(runtime, "workspace.openTab", ["id": .string(a), "url": .string("https://example.com")], origin: .mcp)
    #expect(unbound.error?.code == .notAuthorized)

    let stored = try await runtime.workspaces.get(a)
    #expect(stored.tabs.map(\.url) == ["https://developer.apple.com"])
    #expect(stored.bookmarks.first?.folder == "Research/Lang")
    let deleteByAgent = await call(runtime, "workspace.delete", ["id": .string(a)], origin: .chat, workspace: a)
    #expect(deleteByAgent.error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func workspaceNamingAndDeletionStayInSyncWithChat() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let workspace = await call(runtime, "workspace.create", ["name": .string("New Workspace")])
    let id = try #require(workspace.result?["id"]?.stringValue)
    let chat = try #require(workspace.result?["conversationID"]?.stringValue)
    #expect(try await runtime.workspaces.get(id).isUnnamed)
    let named = await call(runtime, "workspace.rename", ["name": .string("Release Notes")], origin: .chat, workspace: id)
    #expect(named.result?["name"]?.stringValue == "Release Notes")
    #expect(try await runtime.conversations.get(chat).title == "✦ Release Notes")
    let unchanged = await call(runtime, "workspace.rename", ["name": .string("Another Name")], origin: .chat, workspace: id)
    #expect(unchanged.result?["name"]?.stringValue == "Release Notes")
    let original = URL(fileURLWithPath: try await runtime.conversations.get(chat).workingDirectory)
    try Data("archive test content".utf8).write(to: original.appendingPathComponent("draft.txt"))
    let deletion = await call(runtime, "workspace.delete", ["id": .string(id)])
    #expect(deletion.ok, "\(String(describing: deletion.error))")
    let archive = URL(fileURLWithPath: try #require(deletion.result?["archivePath"]?.stringValue))
    defer { try? FileManager.default.removeItem(at: archive) }
    #expect(await runtime.visibleConversations().allSatisfy { $0.id != chat })
    #expect((await call(runtime, "workspace.list")).result?.arrayValue?.allSatisfy { $0["id"]?.stringValue != id } == true)
    #expect(!FileManager.default.fileExists(atPath: original.path))
    #expect(archive.pathExtension == "zip")
    #expect(try archivedText(archive, "\(original.lastPathComponent)/draft.txt") == "archive test content")
}

@Test func companionRecognizesExplicitWorkspaceCreation() {
    let request = Runtime.workspaceRequest(in: "Create a new AI Workspace called **Escape Room Experiment**.\n\nBuild a game.")
    #expect(request.requested)
    #expect(request.name == "Escape Room Experiment")
    #expect(Runtime.workspaceRequest(in: "Please create a workspace named “Research notes”.").name == "Research notes")
    #expect(!Runtime.workspaceRequest(in: "Build a game in the current workspace.").requested)
}

@Test func browserTestHelperIsConfinedToItsAssignedTab() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let parent = try await runtime.createWorkspace(name: "Builder", directory: nil, provider: .claude, parentID: nil, task: nil, startTask: false)
    let scope = "http://127.0.0.1:3000/"
    let browserDir = dir.appendingPathComponent("browser")
    try FileManager.default.createDirectory(at: browserDir, withIntermediateDirectories: true)
    let helper = try await runtime.createWorkspace(name: "Tester", directory: nil, provider: .claude, parentID: parent.id, task: nil,
        existingDirectory: browserDir, temporary: true, startTask: false, browserTestURL: scope)
    #expect(helper.directory != parent.directory)
    #expect(helper.tabs.map(\.url) == [scope])
    // Reaching beyond its tab asks the user; declined, the call fails.
    for method in ["workspace.files", "workspace.readTab", "workspace.openTab", "notes.list", "capabilities.list"] {
        let (result, card) = try await answeringApproval(runtime, approve: false) { await call(runtime, method, origin: .chat, workspace: helper.id) }
        #expect(card?["question"]?.stringValue == "Let Tester go beyond its browser tab?")
        #expect(result.error?.code == .notAuthorized)
    }
    let conversation = try await runtime.conversations.get(helper.conversationID!)
    let config = await runtime.workspaceAgentConfiguration(conversation)
    #expect(config.arguments.contains("--strict-mcp-config"))
    #expect(config.arguments.contains("--tools"))
    #expect(config.arguments.contains(""))
}

@Test func workspaceArchivePreservesLinkedFolderAndHidesItsHelper() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let linked = dir.appendingPathComponent("linked", isDirectory: true)
    try FileManager.default.createDirectory(at: linked, withIntermediateDirectories: true)
    try Data("shared source".utf8).write(to: linked.appendingPathComponent("example.txt"))
    let workspace = try await runtime.createWorkspace(name: "Linked", directory: nil, provider: .claude,
        parentID: nil, task: nil, existingDirectory: linked, startTask: false)
    let helper = try await runtime.spawnAgent(parent: workspace, name: "Helper", task: "Test", provider: nil, startTask: false)
    let deletion = await call(runtime, "workspace.delete", ["id": .string(workspace.id)])
    #expect(deletion.ok, "\(String(describing: deletion.error))")
    let archive = URL(fileURLWithPath: try #require(deletion.result?["archivePath"]?.stringValue))
    defer { try? FileManager.default.removeItem(at: archive) }
    #expect(deletion.result?["directoryKept"]?.stringValue == linked.path)
    #expect(FileManager.default.fileExists(atPath: linked.appendingPathComponent("example.txt").path))
    #expect(await runtime.workspaces.list().allSatisfy { $0.id != workspace.id && $0.id != helper.id })
    #expect(await runtime.visibleConversations().allSatisfy { $0.id != workspace.conversationID && $0.id != helper.conversationID })
    #expect(try archivedText(archive, "linked/example.txt") == "shared source")
}

@Test func failedWorkspaceArchiveKeepsTheWorkspaceVisible() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let workspace = try await runtime.createWorkspace(name: "Archive Failure", directory: nil, provider: .claude,
        parentID: nil, task: nil, startTask: false)
    try FileManager.default.removeItem(atPath: workspace.directory) // isolated test folder
    let deletion = await call(runtime, "workspace.delete", ["id": .string(workspace.id)])
    #expect(!deletion.ok)
    #expect(await runtime.workspaces.list().contains { $0.id == workspace.id })
    try await runtime.workspaces.requireActive(workspace.id)
}

@Test func archiveReservesTheOriginalPathWhileTheFolderIsStaged() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let workspace = try await runtime.createWorkspace(name: "Archive Reservation", directory: nil, provider: .claude,
        parentID: nil, task: nil, startTask: false)
    let original = URL(fileURLWithPath: workspace.directory, isDirectory: true)
    let staging = WorkspaceArchive.stagingDirectory(for: workspace)
    let staged = staging.appendingPathComponent(original.lastPathComponent, isDirectory: true)
    _ = try await runtime.workspaces.beginRemoval(workspace.id)
    await #expect(throws: BridgeError.self) { try await runtime.workspaces.requireDirectoryAvailable(workspace.directory) }
    try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false)
    try FileManager.default.moveItem(at: original, to: staged)

    let created = try await runtime.workspaces.resolveDirectory(name: workspace.name, requested: nil)
    defer { try? FileManager.default.removeItem(at: created) }
    #expect(created.path != original.path)
    #expect(!FileManager.default.fileExists(atPath: original.path))
    WorkspaceArchive.recover(workspace)
    #expect(FileManager.default.fileExists(atPath: original.path))
    await runtime.workspaces.cancelRemoval([workspace.id])
}

private func archivedText(_ archive: URL, _ entry: String) throws -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
    process.arguments = ["-p", archive.path, entry]
    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    #expect(process.terminationStatus == 0)
    return String(decoding: data, as: UTF8.self)
}

@Test func consequentialBrowserPlansAskTheUserInsteadOfRefusing() {
    #expect(WorkspacePrompts.browserReview(goal: "Play 20 rounds of blackjack", plan: "Switch to Stake Cash and place bets of 0.30 SC") == .highRisk)
    #expect(WorkspacePrompts.browserReview(goal: "Buy the book", plan: "Go to checkout") == .needsUser)
    #expect(WorkspacePrompts.browserReview(goal: "Read the docs", plan: "Scroll the page") == .routine)
}

@Test(.timeLimit(.minutes(1))) func approvalCardsOutliveTheTurnAndResumeTheChat() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Approvals")]).result?["id"]?.stringValue)
    let workspace = try await runtime.workspaces.get(id)
    let waiting = Task { try await runtime.workspacePrompts.ask(runtime, workspace: workspace, question: "Sign in to GitHub?", detail: nil,
                                                                approval: true, risk: "login") }
    for _ in 0..<100 where (await runtime.workspacePrompts.list().arrayValue ?? []).isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    // The agent's turn ends: its tool call is released, the card stays.
    await runtime.workspacePrompts.replyEnded(runtime, workspace: id)
    await #expect(throws: BridgeError.self) { try await waiting.value }
    let card = try #require(await runtime.workspacePrompts.list().arrayValue?.first?["id"]?.stringValue)
    // A new question still goes through while the old card waits.
    let next = Task { try await runtime.workspacePrompts.ask(runtime, workspace: workspace, question: "Which branch?", detail: nil, approval: false) }
    for _ in 0..<100 where (await runtime.workspacePrompts.list().arrayValue ?? []).count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await runtime.workspacePrompts.list().arrayValue?.count == 2)
    await runtime.workspacePrompts.replyEnded(runtime, workspace: id)
    _ = try? await next.value

    // Answering later sends the answer to the agent's chat.
    try await runtime.workspacePrompts.answer(runtime, id: card, approved: true, text: nil)
    let conversationID = try #require(workspace.conversationID)
    var sent: String?
    for _ in 0..<200 {
        sent = try await runtime.conversations.get(conversationID).messages.first { $0.role == .user }?.text
        if sent != nil { break }
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(sent?.contains("signed in") == true)
    #expect(await runtime.workspacePrompts.list().arrayValue?.count == 1, "only the unanswered question is left")
}

@Test(.timeLimit(.minutes(1))) func workspaceOpensAndClosesExtraChatsButKeepsItsMainOne() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Site")]).result?["id"]?.stringValue)
    let main = try #require(try await runtime.workspaces.get(id).conversationID)
    let extra = try #require(await call(runtime, "workspace.newChat", ["id": .string(id)]).result?["id"]?.stringValue)
    let opened = try await runtime.conversations.get(extra)
    #expect(opened.workspaceID == id && opened.title == "Chat 2", "same workspace, so the same agent tools")
    #expect(await runtime.workspaceAgentConfiguration(opened).arguments.contains("--mcp-config"))

    let chats = await call(runtime, "workspace.chats", ["id": .string(id)]).result?.arrayValue ?? []
    #expect(chats.map { $0["id"]?.stringValue } == [main, extra], "main first")
    #expect(chats.first?["title"]?.stringValue == "Main")

    #expect(await call(runtime, "workspace.closeChat", ["id": .string(id), "chatId": .string(main)]).error != nil, "the main chat stays")
    #expect(await call(runtime, "workspace.newChat", ["id": .string(id)], origin: .mcp).error != nil, "only the user opens chats")
    let after = await call(runtime, "workspace.closeChat", ["id": .string(id), "chatId": .string(extra)]).result?.arrayValue ?? []
    #expect(after.map { $0["id"]?.stringValue } == [main])
    #expect((try? await runtime.conversations.get(extra)) == nil)
}

@Test func noteImagesAreReencodedAndPathsResolve() throws {
    // A 2×1 PNG in, a PNG out; text that isn't an image is refused.
    let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEIGAAa/AP9JQxNWQAAAABJRU5ErkJggg==")!
    let out = try #require(NoteImages.normalized(png))
    #expect(out.starts(with: [0x89, 0x50, 0x4E, 0x47]))
    #expect(NoteImages.normalized(Data("not an image".utf8)) == nil)
    #expect(NoteImages.fileURL("pics/cake.png", base: "/tmp/ws")?.path == "/tmp/ws/pics/cake.png")
    #expect(NoteImages.fileURL("/a/../b.png", base: nil)?.path == "/b.png")
    #expect(NoteImages.fileURL("relative.png", base: nil) == nil)
    #expect(NoteImages.fileURL("~/x.png", base: nil)?.path == NSHomeDirectory() + "/x.png")
}

@Test(.timeLimit(.minutes(1))) func agentsCreateFoldersOnlyInsideTheirWorkspace() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let created = await call(runtime, "workspace.create", ["name": .string("Folders")])
    let id = try #require(created.result?["id"]?.stringValue)
    let root = URL(fileURLWithPath: try #require(created.result?["directory"]?.stringValue))
    let made = await call(runtime, "workspace.makeFolder", ["path": .string("src/components")], origin: .mcp, workspace: id)
    #expect(made.result?["path"]?.stringValue == "src/components" && made.result?["created"]?.boolValue == true)
    var isDirectory: ObjCBool = false
    #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("src/components").path, isDirectory: &isDirectory) && isDirectory.boolValue)
    #expect(await call(runtime, "workspace.makeFolder", ["path": .string("src/components")], origin: .mcp, workspace: id).result?["created"]?.boolValue == false)

    for escape in ["../outside", "/tmp/elsewhere", "~/x", "a/../../b", ""] {
        #expect(await call(runtime, "workspace.makeFolder", ["path": .string(escape)], origin: .mcp, workspace: id).error != nil, "\(escape) must be refused")
    }
    // A link inside the workspace that points out of it doesn't let a folder escape.
    let outside = dir.appendingPathComponent("outside-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("link"), withDestinationURL: outside)
    #expect(await call(runtime, "workspace.makeFolder", ["path": .string("link/inner")], origin: .mcp, workspace: id).error != nil)
    #expect(!FileManager.default.fileExists(atPath: outside.appendingPathComponent("inner").path))
    // A file in the way is reported, not replaced.
    try Data().write(to: root.appendingPathComponent("notes.txt"))
    #expect(await call(runtime, "workspace.makeFolder", ["path": .string("notes.txt/sub")], origin: .mcp, workspace: id).error != nil)
}

@Test(.timeLimit(.minutes(1))) func agentsFileWorkspaceTabsIntoFolders() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Research")]).result?["id"]?.stringValue)
    _ = await call(runtime, "workspace.openTab", ["url": .string("https://docs.example/a"), "folder": .string(" Docs / API ")], origin: .mcp, workspace: id)
    _ = await call(runtime, "workspace.openTab", ["url": .string("https://news.example/b")], origin: .mcp, workspace: id)
    var tabs = try await runtime.workspaces.get(id).tabs
    #expect(tabs.first { $0.url == "https://docs.example/a" }?.folder == "Docs/API")
    #expect(tabs.first { $0.url == "https://news.example/b" }?.folder == nil)

    let organized = await call(runtime, "workspace.organizeTabs", ["tabs": .array([
        .object(["url": .string("https://news.example/b"), "folder": .string("Reading")]),
        .object(["url": .string("https://docs.example/a"), "folder": .string("")]),
        .object(["url": .string("https://user.example/c"), "folder": .string("Reading"), "title": .string("Theirs")]),
        .object(["url": .string("https://missing.example/d"), "folder": .string("Reading")]),
    ])], origin: .mcp, workspace: id)
    #expect(organized.result?["folders"]?.arrayValue == [.string("Reading")])
    #expect(organized.result?["notFound"]?.arrayValue == [.string("https://missing.example/d")])
    tabs = try await runtime.workspaces.get(id).tabs
    #expect(tabs.first { $0.url == "https://docs.example/a" }?.folder == nil, "an empty folder moves it back to Tabs")
    #expect(tabs.first { $0.url == "https://user.example/c" }?.folder == "Reading")
    #expect(Workspace.tabFolder("a/b/c/d") == "a/b/c" && Workspace.tabFolder(" / ../ ") == nil)
}

@Test(.timeLimit(.minutes(1))) func agentsArrangeTabsWithIconsNamesOrderAndFolderStyles() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Trip")]).result?["id"]?.stringValue)
    for url in ["https://a.example/", "https://b.example/", "https://c.example/"] {
        _ = await call(runtime, "workspace.openTab", ["url": .string(url)], origin: .mcp, workspace: id)
    }
    let arranged = await call(runtime, "workspace.arrange", [
        "tabs": .array([
            .object(["url": .string("https://c.example/"), "folder": .string("Hotels"), "icon": .string("star"), "label": .string("  Best   pick ")]),
            .object(["url": .string("https://a.example/"), "folder": .string("Hotels"), "icon": .string("🏨")]),
        ]),
        "folders": .array([
            .object(["path": .string("Hotels"), "icon": .string("🧳"), "collapsed": .bool(false)]),
            .object(["path": .string("Flights")]),
        ]),
    ], origin: .mcp, workspace: id)
    #expect(arranged.error == nil)
    var workspace = try await runtime.workspaces.get(id)
    #expect(workspace.tabs.map(\.url) == ["https://c.example/", "https://b.example/", "https://a.example/"], "listed tabs take the listed order")
    #expect(workspace.tabs[0].icon == "star" && workspace.tabs[0].label == "Best pick" && workspace.tabs[2].icon == "🏨")
    #expect(workspace.tabOrder == 1)
    #expect(workspace.tabFolderStyles?.first { $0.path == "Hotels" }?.icon == "🧳")
    #expect(workspace.tabFolderStyles?.contains { $0.path == "Flights" } == true, "an empty folder the agent names is kept")

    // Renaming carries tabs and styles along; removing moves tabs up a level.
    _ = await call(runtime, "workspace.arrange", ["folders": .array([
        .object(["path": .string("Hotels"), "renameTo": .string("Stay/Hotels")]),
    ])], origin: .mcp, workspace: id)
    workspace = try await runtime.workspaces.get(id)
    #expect(workspace.tabs[0].folder == "Stay/Hotels" && workspace.tabFolderStyles?.first { $0.path == "Stay/Hotels" }?.icon == "🧳")
    _ = await call(runtime, "workspace.arrange", ["folders": .array([.object(["path": .string("Stay/Hotels"), "remove": .bool(true)])])],
                   origin: .mcp, workspace: id)
    workspace = try await runtime.workspaces.get(id)
    #expect(workspace.tabs[0].folder == "Stay" && workspace.tabFolderStyles?.contains { $0.path == "Stay/Hotels" } != true)

    // A bad icon is refused and changes nothing; "" clears.
    let bad = await call(runtime, "workspace.arrange", ["tabs": .array([
        .object(["url": .string("https://b.example/"), "folder": .string("X"), "icon": .string("not-an-icon")]),
    ])], origin: .mcp, workspace: id)
    #expect(bad.error != nil)
    #expect(try await runtime.workspaces.get(id).tabs[1].folder == nil)
    _ = await call(runtime, "workspace.arrange", ["tabs": .array([.object(["url": .string("https://c.example/"), "icon": .string(""), "label": .string("")])])],
                   origin: .mcp, workspace: id)
    workspace = try await runtime.workspaces.get(id)
    #expect(workspace.tabs[0].icon == nil && workspace.tabs[0].label == nil)
    // Another workspace's agent can't arrange this one.
    let other = try #require(await call(runtime, "workspace.create", ["name": .string("Other")]).result?["id"]?.stringValue)
    #expect(await call(runtime, "workspace.arrange", ["id": .string(id), "folders": .array([.object(["path": .string("Z")])])],
                       origin: .mcp, workspace: other).error != nil)
}

@Test(.timeLimit(.minutes(1))) func agentFoldersNeverRepeatTheWorkspaceName() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Lima")]).result?["id"]?.stringValue)
    _ = await call(runtime, "workspace.openTab", ["url": .string("https://a.example/"), "folder": .string("Lima")], origin: .mcp, workspace: id)
    _ = await call(runtime, "workspace.organizeTabs", ["tabs": .array([
        .object(["url": .string("https://b.example/"), "title": .string("B"), "folder": .string("lima / Plans/Q1/Drafts")]),
    ])], origin: .mcp, workspace: id)
    var tabs = try await runtime.workspaces.get(id).tabs
    #expect(tabs.map(\.folder) == [nil, "Plans/Q1/Drafts"], "the repeated level goes before the three-level limit")
    // A folder you made and named yourself is yours.
    _ = await call(runtime, "workspace.organizeTabs", ["id": .string(id), "tabs": .array([
        .object(["url": .string("https://a.example/"), "folder": .string("Lima/Mine")]),
    ])])
    tabs = try await runtime.workspaces.get(id).tabs
    #expect(tabs[0].folder == "Lima/Mine")
}

@Test func arrangingFlattensAFolderThatRepeatsTheWorkspaceName() throws {
    var workspace = Workspace(id: "w", name: "Lima", directory: "/tmp", hue: 0, provider: .claude,
                              tabs: [.init(url: "https://a.example/", title: "A", folder: "Lima/Releases"),
                                     .init(url: "https://b.example/", title: "B", folder: "Lima"),
                                     .init(url: "https://c.example/", title: "C", folder: "Limas")],
                              bookmarks: [], createdAt: 0, token: "")
    workspace.tabFolderStyles = [.init(path: "Lima", icon: "cube"), .init(path: "Lima/Releases", collapsed: true)]
    _ = try workspace.arrange(folders: [.object(["path": .string("Lima/Releases"), "icon": .string("star")])], tabs: [])
    #expect(workspace.tabs.map(\.folder) == ["Releases", nil, "Limas"])
    #expect(workspace.tabFolderStyles == [.init(path: "Releases", icon: "star", collapsed: true)])
}

@Test func tabIconNamesMatchTheUIIconSet() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../browser/overlay/lima/ui/icons.json").standardized
    let names = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]).keys
    #expect(Set(names) == Workspace.tabIconNames)
    #expect(try Workspace.tabIcon("Star") == "star" && Workspace.tabIcon("🍳") == "🍳" && Workspace.tabIcon(" ") == nil)
    #expect(throws: (any Error).self) { try Workspace.tabIcon("<svg>") }
    #expect(throws: (any Error).self) { try Workspace.tabIcon("1") }
}

@Test func anEmptyFolderAnAgentNamedStaysAcrossLaterArranges() throws {
    var workspace = Workspace(id: "w", name: "W", directory: "/tmp", hue: 0, provider: .claude, tabs: [.init(url: "https://a.example/", title: "A")],
                              bookmarks: [], createdAt: 0, token: "")
    _ = try workspace.arrange(folders: [.object(["path": .string("Food")])], tabs: [])
    _ = try workspace.arrange(folders: [], tabs: [.object(["url": .string("https://a.example/"), "folder": .string("Later")])])
    #expect(workspace.tabFolderStyles?.map(\.path) == ["Food"], "a folder holding a tab needs no entry; the named empty one stays")
}

@Test func aFolderAnArrangeEmptiesGoesAway() throws {
    var workspace = Workspace(id: "w", name: "W", directory: "/tmp", hue: 0, provider: .claude,
                              tabs: [.init(url: "https://a.example/", title: "A"), .init(url: "https://b.example/", title: "B")],
                              bookmarks: [], createdAt: 0, token: "")
    _ = try workspace.arrange(folders: [.object(["path": .string("Bread"), "icon": .string("🍞")]), .object(["path": .string("Keep")])],
                              tabs: [.object(["url": .string("https://a.example/"), "folder": .string("Bread")]),
                                     .object(["url": .string("https://b.example/"), "folder": .string("Keep")])])
    // Bread's tab moves to Recipes/Bread: the old Bread goes; Keep is named again, so it stays though empty.
    _ = try workspace.arrange(folders: [.object(["path": .string("Keep")])],
                              tabs: [.object(["url": .string("https://a.example/"), "folder": .string("Recipes/Bread")]),
                                     .object(["url": .string("https://b.example/"), "folder": .string("Recipes/Bread")])])
    #expect(workspace.tabFolderStyles?.map(\.path) == ["Keep"])
}

@Test func aRenamedWorkspaceKeepsItsNameAfterARestart() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try #require(await call(runtime, "workspace.create", ["name": .string("Cooking")]).result?["id"]?.stringValue)
    #expect(await call(runtime, "workspace.rename", ["id": .string(id), "name": .string("Kitchen Lab")]).error == nil)
    // What a restart reads back: the record saved in the encrypted store.
    // (Opening a second runtime on the same store while this one runs could
    // read a record mid-write.)
    let stored = try await runtime.store.get(Workspace.self, collection: WorkspaceService.collection, id: id)
    #expect(stored?.name == "Kitchen Lab" && stored?.needsName == false)
    // The agent can't name it back over yours.
    let agent = await call(runtime, "workspace.rename", ["id": .string(id), "name": .string("Recipes")], origin: .mcp, workspace: id)
    #expect(agent.result?["name"]?.stringValue == "Kitchen Lab")
}

@Test func sidebarMigrationSnapshotContainsOnlyBrowserData() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let workspace = await call(runtime, "workspace.create", ["name": .string("Saved Research"), "chat": .bool(false)])
    let id = try #require(workspace.result?["id"]?.stringValue)
    let url = "https://example.test/research#outline"
    let added = await call(runtime, "workspace.organizeTabs", [
        "id": .string(id), "tabs": .array([.object(["url": .string(url), "title": .string("Outline"), "folder": .string("Documents")])])
    ])
    #expect(added.ok)
    let linked = await call(runtime, "workspace.linkResource", [
        "id": .string(id), "kind": .string("page"), "reference": .string(url), "title": .string("Related page")
    ])
    #expect(linked.ok)

    let response = await call(runtime, "migration.workspaceFolders")
    let record = try #require(response.result?.arrayValue?.first(where: { $0["id"]?.stringValue == id }))
    #expect(record["name"]?.stringValue == "Saved Research")
    #expect(record["tabs"]?.arrayValue?.first?["folder"]?.stringValue == "Documents")
    #expect(record["pages"]?.arrayValue?.first?["reference"]?.stringValue == url)
    #expect(record["token"] == nil && record["directory"] == nil && record["conversationID"] == nil)
    let denied = await call(runtime, "migration.workspaceFolders", origin: .mcp)
    #expect(denied.error?.code == .notAuthorized)
}
