import Foundation
import Testing
@testable import LimaContext
@testable import LimaNotes
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

/// Storage writes that fail (a full or failing disk) leave every change
/// all-or-nothing: what the Notebook shows is what's on disk, Undo still
/// matches, and the runtime keeps answering.
private func paths(_ dir: URL) -> RuntimePaths {
    RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path)
}

@Test(.timeLimit(.minutes(1))) func aFailedNoteWriteChangesNothingAndUndoStillMatches() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let note = try await runtime.notes.create(title: "Draft", kind: .classic, markdown: "first")
    try await runtime.notes.apply([.setMarkdown("second")], to: note.id, author: EditAuthor(label: "user"))

    await runtime.store.failNextWrites(1)
    let failed = await call(runtime, "notes.apply", ["id": .string(note.id), "edits": try JSONValue.from([NoteEdit.setMarkdown("lost")])])
    #expect(failed.error != nil, "the failure reaches the editor")
    let shown = try await runtime.notes.get(note.id)
    #expect(shown.markdown == "second" && shown.revision == 1, "the Notebook shows what's on disk")

    // Undo goes back to "first", the last saved change, not to the failed one.
    let undone = try await runtime.notes.undo(note.id, author: EditAuthor(label: "user"))
    #expect(undone.markdown == "first")

    // A create and a delete that fail leave nothing half done.
    await runtime.store.failNextWrites(1)
    #expect(await call(runtime, "notes.create", ["title": .string("Never")]).error != nil)
    #expect(await runtime.notes.all().count == 1)
    await runtime.store.failNextWrites(1)
    await #expect(throws: (any Error).self) { try await runtime.notes.delete(note.id) }
    #expect(try await runtime.notes.get(note.id).markdown == "first", "a note whose delete failed is still there")

    // The runtime keeps answering, and a fresh read from disk agrees.
    #expect(await call(runtime, "notes.list").result?.arrayValue?.count == 1)
    let reopened = try await Runtime.open(paths: paths(dir))
    #expect(try await reopened.notes.get(note.id).markdown == "first")
    #expect(await reopened.notes.all().count == 1)
}

@Test(.timeLimit(.minutes(1))) func aTransactionThatFailsHalfwayRollsBack() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    for index in 0..<5 {
        let event = ActivityEvent(kind: .browser, title: "Page \(index)")
        try await runtime.store.put(event, collection: LegacyActivity.eventsCollection, id: event.id)
    }
    // The third of five deletes fails: none of them happen.
    let store = runtime.store
    await #expect(throws: (any Error).self) {
        try await store.transaction { store in
            let ids = try store.info(collection: LegacyActivity.eventsCollection).map(\.id)
            for (index, id) in ids.enumerated() {
                if index == 2 { store.failNextWrites(1) }
                try store.delete(collection: LegacyActivity.eventsCollection, id: id)
            }
        }
    }
    #expect(try await runtime.store.count(collection: LegacyActivity.eventsCollection) == 5)
    #expect(await call(runtime, "legacy.status").result?["activity"]?["events"]?.intValue == 5)
}

@Test(.timeLimit(.minutes(1))) func aFailedRewindRecordKeepsTheTimelineReadable() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let now = Date().timeIntervalSince1970 * 1000
    let entry: (String) -> JSONValue = { id in .object(["id": .string(id), "url": .string("https://\(id).example/"), "title": .string(id), "at": .number(now), "reason": .string("clear")]) }
    #expect(await call(runtime, "browsing.record", ["entries": .array([entry("kept")])]).error == nil)
    await runtime.store.failNextWrites(1)
    #expect(await call(runtime, "browsing.record", ["entries": .array([entry("failed")])]).error != nil, "the browser hears about it and can retry")
    #expect(await call(runtime, "browsing.record", ["entries": .array([entry("retried")])]).error == nil)
    let urls = (await call(runtime, "browsing.list", ["limit": .number(10)]).result?.arrayValue ?? []).compactMap { $0["url"]?.stringValue }
    #expect(urls.contains("https://kept.example/") && urls.contains("https://retried.example/"))
}

@Test(.timeLimit(.minutes(1))) func aRecordSealedWithAnotherKeyNeverStopsTheRuntimeOpening() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let first = try await Runtime.open(paths: paths(dir))
    let note = try await first.notes.create(title: "Survivor", kind: .classic, markdown: "kept")
    let other = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("other-key")))
    try await other.put(["id": "x"], collection: "notes", id: "foreign")
    try await other.put(["id": "x"], collection: BrowsingTimeline.collection, id: "foreign")
    try await other.put(["a": 1], collection: "settings", id: "search.selections")
    let reopened = try await Runtime.open(paths: paths(dir))
    #expect(try await reopened.notes.get(note.id).markdown == "kept")
    #expect(await reopened.notes.unreadableIDs == ["foreign"])
    #expect(try await reopened.store.count(collection: "notes") == 2, "the unreadable note is left as it was")
    #expect(await call(reopened, "browsing.list", ["limit": .number(5)]).error == nil)
}
