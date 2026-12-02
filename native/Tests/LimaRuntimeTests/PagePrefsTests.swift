import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime
@testable import LimaStorage

@Test(.timeLimit(.minutes(1))) func pageSettingsAreSavedEncryptedAndOnlyForPages() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secret = "unsent-\(UUID().uuidString)"
    _ = await call(runtime, "pages.setPref", ["key": .string("companion.draft"), "value": .string(secret)])
    #expect(await call(runtime, "pages.prefs").result?["companion.draft"]?.stringValue == secret)
    #expect(try await PagePrefs(store: runtime.store).get("companion.draft") == secret)

    // Nothing on disk holds the text.
    for file in FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)?.compactMap({ $0 as? URL }) ?? [] {
        if let data = try? Data(contentsOf: file) { #expect(data.range(of: Data(secret.utf8)) == nil, "\(file.lastPathComponent)") }
    }
    for method in ["pages.prefs", "pages.pref", "pages.setPref", "pages.takePref"] {
        let params: [String: JSONValue] = ["key": .string("companion.draft"), "value": .string("x")]
        #expect(await call(runtime, method, params, origin: .mcp).error != nil)
        let agent = CallContext(client: nil, origin: .mcp, session: UUID().uuidString)
        #expect(await runtime.handle(BridgeRequest(id: "t", method: method, params: .object(params)), context: agent).error != nil)
    }
    for key in ["", "a\u{0}b", String(repeating: "k", count: 301)] {
        #expect(await call(runtime, "pages.setPref", ["key": .string(key), "value": .string("x")]).error != nil)
    }
    // Empty text leaves nothing behind.
    _ = await call(runtime, "pages.setPref", ["key": .string("companion.draft"), "value": .string("")])
    #expect(try await runtime.store.count(collection: PagePrefs.collection) == 0)
}

@Test(.timeLimit(.minutes(1))) func draftsOfDeletedChatsGo() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    // A conversation Lima 5 saved: its draft is kept with it.
    let chat = UUID().uuidString
    try await runtime.store.put(JSONValue.object(["id": .string(chat)]), collection: LegacyConversationExport.collection, id: chat)
    let prefs = PagePrefs(store: runtime.store)
    let gone = UUID().uuidString
    for key in ["draft.\(chat)", "draft.\(gone)", "insert.\(gone)", "draft.companion"] { try await prefs.set(key, "text") }
    let saved = await call(runtime, "pages.prefs").result
    #expect(saved?["draft.\(chat)"]?.stringValue == "text" && saved?["draft.companion"]?.stringValue == "text")
    #expect(Set(try await runtime.store.info(collection: PagePrefs.collection).map(\.id)) == ["draft.\(chat)", "draft.companion"])
}

@Test(.timeLimit(.minutes(1))) func textLeftForAChatIsTakenOnce() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let prefs = PagePrefs(store: runtime.store)
    for round in 0..<20 {
        try await prefs.set("insert.x", "file-\(round)")
        let taken = try await withThrowingTaskGroup(of: String?.self) { group in
            for _ in 0..<8 { group.addTask { try await prefs.take("insert.x") } }
            return try await group.reduce(into: [String]()) { if let value = $1 { $0.append(value) } }
        }
        #expect(taken == ["file-\(round)"])
    }
}

@Test(.timeLimit(.minutes(1))) func onlyTheNewestSettingsAreKept() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let prefs = PagePrefs(store: runtime.store)
    for number in 0..<(PagePrefs.limit + 5) { try await prefs.set("block.\(number)", "1") }
    #expect(try await runtime.store.count(collection: PagePrefs.collection) == PagePrefs.limit)
    #expect(try await prefs.get("block.\(PagePrefs.limit + 4)") == "1")
    #expect(try await prefs.get("block.0") == nil)
}
