import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

@Test(.timeLimit(.minutes(1))) func shortcutsSaveAndFindNotesButNothingElse() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let saved = await call(runtime, "shortcuts.run", ["action": .string("newNote"), "text": .string("Pick up oat milk\nand lemons")], origin: .shortcuts)
    #expect(saved.result?["title"] == .string("Pick up oat milk"), "\(String(describing: saved.error))")
    try await Task.sleep(for: .milliseconds(100))
    let found = await call(runtime, "shortcuts.run", ["action": .string("searchNotes"), "query": .string("lemons")], origin: .shortcuts)
    #expect(found.result?["notes"]?.arrayValue?.first?["title"] == .string("Pick up oat milk"), "\(String(describing: found.result))")

    // Window actions say Lima has to be open (the helper then opens it).
    let cleanup = await call(runtime, "shortcuts.run", ["action": .string("cleanup")], origin: .shortcuts)
    #expect(cleanup.error?.message.hasPrefix("noWindow") == true)
    // Unknown actions, and every other method, are refused.
    #expect(await call(runtime, "shortcuts.run", ["action": .string("deleteEverything")], origin: .shortcuts).error?.code == .badRequest)
    #expect(await call(runtime, "notes.list", [:], origin: .shortcuts).error?.code == .notAuthorized)
    #expect(await call(runtime, "clipboard.list", [:], origin: .shortcuts).error?.code == .notAuthorized)
    // Connected apps can't use Shortcuts actions.
    #expect(await call(runtime, "shortcuts.run", ["action": .string("newNote"), "text": .string("x")], origin: .mcp).error?.code == .notAuthorized)
}
