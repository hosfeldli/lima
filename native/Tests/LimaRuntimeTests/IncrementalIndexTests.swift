import Foundation
import Testing
@testable import LimaNotes
@testable import LimaRuntime

/// The search index follows each note as it changes: one document is
/// replaced or removed, never the whole index rebuilt.
@Test(.timeLimit(.minutes(1))) func theSearchIndexUpdatesOneNoteAtATime() async throws {
    let (runtime, dir) = try await openRuntime()
    // Words only: by meaning, "quagga" would still (rightly) find a zebra.
    runtime.search.index.semantic = nil
    defer { try? FileManager.default.removeItem(at: dir) }
    let keys: @Sendable (String) async -> [String] = { query in await runtime.search.search(query, source: "note").results.map(\.key) }
    let note = try await runtime.notes.create(title: "Zebra crossing", kind: .classic, markdown: "quagga")
    let key = "note:\(note.id)"
    try await Task.sleep(for: .milliseconds(50))
    #expect(await keys("quagga").contains(key))
    try await runtime.notes.apply([.setMarkdown("okapi")], to: note.id, author: EditAuthor(label: "user"))
    try await Task.sleep(for: .milliseconds(50))
    #expect(await keys("okapi").contains(key))
    #expect(await !keys("quagga").contains(key), "the old text is gone from the index")
    try await runtime.notes.delete(note.id)
    try await Task.sleep(for: .milliseconds(50))
    #expect(await !keys("okapi").contains(key))
}
