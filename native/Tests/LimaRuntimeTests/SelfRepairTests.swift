import Foundation
import LimaProtocol
import SQLite3
import Testing
@testable import LimaRuntime
@testable import LimaSearch
@testable import LimaStorage

// MARK: Self-repair at launch (F3), with corrupted fixtures

private func paths(_ dir: URL) -> RuntimePaths {
    RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path)
}

private func keyProvider() -> FileKeyProvider {
    FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] ?? ""))
}

/// A store with three records and a backup of it, closed again.
private func storeWithBackup(_ dir: URL) async throws {
    _ = TestEnvironment.base
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: keyProvider())
    for id in ["a", "b", "c"] { try await store.put("value \(id)", collection: "fixture", id: id) }
    try await Snapshots.take(store: store, data: dir, force: true, full: true)
    try await store.checkpoint()
}

private func corrupt(_ file: URL, at offset: Int, count: Int) throws {
    let handle = try FileHandle(forUpdating: file)
    try handle.seek(toOffset: UInt64(offset))
    try handle.write(contentsOf: Data((0..<count).map { UInt8(($0 * 37 + 11) & 0xFF) }))
    try handle.close()
}

@Test(arguments: [("header", 0), ("pages", 4096)])
func aDamagedStoreIsReplacedByItsNewestWholeBackup(fixture: String, offset: Int) async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    try await storeWithBackup(dir)
    let database = dir.appendingPathComponent("store/lima.db")
    for suffix in ["-wal", "-shm"] { try? FileManager.default.removeItem(atPath: database.path + suffix) }
    let size = (try FileManager.default.attributesOfItem(atPath: database.path)[.size] as? Int) ?? 0
    try corrupt(database, at: offset, count: min(4096, max(100, size - offset)))
    guard case .damaged = EncryptedStore.quickCheck(database) else {
        Issue.record("the \(fixture) fixture should read as damaged: \(EncryptedStore.quickCheck(database))")
        return
    }

    let note = try #require(StoreRepair.run(data: dir))
    #expect(note.part == "store" && note.detail.contains("restored it from the backup"))
    #expect(EncryptedStore.quickCheck(database) == .ok)
    // The damaged copy is kept, never deleted.
    let kept = try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("damaged").path)
    #expect(kept.count == 1)
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: keyProvider())
    #expect(try await store.get(String.self, collection: "fixture", id: "b") == "value b")
    // Diagnostics says so.
    let check = RepairLog.check(dir)
    #expect(check.state == "warn" && check.detail.contains("restored"))
}

@Test func aHealthyStoreIsLeftAlone() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    try await storeWithBackup(dir)
    #expect(StoreRepair.run(data: dir) == nil)
    #expect(RepairLog.list(dir).isEmpty)
    #expect(RepairLog.check(dir).state == "ok")
}

@Test func aDamagedStoreWithNoBackupStartsAgainAndKeepsTheCopy() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir.appendingPathComponent("store"), withIntermediateDirectories: true)
    try Data(repeating: 0x5A, count: 8192).write(to: dir.appendingPathComponent("store/lima.db"))
    let note = try #require(StoreRepair.run(data: dir))
    #expect(note.detail.contains("no backup"))
    #expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent("store/lima.db").path))
    // The runtime opens with a new, empty store.
    let runtime = try await Runtime.open(paths: paths(dir))
    #expect(await runtime.notes.all().isEmpty)
}

@Test(.timeLimit(.minutes(1))) func aSearchIndexThatNoLongerMatchesTheNotesIsRebuilt() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    runtime.search.index.semantic = nil
    let first = try await runtime.notes.create(title: "Aardvark burrows", kind: .classic, markdown: "termites at dusk")
    _ = try await runtime.notes.create(title: "Pangolin scales", kind: .classic, markdown: "keratin armour")
    try await Task.sleep(for: .milliseconds(50))
    #expect(await runtime.repairSearchIndex() == nil, "a whole index isn't touched")

    // Damage: one note's rows go from the word table, another note drops out.
    runtime.search.index.withDatabase { db, _ in
        _ = sqlite3_exec(db, "DELETE FROM docs WHERE rowid IN (SELECT rowid FROM docs LIMIT 1)", nil, nil, nil)
    }
    runtime.search.index.remove(source: "note", id: first.id)
    #expect(!runtime.search.index.health().ok || !runtime.search.index.keys(source: "note").contains("note:\(first.id)"))

    let repaired = try #require(await runtime.repairSearchIndex())
    #expect(repaired.contains("rebuilt"))
    #expect(runtime.search.index.health().ok)
    let found = await runtime.search.search("termites", source: "note").results.map(\.key)
    #expect(found.contains("note:\(first.id)"))
    // The runtime method notes it for Diagnostics.
    runtime.search.index.remove(source: "note", id: first.id)
    let response = await call(runtime, "support.checkIndex")
    #expect(response.result?["repaired"] == .bool(true))
    #expect(RepairLog.list(dir).contains { $0.part == "searchIndex" })
}

@Test(.timeLimit(.minutes(1))) func aKilledWriteFoundAtLaunchIsNotedInDiagnostics() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    do {
        _ = TestEnvironment.base
        let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: keyProvider())
        try await store.put("x", collection: "fixture", id: "a")
    }
    let blobs = dir.appendingPathComponent("store/blobs")
    #expect(throws: JournaledFile.Crash.self) {
        try JournaledFile.write(Data("x".utf8), to: blobs.appendingPathComponent("cas/zzz"), journal: blobs.appendingPathComponent(".lima-journal"), crashAfter: .dataSynced)
    }
    let runtime = try await Runtime.open(paths: paths(dir))
    #expect(RepairLog.list(dir).contains { $0.part == "journal" })
    let rows = await call(runtime, "support.diagnostics").result?.arrayValue ?? []
    #expect(rows.contains { $0["id"]?.stringValue == "selfRepair" && $0["state"]?.stringValue == "warn" })
}

@Test(.timeLimit(.minutes(1))) func theBrowserReportsSessionRepairsAndAppsCannot() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let ok = await call(runtime, "support.repairNote", ["part": .string("session"), "detail": .string("Restored from recovery.jsonlz4")])
    #expect(ok.error == nil)
    let refused = await call(runtime, "support.repairNote", ["part": .string("session"), "detail": .string("x")], origin: .mcp)
    #expect(refused.error != nil)
    let listed = await call(runtime, "support.repairs").result?.arrayValue ?? []
    #expect(listed.contains { $0["detail"]?.stringValue == "Restored from recovery.jsonlz4" })
}

// MARK: Automatic cleanup (F4)

@Test(.timeLimit(.minutes(1))) func cleanupRemovesExpiredRewindOrphansAndUnusedFilesOnly() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let old = Date().addingTimeInterval(-3 * 86_400 * 30).timeIntervalSince1970 * 1000
    // An expired Rewind entry, written as an earlier session left it.
    do {
        _ = TestEnvironment.base
        let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: keyProvider())
        try await store.put(BrowsingEntry(id: "old-1", url: "https://example.com/old", title: "Old", at: old, reason: "closed"),
                            collection: BrowsingTimeline.collection, id: "old-1")
    }
    let runtime = try await Runtime.open(paths: paths(dir))
    // A thumbnail file nothing knows about.
    let thumbs = dir.appendingPathComponent("rewind-thumbnails")
    try FileManager.default.createDirectory(at: thumbs, withIntermediateDirectories: true)
    try Data(repeating: 1, count: 30_000).write(to: thumbs.appendingPathComponent("stray.thumb"))
    // An attachment file no note maps, an hour old.
    let cas = dir.appendingPathComponent("store/blobs/cas")
    let orphan = cas.appendingPathComponent("orphan")
    try Data(repeating: 2, count: 20_000).write(to: orphan)
    let hourAgo = Date().addingTimeInterval(-7200)
    try FileManager.default.setAttributes([.modificationDate: hourAgo], ofItemAtPath: orphan.path)
    // A note with its own picture stays.
    let note = try await runtime.notes.create(title: "Keep", kind: .classic, markdown: "x")
    try await runtime.store.putAttachment(Data(repeating: 3, count: 5_000), id: "\(note.id)-img")
    // A backup cut short.
    let partial = dir.appendingPathComponent("snapshots/.partial-lima-x")
    try FileManager.default.createDirectory(at: partial, withIntermediateDirectories: true)
    try Data(repeating: 4, count: 10_000).write(to: partial.appendingPathComponent("lima.db"))
    try FileManager.default.setAttributes([.modificationDate: hourAgo], ofItemAtPath: partial.path)

    let response = await call(runtime, "data.cleanup", ["browserBytes": .number(1234)])
    let report = try #require(response.result)
    let parts = Dictionary(uniqueKeysWithValues: (report["parts"]?.arrayValue ?? []).compactMap { part in part["id"]?.stringValue.map { ($0, part) } })
    #expect(parts["rewind"]?["count"] == .number(1))
    #expect(parts["thumbnails"]?["count"] == .number(1))
    #expect(parts["attachments"]?["count"] == .number(1))
    #expect(parts["orphans"]?["count"] == .number(1))
    #expect(parts["caches"]?["bytes"] == .number(1234))
    #expect((report["bytes"]?.doubleValue ?? 0) >= 60_000)
    #expect(!FileManager.default.fileExists(atPath: orphan.path))
    #expect(!FileManager.default.fileExists(atPath: partial.path))
    #expect(!FileManager.default.fileExists(atPath: thumbs.appendingPathComponent("stray.thumb").path))
    #expect(try await runtime.store.attachment(id: "\(note.id)-img") != nil, "a note's picture stays")
    #expect(await runtime.notes.all().count == 1)

    // Settings → Data shows the last run and the running total.
    let status = await call(runtime, "data.cleanupStatus").result
    #expect(status?["bytes"] == report["bytes"])
    let again = await call(runtime, "data.cleanup").result
    #expect((again?["total"]?.doubleValue ?? 0) >= (report["bytes"]?.doubleValue ?? 0))
    #expect(await call(runtime, "data.cleanup", origin: .mcp).error != nil, "apps can't run it")
}
