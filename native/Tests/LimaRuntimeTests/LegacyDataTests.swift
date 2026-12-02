import Foundation
import Testing
@testable import LimaContext
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

/// A workspace record as Lima 5 saved it, token included.
func legacyWorkspace(name: String, id: String = "w") -> JSONValue {
    .object([
        "id": .string(id), "name": .string(name), "directory": .string("/tmp/\(name)"), "hue": .number(0),
        "provider": .string("claude"), "conversationID": .string(UUID().uuidString), "createdAt": .number(1),
        "token": .string("secret"), "bookmarks": .array([]),
        "tabs": .array([
            .object(["url": .string("https://a.example/"), "title": .string("A"), "folder": .string("\(name)/Releases")]),
            .object(["url": .string("https://b.example/"), "title": .string("B"), "folder": .string(name)]),
            .object(["url": .string("https://c.example/"), "title": .string("C"), "folder": .string("Other")]),
        ]),
        "tabFolderStyles": .array([.object(["path": .string(name), "icon": .string("cube")]),
                                   .object(["path": .string("\(name)/Releases"), "collapsed": .bool(true)])]),
    ])
}

private func storeActivity(_ runtime: Runtime) async throws -> Date {
    let monday = Date(timeIntervalSince1970: 1_793_059_200) // a Monday, 00:00 UTC
    var app = ActivityEvent(kind: .app, title: "Xcode", app: "com.apple.dt.Xcode", timestamp: monday.timeIntervalSince1970 * 1000 + 3_600_000,
                            durationMs: 1_800_000, metadata: ["bundleID": "com.apple.dt.Xcode"])
    app.id = "e1"
    var page = ActivityEvent(kind: .browser, title: "Docs\nsecond line", detail: "https://docs.example/", timestamp: monday.timeIntervalSince1970 * 1000 + 7_200_000)
    page.id = "e2"
    for event in [app, page] { try await runtime.store.put(event, collection: LegacyActivity.eventsCollection, id: event.id) }
    let report = WeeklyReport(id: "2026-11-09", weekStart: 0, weekEnd: 1, generatedAt: 1, markdown: "# Week of Nov 9\n\nBusy.", stats: [:])
    try await runtime.store.put(report, collection: LegacyActivity.reportsCollection, id: report.id)
    try await runtime.store.put(["collectActivity": true], collection: "settings", id: LegacyActivity.settingsID)
    return monday
}

@Test(.timeLimit(.minutes(1))) func storedActivityExportsToMarkdownThenDeletesOnRequest() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await storeActivity(runtime)

    let status = try #require(await call(runtime, "legacy.status").result)
    #expect(status["activity"]?["events"]?.intValue == 2 && status["activity"]?["reports"]?.intValue == 1)
    #expect(await call(runtime, "legacy.status", origin: .mcp).error != nil)

    let root = dir.appendingPathComponent("Activity export")
    #expect(await call(runtime, "legacy.exportActivity", ["path": .string(root.path)], origin: .mcp).error != nil)
    #expect(await call(runtime, "legacy.deleteActivity", origin: .mcp).error != nil)
    let exported = try #require(await call(runtime, "legacy.exportActivity", ["path": .string(root.path)]).result)
    #expect(exported["events"]?.intValue == 2 && exported["reports"]?.intValue == 1)
    let activity = try String(contentsOf: root.appendingPathComponent("Activity.md"), encoding: .utf8)
    #expect(activity.hasPrefix("# Lima activity history"))
    #expect(activity.contains("· app · Xcode") && activity.contains(", 30 min"))
    #expect(activity.contains("· browser · Docs second line — https://docs.example/"), "one event stays on one line")
    let report = try String(contentsOf: root.appendingPathComponent("Weekly Reports/Week 2026-11-09.md"), encoding: .utf8)
    #expect(report == "# Week of Nov 9\n\nBusy.")
    // Exporting reads only: everything is still stored, and an existing folder is never overwritten.
    #expect(try await LegacyActivity.summary(store: runtime.store) == .init(events: 2, reports: 1))
    #expect(await call(runtime, "legacy.exportActivity", ["path": .string(root.path)]).error?.code == .badRequest)
    #expect(try !FileManager.default.contentsOfDirectory(atPath: dir.path).contains { $0.hasPrefix(".lima-activity-") }, "no staging folder is left behind")

    let removed = try #require(await call(runtime, "legacy.deleteActivity").result)
    #expect(removed["events"]?.intValue == 2 && removed["reports"]?.intValue == 1)
    #expect(try await LegacyActivity.summary(store: runtime.store).isEmpty)
    #expect(try await runtime.store.get([String: Bool].self, collection: "settings", id: LegacyActivity.settingsID) == nil)
    #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("Activity.md").path), "the export is the user's and stays")
}

@Test(.timeLimit(.minutes(1))) func lima6NeverRecordsActivity() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "notes.create", ["title": .string("A note")])
    _ = await call(runtime, "capabilities.run", ["id": .string("uuid.generate")])
    for method in ["context.record", "context.recent", "context.reports", "context.generateReport"] {
        #expect(await call(runtime, method, ["title": .string("x"), "url": .string("https://x.example/")]).error?.code == .unknownMethod)
    }
    #expect(try await LegacyActivity.summary(store: runtime.store).isEmpty)
}

@Test(.timeLimit(.minutes(1))) func legacyConversationsExportToMarkdownWithoutTheAgentStack() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let chat = UUID().uuidString
    let mediaID = UUID().uuidString + ".png"
    let media = Data("saved image bytes".utf8)
    let mediaFolder = dir.appendingPathComponent("chat-media/" + chat)
    try FileManager.default.createDirectory(at: mediaFolder, withIntermediateDirectories: true)
    try media.write(to: mediaFolder.appendingPathComponent(mediaID))
    // A record as Lima 5 saved it, with fields this version no longer knows.
    let record: JSONValue = .object([
        "id": .string(chat), "title": .string("Old project"), "createdAt": .number(1), "provider": .string("removed-provider"),
        "workspaceID": .string("gone"), "workingDirectory": .string(dir.appendingPathComponent("missing").path),
        "messages": .array([
            .object(["id": .string("m1"), "role": .string("user"), "text": .string("Preserve this request"), "createdAt": .number(1), "status": .string("done")]),
            .object(["id": .string("m2"), "role": .string("assistant"), "text": .string("Preserve this reply"), "createdAt": .number(2), "status": .string("done"),
                     "steps": .array([.object(["images": .array([.string(mediaID), .string(mediaID), .string("../invalid.png")])])])]),
        ]),
    ])
    try await runtime.store.put(record, collection: LegacyConversationExport.collection, id: chat)
    #expect(try #require(await call(runtime, "legacy.status").result)["conversations"]?.intValue == 1)

    let root = dir.appendingPathComponent("Conversation export")
    let params: [String: JSONValue] = ["path": .string(root.path), "reveal": .bool(false)]
    #expect(await call(runtime, "data.exportConversations", params, origin: .mcp).error?.code == .notAuthorized)
    #expect(!FileManager.default.fileExists(atPath: root.path))
    let exported = await call(runtime, "data.exportConversations", params)
    #expect(exported.result?["conversations"]?.intValue == 1)
    let transcript = try String(contentsOf: root.appendingPathComponent("Conversation 1.md"), encoding: .utf8)
    #expect(transcript.hasPrefix("# Old project"))
    #expect(transcript.contains("## You") && transcript.contains("Preserve this request"))
    #expect(transcript.contains("## Assistant") && transcript.contains("Preserve this reply"))
    #expect(transcript.components(separatedBy: "![Saved image]").count == 2, "each saved image once; paths outside its folder are skipped")
    #expect(try Data(contentsOf: root.appendingPathComponent("Attachments/1-1/" + mediaID)) == media)
    #expect(await call(runtime, "data.exportConversations", params).error?.code == .badRequest)
    #expect(try await runtime.store.count(collection: LegacyConversationExport.collection) == 1, "exporting never removes conversations")
}

@Test(.timeLimit(.minutes(1))) func theSidebarMigrationReadsOldWorkspacesWithTidyFoldersAndNoSecrets() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    try await runtime.store.put(legacyWorkspace(name: "Lima"), collection: LegacyWorkspaces.collection, id: "w")
    try await runtime.store.put(JSONValue.object(["workspaceID": .string("w"), "kind": .string("page"), "reference": .string("https://p.example/"),
                                                 "title": .string("P"), "id": .string("l1"), "pinned": .bool(false), "source": .string("user"), "createdAt": .number(1)]),
                                collection: LegacyWorkspaces.resourceCollection, id: "l1")
    try await runtime.store.put(JSONValue.string("not a workspace"), collection: LegacyWorkspaces.collection, id: "broken")
    let result = await call(runtime, "migration.workspaceFolders")
    let imported = try #require(result.result?.arrayValue)
    #expect(imported.count == 1, "an unreadable record is skipped")
    let workspace = try #require(imported.first)
    #expect(workspace["tabs"]?.arrayValue?.map { $0["folder"] ?? .null } == [.string("Releases"), .null, .string("Other")])
    #expect(workspace["tabFolderStyles"]?.arrayValue?.count == 1)
    #expect(workspace["pages"]?.arrayValue?.first?["reference"]?.stringValue == "https://p.example/")
    let text = String(decoding: try JSONEncoder().encode(workspace), as: UTF8.self)
    #expect(!text.contains("secret") && !text.contains("/tmp/Lima"), "no token or file path reaches the browser")
    #expect(await call(runtime, "migration.workspaceFolders", origin: .mcp).error != nil)
    // The record itself is unchanged.
    let stored = try await runtime.store.get(JSONValue.self, collection: LegacyWorkspaces.collection, id: "w")
    #expect(stored?["tabs"]?.arrayValue?.first?["folder"]?.stringValue == "Lima/Releases")
}

@Test func theRuntimeStopsOnlyWhenNothingHasUsedItSinceItWentIdle() {
    let usage = RuntimeUsage()
    usage.opened()
    usage.opened()
    #expect(!usage.closed(), "another connection is still open")
    #expect(usage.closed())
    let idle = usage.generation
    #expect(usage.isIdle(since: idle))
    usage.opened()
    usage.closed()
    #expect(!usage.isIdle(since: idle), "a connection that came and went cancels the earlier stop")
    #expect(usage.isIdle(since: usage.generation))
}
