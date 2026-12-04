import Foundation
import SQLite3
import Testing
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

@Test(.timeLimit(.minutes(1))) func aBackupVerifiesAndATamperedOneDoesNot() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "notes.create", ["title": .string("Kept"), "markdown": .string("In the backup")])
    try await runtime.store.putAttachment(Data("picture".utf8), id: "pic")
    let name = try #require((await call(runtime, "storage.snapshotNow")).result?["name"]?.stringValue)
    let good = try #require((await call(runtime, "storage.verifySnapshot", ["name": .string(name)])).result)
    #expect(good["ok"] == .bool(true) && good["databaseOK"] == .bool(true))
    #expect((good["records"]?.doubleValue ?? 0) >= 1 && good["attachments"] == .number(1))

    // One record's body changed on disk, and one attachment: both found.
    let folder = Snapshots.folder(dir).appendingPathComponent(name)
    var db: OpaquePointer?
    #expect(sqlite3_open(folder.appendingPathComponent("lima.db").path, &db) == SQLITE_OK)
    #expect(sqlite3_exec(db, "UPDATE records SET body = X'00112233445566778899AABBCCDDEEFF00112233445566778899' WHERE rowid = (SELECT MIN(rowid) FROM records)", nil, nil, nil) == SQLITE_OK)
    sqlite3_close(db)
    let picture = try #require(try FileManager.default.contentsOfDirectory(atPath: folder.appendingPathComponent("blobs/cas").path).first)
    try Data("not sealed".utf8).write(to: folder.appendingPathComponent("blobs/cas/\(picture)"))
    let bad = try #require((await call(runtime, "storage.verifySnapshot", ["name": .string(name)])).result)
    #expect(bad["ok"] == .bool(false))
    #expect(bad["unreadableRecords"] == .number(1) && bad["unreadableAttachments"] == .number(1))

    #expect(await call(runtime, "storage.verifySnapshot", ["name": .string("lima-../../x")]).error != nil)
    #expect(await call(runtime, "storage.verifySnapshot", ["name": .string(name)], origin: .mcp).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func eachKindOfDataIsCountedAndDeletedOnItsOwn() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "notes.create", ["title": .string("One"), "markdown": .string("a")])
    _ = await call(runtime, "notes.create", ["title": .string("Two"), "markdown": .string("b")])
    _ = await call(runtime, "automation.save", ["automation": .object(["id": .string("a1"), "title": .string("Tidy"), "trigger": .object(["kind": .string("command")]),
        "steps": .array([.object(["id": .string("s"), "type": .string("cleanup")])]), "createdAt": .number(0), "updatedAt": .number(0)])])
    _ = await call(runtime, "automation.recordRun", ["id": .string("a1"), "run": .object(["at": .number(1), "ok": .bool(true), "stepsDone": .number(1), "trigger": .string("command")])])
    let counts = { () async throws -> [String: Double] in
        let rows = try #require((await call(runtime, "data.categories")).result?.arrayValue)
        return Dictionary(uniqueKeysWithValues: rows.map { ($0["id"]!.stringValue!, $0["count"]?.doubleValue ?? -1) })
    }
    var seen = try await counts()
    #expect(seen["notes"] == 2 && seen["automationRuns"] == 1)
    #expect(Set(seen.keys) == ["notes", "timeline", "clipboard", "automationRuns", "mcpActivity"])

    // Run history goes; the automation stays.
    #expect(await call(runtime, "data.deleteCategory", ["category": .string("automationRuns")]).error == nil)
    seen = try await counts()
    #expect(seen["automationRuns"] == 0 && seen["notes"] == 2)
    #expect(try (await call(runtime, "automation.list")).result!.decode(as: [Automation].self).count == 1)

    // Notes go, after a backup that restores them.
    let deleted = try #require((await call(runtime, "data.deleteCategory", ["category": .string("notes")])).result)
    #expect(deleted["deleted"] == .number(2))
    let backup = try #require(deleted["backup"]?.stringValue)
    #expect(Snapshots.list(dir).contains { $0.lastPathComponent == backup })
    #expect(try await counts()["notes"] == 0)

    #expect(await call(runtime, "data.deleteCategory", ["category": .string("everything")]).error?.code == .badRequest)
    #expect(await call(runtime, "data.deleteCategory", ["category": .string("clipboard")], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "data.categories", origin: .mcp).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func exportKeepsNotebookFoldersAndAddsAutomationsAndAReadme() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let image = UUID().uuidString
    try await runtime.store.putAttachment(Data([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0]), id: image)
    let deep = try #require((await call(runtime, "notes.create", ["title": .string("Brief"), "markdown": .string("![x](lima-attachment:\(image))")])).result?["id"]?.stringValue)
    _ = await call(runtime, "notes.create", ["title": .string("Loose"), "markdown": .string("top level")])
    _ = await call(runtime, "automation.save", ["automation": .object(["id": .string("a1"), "title": .string("Wrap up"), "trigger": .object(["kind": .string("command")]),
        "steps": .array([.object(["id": .string("s"), "type": .string("clearAll")])]), "createdAt": .number(0), "updatedAt": .number(0)])])
    _ = await call(runtime, "automation.recordRun", ["id": .string("a1"), "run": .object(["at": .number(1), "ok": .bool(true), "stepsDone": .number(1), "trigger": .string("command")])])
    let out = dir.appendingPathComponent("export")
    let result = try #require((await call(runtime, "data.export", ["path": .string(out.path), "reveal": .bool(false),
        "folders": .object([deep: .string("Notes/Work/Clients")])])).result)
    #expect(result["notes"] == .number(2) && result["automations"] == .number(1))
    let note = try String(contentsOf: out.appendingPathComponent("Notes/Work/Clients/Brief.md"), encoding: .utf8)
    #expect(note.contains("](../../images/\(image).png)"), "images are linked from the note's own folder")
    #expect(FileManager.default.fileExists(atPath: out.appendingPathComponent("Notes/images/\(image).png").path))
    #expect(FileManager.default.fileExists(atPath: out.appendingPathComponent("Notes/Loose.md").path))
    let automations = try String(contentsOf: out.appendingPathComponent("automations.json"), encoding: .utf8)
    #expect(automations.contains("Wrap up") && !automations.contains("\"runs\""))
    let readme = try String(contentsOf: out.appendingPathComponent("README.txt"), encoding: .utf8)
    #expect(readme.contains("2 notes") && readme.contains("1 automation"))
    #expect(Runtime.exportName("../secret") == "..-secret" || !Runtime.exportName("../secret").contains("/"))
    #expect(Runtime.exportName("") == "Untitled")
}

@Test(.timeLimit(.minutes(1))) func incrementalBackupsVerifyAndRestoreAsAWholeStore() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let storeDir = dir.appendingPathComponent("store")
    let key = FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!))
    var second = ""
    do {
        let store = try EncryptedStore(directory: storeDir, keyProvider: key)
        try await store.put("first", collection: "t", id: "a")
        try await store.putAttachment(Data("image".utf8), id: "pic")
        let first = try #require(try await Snapshots.take(store: store, data: dir, force: true))
        #expect(SnapshotChain.isFull(first))
        try await store.put("second", collection: "t", id: "b")
        try await store.putAttachment(Data("image".utf8), id: "copy")
        let next = try #require(try await Snapshots.take(store: store, data: dir, force: true))
        #expect(SnapshotChain.isIncremental(next), "the second backup only holds what changed")
        #expect(!FileManager.default.fileExists(atPath: next.appendingPathComponent("blobs/cas").path), "an identical picture adds no file")
        second = next.lastPathComponent
        try await store.put("later", collection: "t", id: "c")
    }
    try Snapshots.scheduleRestore(second, data: dir)
    Snapshots.applyPendingRestore(data: dir)
    let restored = try EncryptedStore(directory: storeDir, keyProvider: key)
    #expect(try await restored.get(String.self, collection: "t", id: "a") == "first")
    #expect(try await restored.get(String.self, collection: "t", id: "b") == "second")
    #expect(try await restored.get(String.self, collection: "t", id: "c") == nil)
    #expect(try await restored.attachment(id: "copy") == Data("image".utf8))
    let check = try restored.verify(database: storeDir.appendingPathComponent("lima.db"), attachments: storeDir.appendingPathComponent("blobs"))
    #expect(check.ok && check.records == 2)
}

@Test(.timeLimit(.minutes(1))) func verifyingAnIncrementalBackupRebuildsIt() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "notes.create", ["title": .string("One"), "markdown": .string("a")])
    _ = try #require((await call(runtime, "storage.snapshotNow")).result?["name"]?.stringValue)
    _ = await call(runtime, "notes.create", ["title": .string("Two"), "markdown": .string("b")])
    let name = try #require((await call(runtime, "storage.snapshotNow")).result?["name"]?.stringValue)
    let good = try #require((await call(runtime, "storage.verifySnapshot", ["name": .string(name)])).result)
    #expect(good["ok"] == .bool(true) && good["incremental"] == .bool(true))
    // Damage a changed record inside the increment: found.
    let delta = Snapshots.folder(dir).appendingPathComponent(name).appendingPathComponent("delta.db")
    var db: OpaquePointer?
    #expect(sqlite3_open(delta.path, &db) == SQLITE_OK)
    #expect(sqlite3_exec(db, "UPDATE records SET body = X'00112233445566778899AABBCCDDEEFF00112233445566778899' WHERE rowid = (SELECT MIN(rowid) FROM records)", nil, nil, nil) == SQLITE_OK)
    sqlite3_close(db)
    let bad = try #require((await call(runtime, "storage.verifySnapshot", ["name": .string(name)])).result)
    #expect(bad["ok"] == .bool(false) && bad["unreadableRecords"] == .number(1))
    let listed = try #require((await call(runtime, "storage.snapshots")).result?.arrayValue)
    #expect(listed.first?["incremental"] == .bool(true))
}
