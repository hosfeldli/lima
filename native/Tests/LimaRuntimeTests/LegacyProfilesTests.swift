import Foundation
import Testing
@testable import LimaContext
@testable import LimaNotes
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

/// Twenty synthetic profiles shaped like the data Lima 4 and Lima 5 left
/// behind (Lima 4's notes.json; Lima 5's workspaces in store formats 1 and
/// 2, page links, conversations with saved images, activity and weekly
/// reports, Image Studio folders and Notebook records), including damaged
/// and older-shaped records. Every profile must open, migrate and export
/// without losing or changing anything, and open again afterwards.
struct LegacyProfile: Sendable, CustomTestStringConvertible {
    var name: String
    /// Lima 4's notes.json, as written.
    var lima4: String? = nil
    var records: [Record] = []
    /// Records sealed with another key: they fail authentication.
    var damaged: [(collection: String, id: String)] = []
    var studio = false
    var meta: [String: String] = [:]

    // What the migrations must find.
    var lima4Imported = 0
    var lima4Unreadable = 0
    var lima4AlreadyPresent = 0
    var workspaces = 0
    var workspaceTabs = 0
    var pages = 0
    var conversations = 0
    var events = 0
    var reports = 0
    var activityUnreadable = false
    var notes = 0

    struct Record: Sendable {
        var collection: String
        var id: String
        var value: JSONValue
    }

    var testDescription: String { name }
}

// MARK: Record shapes, as Lima 4 and 5 saved them

private func lima4Note(_ id: String, title: String? = "Note \(UUID().uuidString.prefix(4))", content: String? = "Text",
                       pinned: Bool? = nil, tags: [String]? = nil, dates: Bool = true) -> [String: Any] {
    var note: [String: Any] = ["id": id, "revisionHistory": [], "speakerNames": [:], "mailTaskProvenance": []]
    if let title { note["title"] = title }
    if let content { note["content"] = content }
    if let pinned { note["isPinned"] = pinned }
    if let tags { note["tags"] = tags }
    if dates { note["createdAt"] = 700_000_000.0; note["modifiedAt"] = 700_000_100.0 }
    return note
}

private func json(_ value: Any) -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self)
}

private func workspace(_ id: String, name: String, folders: [String?], parent: String? = nil, styles: [String] = [],
                       bookmarks: Int = 0, omit: Set<String> = []) -> LegacyProfile.Record {
    var object: [String: JSONValue] = [
        "id": .string(id), "name": .string(name), "directory": .string("/Users/someone/Lima Workspaces/\(name)"), "hue": .number(120),
        "provider": .string("claude"), "conversationID": .string(UUID().uuidString), "createdAt": .number(1_763_000_000_000),
        "token": .string("workspace-secret-\(id)"), "tabOrder": .number(2), "managedDirectory": .bool(true),
        "tabs": .array(folders.enumerated().map { index, folder in
            var tab: [String: JSONValue] = ["url": .string("https://\(id).example/\(index)"), "title": .string("Tab \(index)")]
            if let folder { tab["folder"] = .string(folder) }
            if index % 3 == 1 { tab["icon"] = .string("star"); tab["label"] = .string("Pinned by agent") }
            return .object(tab)
        }),
        "tabFolderStyles": .array(styles.map { .object(["path": .string($0), "icon": .string("folder"), "collapsed": .bool(false)]) }),
        "bookmarks": .array((0..<bookmarks).map { .object(["url": .string("https://bm.example/\($0)"), "title": .string("B\($0)"), "folder": .string("Saved")]) }),
    ]
    if let parent { object["parentID"] = .string(parent); object["temporary"] = .bool(true); object["task"] = .string("Helper task") }
    for key in omit { object[key] = nil }
    return .init(collection: "workspaces", id: id, value: .object(object))
}

private func page(_ id: String, workspace: String, kind: String = "page") -> LegacyProfile.Record {
    .init(collection: "resource-associations", id: id, value: .object([
        "id": .string(id), "workspaceID": .string(workspace), "kind": .string(kind), "reference": .string("https://\(id).example/"),
        "title": .string("Linked \(id)"), "pinned": .bool(false), "source": .string("agent"), "createdAt": .number(1)]))
}

private func conversation(_ id: String = UUID().uuidString, messages: Int = 2, images: [String] = [], omitMessages: Bool = false) -> LegacyProfile.Record {
    var object: [String: JSONValue] = [
        "id": .string(id), "title": .string("Chat \(id.prefix(4))"), "provider": .string("codex"), "model": .string("old-model"),
        "workingDirectory": .string(""), "createdAt": .number(1_763_000_000_000), "updatedAt": .number(1_763_000_100_000),
        "companion": .bool(true), "taskIDs": .array([.string("t1")]),
    ]
    if !omitMessages {
        object["messages"] = .array((0..<messages).map { index in
            var message: [String: JSONValue] = ["id": .string("m\(index)"), "role": .string(index % 2 == 0 ? "user" : "assistant"),
                                                "text": .string("Message \(index) — ünïcode ✓"), "createdAt": .number(1_763_000_000_000 + Double(index)),
                                                "status": .string("done"), "tools": .array([])]
            if index == 1, !images.isEmpty { message["steps"] = .array([.object(["tool": .string("screenshot"), "images": .array(images.map(JSONValue.string))])]) }
            return .object(message)
        })
    }
    return .init(collection: "conversations", id: id, value: .object(object))
}

private func event(_ id: String, kind: String = "browser", detail: Bool = true, at: Double = 1_793_059_200_000) -> LegacyProfile.Record {
    var object: [String: JSONValue] = ["id": .string(id), "kind": .string(kind), "title": .string("Event \(id)"),
                                       "timestamp": .number(at), "metadata": .object(["bundleID": .string("com.example")])]
    if detail { object["detail"] = .string("https://\(id).example/") }
    return .init(collection: LegacyActivity.eventsCollection, id: id, value: .object(object))
}

private func report(_ id: String) -> LegacyProfile.Record {
    .init(collection: LegacyActivity.reportsCollection, id: id, value: .object([
        "id": .string(id), "weekStart": .number(1), "weekEnd": .number(2), "generatedAt": .number(3),
        "markdown": .string("# Week \(id)\n\nWork."), "stats": .object(["hours": .number(3)])]))
}

private func lima5Note(_ id: String, canvas: Bool = false, legacyID: String? = nil) -> LegacyProfile.Record {
    var note = Note(id: id, title: "Lima 5 note \(id)", kind: canvas ? .canvas : .classic, markdown: canvas ? "" : "# Kept\n\n- [ ] item")
    note.legacyID = legacyID
    if canvas {
        note.blocks = (0..<3).map { CanvasBlock(id: "b\($0)", type: .text, x: Double($0) * 200, y: 0, width: 180, height: 80, z: $0, content: "Card \($0)") }
        note.connections = [CanvasConnection(id: "c1", from: "b0", to: "b1")]
    }
    return .init(collection: "notes", id: id, value: try! JSONValue.from(note))
}

private let images = [UUID().uuidString + ".png", UUID().uuidString + ".png"]

extension LegacyProfile {
    static let all: [LegacyProfile] = {
        let bulk = (0..<500).map { lima4Note("bulk-\($0)", content: String(repeating: "Line \($0) 東京 🍋\n", count: $0 % 7 + 1)) }
        let big = lima4Note("big", content: String(repeating: "A long paragraph of text. ", count: 4_000))
        let format1 = workspace("f1", name: "Lima", folders: ["Lima/Releases", "Lima", "Other", nil, "lima/Releases/Notes"],
                                styles: ["Lima", "Lima/Releases", "lima/Releases"])
        let heavyConversation = UUID().uuidString
        return [
            LegacyProfile(name: "a fresh Lima 6 profile"),
            LegacyProfile(name: "Lima 4 notes", lima4: json([lima4Note("1", pinned: true, tags: ["home"]), lima4Note("2"), lima4Note("3", content: "")]),
                          lima4Imported: 3, notes: 3),
            LegacyProfile(name: "Lima 4 notes with only an ID and text", lima4: json([lima4Note("1", title: nil, dates: false), lima4Note("2", title: "")]),
                          lima4Imported: 2, notes: 2),
            LegacyProfile(name: "Lima 4 notes with damaged entries",
                          lima4: json([lima4Note("1"), lima4Note("1", content: "a duplicate"), ["title": "no id"], lima4Note("4", content: nil), lima4Note("5"), 42]),
                          lima4Imported: 2, lima4Unreadable: 4, notes: 2),
            LegacyProfile(name: "Lima 4 with 500 notes and one 100 KB note", lima4: json(bulk + [big]), lima4Imported: 501, notes: 501),
            LegacyProfile(name: "Lima 4 with an empty notes.json", lima4: "[]"),
            LegacyProfile(name: "Lima 5 workspace in store format 1", records: [format1], meta: ["schemaVersion": "1"],
                          workspaces: 1, workspaceTabs: 5),
            LegacyProfile(name: "Lima 5 workspace in store format 2",
                          records: [workspace("f2", name: "Research", folders: ["Papers", "Papers/2026", nil], styles: ["Papers"], bookmarks: 3)],
                          meta: ["schemaVersion": "2"], workspaces: 1, workspaceTabs: 3),
            LegacyProfile(name: "Lima 5 nested workspaces with deep and long folders", records: [
                workspace("p", name: "  Parent   space ", folders: ["A/B/C/D/E", String(repeating: "x", count: 90), " ./ .. /Spaced   name/ "]),
                workspace("c", name: "Child", folders: ["Child/Child/Docs"], parent: "p"),
            ], workspaces: 2, workspaceTabs: 4),
            LegacyProfile(name: "an early Lima 5 workspace without tabs, bookmarks or a date",
                          records: [workspace("e", name: "Early", folders: [], omit: ["tabs", "bookmarks", "createdAt", "tabFolderStyles"])],
                          workspaces: 1),
            LegacyProfile(name: "Lima 5 with damaged workspaces", records: [
                workspace("ok", name: "Fine", folders: ["Docs", nil]),
                .init(collection: "workspaces", id: "string", value: .string("not a workspace")),
                .init(collection: "workspaces", id: "noid", value: .object(["name": .string("No ID")])),
                .init(collection: "workspaces", id: "badtab", value: .object(["id": .string("badtab"), "name": .string("Bad tab"),
                    "tabs": .array([.object(["title": .string("no url")]), .object(["url": .string("https://ok.example/"), "title": .string("ok")])])])),
            ], damaged: [("workspaces", "sealed-elsewhere")], workspaces: 2, workspaceTabs: 3),
            LegacyProfile(name: "Lima 5 page links", records: [
                workspace("w", name: "Links", folders: [nil]), page("l1", workspace: "w"), page("l2", workspace: "w"),
                page("n1", workspace: "w", kind: "note"), page("gone", workspace: "deleted-workspace"),
            ], workspaces: 1, workspaceTabs: 1, pages: 2),
            LegacyProfile(name: "Lima 5 conversations with saved images", records: [
                conversation(), conversation(messages: 12), conversation(heavyConversation, images: images),
            ], conversations: 3),
            LegacyProfile(name: "Lima 5 conversation in an older shape", records: [conversation(), conversation(omitMessages: true)],
                          damaged: [("conversations", "sealed-elsewhere")], conversations: 2),
            LegacyProfile(name: "Lima 5 activity and weekly reports", records:
                ["app", "browser", "terminal", "git", "agent", "note", "media", "meeting", "task", "report"].enumerated()
                    .map { event("e\($0.offset)", kind: $0.element, at: 1_793_059_200_000 + Double($0.offset) * 60_000) }
                + [report("2026-11-02"), report("2026-11-09"),
                   .init(collection: "settings", id: LegacyActivity.settingsID, value: .object(["collectActivity": .bool(true), "retentionDays": .number(90)]))],
                          events: 10, reports: 2),
            LegacyProfile(name: "Lima 5 activity from another build", records: [event("ok"), event("odd", kind: "clipboard"), event("bare", detail: false),
                                                                               report("r1"), .init(collection: LegacyActivity.reportsCollection, id: "r2", value: .object(["id": .string("r2")]))],
                          damaged: [(LegacyActivity.eventsCollection, "sealed-elsewhere")], events: 4, reports: 2, activityUnreadable: true),
            LegacyProfile(name: "Lima 5 Image Studio documents", studio: true),
            LegacyProfile(name: "Lima 5 Notebook with a canvas and a damaged note",
                          records: [lima5Note("n1"), lima5Note("n2", canvas: true), .init(collection: "notes", id: "odd", value: .object(["id": .string("odd")]))],
                          damaged: [("notes", "sealed-elsewhere")], notes: 2),
            LegacyProfile(name: "Lima 4 notes already brought into Lima 5",
                          lima4: json([lima4Note("L1", content: "- [ ] milk"), lima4Note("L2")]),
                          records: [lima5Note("n-from-L1", legacyID: "L1")], lima4Imported: 1, lima4AlreadyPresent: 1, notes: 2),
            LegacyProfile(name: "a heavy Lima 5 user with everything",
                          lima4: json([lima4Note("x1"), lima4Note("x2", tags: ["a", "b"])]),
                          records: [format1, workspace("f2", name: "Research", folders: ["Papers"], bookmarks: 2), page("l", workspace: "f1"),
                                    conversation(), conversation(heavyConversation, images: images), event("e1"), event("e2", kind: "meeting"), report("w1"),
                                    lima5Note("n1"), lima5Note("n2", canvas: true),
                                    .init(collection: "settings", id: "usage", value: .object(["searches": .number(42)])),
                                    .init(collection: "settings", id: "search.selections", value: .string("an older shape"))],
                          studio: true, meta: ["schemaVersion": "1"],
                          lima4Imported: 2, workspaces: 2, workspaceTabs: 6, pages: 1, conversations: 2, events: 2, reports: 1, notes: 4),
        ]
    }()
}

// MARK: The check every profile goes through

private let legacyCollections = ["workspaces", "resource-associations", "conversations", LegacyActivity.eventsCollection, LegacyActivity.reportsCollection]

private func versions(_ store: EncryptedStore) async throws -> [String: Int] {
    var result: [String: Int] = [:]
    for collection in legacyCollections {
        for info in try await store.info(collection: collection) { result["\(collection)/\(info.id)"] = info.version }
    }
    return result
}

private func seed(_ profile: LegacyProfile, dir: URL) async throws {
    let keyFile = URL(fileURLWithPath: try #require(ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]))
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: keyFile))
    for record in profile.records { try await store.put(record.value, collection: record.collection, id: record.id) }
    for (key, value) in profile.meta { try await store.setMeta(key, value) }
    if !profile.damaged.isEmpty {
        let other = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("other-key")))
        for (collection, id) in profile.damaged { try await other.put(["id": id], collection: collection, id: id) }
    }
    if profile.studio {
        for folder in LegacyStudio.folders(data: dir).prefix(2) {
            let document = folder.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: document, withIntermediateDirectories: true)
            try Data("png".utf8).write(to: document.appendingPathComponent("1.png"))
        }
    }
    if let conversation = profile.records.first(where: { $0.collection == "conversations" && $0.value["messages"]?.arrayValue?.count == 2 && $0.value.compactDescription.contains(".png") }) {
        let media = dir.appendingPathComponent("chat-media/" + conversation.id)
        try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
        for image in images { try Data("image \(image)".utf8).write(to: media.appendingPathComponent(image)) }
    }
}

@Test(.timeLimit(.minutes(2)), arguments: LegacyProfile.all)
func legacyProfileMigratesWithoutLoss(_ profile: LegacyProfile) async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    try await seed(profile, dir: dir)
    let paths = RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path)
    let runtime = try await Runtime.open(paths: paths)
    let before = try await versions(runtime.store)

    // What's left from earlier versions.
    let status = try #require(await call(runtime, "legacy.status").result)
    #expect(status["workspaces"]?.intValue == profile.records.filter { $0.collection == "workspaces" }.count + profile.damaged.filter { $0.collection == "workspaces" }.count)
    #expect(status["activity"]?["events"]?.intValue == profile.events)
    #expect(status["activity"]?["reports"]?.intValue == profile.reports)

    // The sidebar migration: tidy folders, no secrets or paths.
    let imported = try #require(await call(runtime, "migration.workspaceFolders").result?.arrayValue)
    #expect(imported.count == profile.workspaces)
    #expect(imported.reduce(0) { $0 + ($1["tabs"]?.arrayValue?.count ?? 0) } == profile.workspaceTabs)
    #expect(imported.reduce(0) { $0 + ($1["pages"]?.arrayValue?.count ?? 0) } == profile.pages)
    let text = imported.map(\.compactDescription).joined()
    for secret in ["workspace-secret", "Lima Workspaces", "conversationID", "\"token\"", "\"directory\""] {
        #expect(!text.contains(secret), "\(secret) reached the browser")
    }
    for workspace in imported {
        let name = workspace["name"]?.stringValue ?? ""
        let folders = (workspace["tabs"]?.arrayValue ?? []).compactMap { $0["folder"]?.stringValue } + (workspace["tabFolderStyles"]?.arrayValue ?? []).compactMap { $0["path"]?.stringValue }
        for folder in folders {
            let parts = folder.split(separator: "/")
            #expect(parts.count <= 3 && parts.allSatisfy { $0.count <= 40 && $0 != ".." && $0 != "." && !$0.isEmpty }, "\(folder)")
            #expect(parts.first?.caseInsensitiveCompare(name.split(whereSeparator: \.isWhitespace).joined(separator: " ")) != .orderedSame, "\(folder) repeats \(name)")
        }
        let styles = (workspace["tabFolderStyles"]?.arrayValue ?? []).compactMap { $0["path"]?.stringValue }
        #expect(Set(styles).count == styles.count, "one style per folder")
    }

    // Lima 4's notes.json: verified, idempotent, the file untouched.
    if let lima4 = profile.lima4 {
        let source = dir.appendingPathComponent("notes.json")
        try Data(lima4.utf8).write(to: source)
        let first = try await LegacyNotesMigration.run(source: source, notes: runtime.notes, store: runtime.store)
        #expect(first.imported == profile.lima4Imported && first.alreadyPresent == profile.lima4AlreadyPresent && first.verified)
        #expect(first.unreadable == profile.lima4Unreadable)
        let second = try await LegacyNotesMigration.run(source: source, notes: runtime.notes, store: runtime.store)
        #expect(second.imported == 0 && second.verified)
        #expect(try String(contentsOf: source, encoding: .utf8) == lima4)
        let byLegacy = Dictionary(await runtime.notes.all().compactMap { note in note.legacyID.map { ($0, note) } }, uniquingKeysWith: { a, _ in a })
        let earlier = Set(profile.records.compactMap { $0.collection == "notes" ? $0.value["legacyID"]?.stringValue : nil })
        var seen = Set<String>()
        for case let entry as [String: Any] in try JSONSerialization.jsonObject(with: Data(lima4.utf8)) as? [Any] ?? [] {
            guard let id = entry["id"] as? String, let content = entry["content"] as? String, seen.insert(id).inserted else { continue }
            #expect(byLegacy[id] != nil, "Lima 4 note \(id) is missing")
            if !earlier.contains(id) { #expect(byLegacy[id]?.markdown == content, "Lima 4 note \(id) changed") }
        }
    }
    #expect(await runtime.notes.all().count == profile.notes)

    // Exports read only, and keep what they can't read as JSON.
    let activityFolder = dir.appendingPathComponent("Activity export")
    let activity = try #require(await call(runtime, "legacy.exportActivity", ["path": .string(activityFolder.path)]).result)
    #expect(activity["events"]?.intValue == profile.events && activity["reports"]?.intValue == profile.reports)
    #expect(FileManager.default.fileExists(atPath: activityFolder.appendingPathComponent("Activity.md").path))
    let other = activityFolder.appendingPathComponent("Other entries.json")
    #expect(FileManager.default.fileExists(atPath: other.path) == profile.activityUnreadable)
    if profile.activityUnreadable { #expect((try JSONSerialization.jsonObject(with: Data(contentsOf: other)) as? [Any])?.isEmpty == false) }
    let chats = dir.appendingPathComponent("Conversation export")
    let exported = try #require(await call(runtime, "data.exportConversations", ["path": .string(chats.path), "reveal": .bool(false)]).result)
    #expect(exported["conversations"]?.intValue == profile.conversations)
    if profile.records.contains(where: { $0.value.compactDescription.contains(images[0]) }) {
        let files = FileManager.default.enumerator(atPath: chats.path)?.compactMap { $0 as? String } ?? []
        #expect(files.contains { $0.hasSuffix(images[0]) } && files.contains { $0.hasSuffix(images[1]) }, "saved images come along")
    }
    #expect(try await versions(runtime.store) == before, "migrating and exporting never change the old records")

    // Deleting activity removes only activity.
    _ = await call(runtime, "legacy.deleteActivity")
    let after = try #require(await call(runtime, "legacy.status").result)
    #expect(after["activity"]?["events"]?.intValue == 0 && after["activity"]?["reports"]?.intValue == 0)
    #expect(after["workspaces"] == status["workspaces"] && after["conversations"] == status["conversations"])
    if profile.studio {
        #expect(LegacyStudio.folders(data: dir).prefix(2).allSatisfy { FileManager.default.fileExists(atPath: $0.path) }, "Studio files stay")
    }

    // And it opens again, with the same notes.
    let reopened = try await Runtime.open(paths: paths)
    #expect(await reopened.notes.all().count == profile.notes)
    #expect(try await reopened.store.meta("schemaVersion") == "2")
}

@Test func thereAreTwentyLegacyProfiles() { #expect(LegacyProfile.all.count == 20) }
