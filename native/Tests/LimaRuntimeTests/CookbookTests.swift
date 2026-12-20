import Foundation
import LimaProtocol
import LimaStorage
import Testing
@testable import LimaRuntime

private func recipe(_ id: String, _ title: String, secret: String = "") -> JSONValue {
    .object([
        "id": .string(id), "title": .string(title), "chapter": .string("Breads"), "drawing": .string("bread"),
        "note": .string(secret),
        "recipe": .object([
            "title": .string(title), "servings": .number(4), "totalMinutes": .number(90),
            "ingredients": .array([.object(["text": .string("500 g bread flour"), "name": .string("bread flour")])]),
            "steps": .array([.object(["text": .string("Knead for 10 minutes."), "minutes": .number(10)])]),
        ]),
    ])
}

@Test(.timeLimit(.minutes(1))) func theCookbookKeepsRecipesEncryptedAndOnlyForLimasPages() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secret = "grandmas-secret-\(UUID().uuidString)"
    let saved = await call(runtime, "cookbook.put", ["recipe": recipe("focaccia", "Focaccia", secret: secret)])
    #expect(saved.error == nil)
    #expect(saved.result?["savedAt"]?.doubleValue != nil)
    #expect(await call(runtime, "cookbook.get", ["id": .string("focaccia")]).result?["note"]?.stringValue == secret)

    // The contents get a summary: no steps, the ingredient names for search.
    let list = await call(runtime, "cookbook.list").result?.arrayValue ?? []
    #expect(list.count == 1)
    #expect(list.first?["recipe"]?["steps"] == nil)
    #expect(list.first?["recipe"]?["ingredientNames"]?.arrayValue == [.string("bread flour")])
    #expect(list.first?["recipe"]?["stepCount"]?.doubleValue == 1)

    // Nothing on disk holds the text.
    for file in FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)?.compactMap({ $0 as? URL }) ?? [] {
        if let data = try? Data(contentsOf: file) { #expect(data.range(of: Data(secret.utf8)) == nil, "\(file.lastPathComponent)") }
    }
    // Connected apps can't read or change it.
    for method in ["cookbook.list", "cookbook.get", "cookbook.put", "cookbook.delete"] {
        #expect(await call(runtime, method, ["id": .string("focaccia"), "recipe": recipe("x", "X")], origin: .mcp).error != nil)
    }
    // Bad ids and records without a recipe are refused.
    for bad in ["", "a/b", String(repeating: "k", count: 81)] {
        #expect(await call(runtime, "cookbook.put", ["recipe": recipe(bad, "Bad")]).error != nil)
    }
    #expect(await call(runtime, "cookbook.put", ["recipe": .object(["id": .string("nope"), "title": .string("No recipe")])]).error != nil)

    // Deleting returns the recipe, so Undo can put it back as it was.
    let removed = await call(runtime, "cookbook.delete", ["id": .string("focaccia")]).result
    #expect(removed?["note"]?.stringValue == secret)
    #expect(await call(runtime, "cookbook.get", ["id": .string("focaccia")]).result == .null)
    #expect(await call(runtime, "cookbook.put", ["recipe": removed ?? .null]).error == nil)
    #expect(await call(runtime, "cookbook.get", ["id": .string("focaccia")]).result?["savedAt"] == removed?["savedAt"], "Undo keeps when it was saved")
}

@Test func aRecipeTooLargeToKeepIsRefused() async throws {
    var big = recipe("big", "Big").objectValue!
    big["photo"] = .string(String(repeating: "x", count: Cookbook.recordLimit))
    #expect(throws: BridgeError.self) { try Cookbook.validated(.object(big)) }
}

@Test func cookbookRecipesSyncBetweenMacsAndADeletionStaysDeleted() async throws {
    let root = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let drive = root.appendingPathComponent("CloudDocs")
    try FileManager.default.createDirectory(at: drive, withIntermediateDirectories: true)
    let folder = drive.appendingPathComponent("Lima Notebook Sync")
    func mac(_ name: String) throws -> (store: EncryptedStore, pairing: NotebookSync, sync: RecordSync) {
        let dir = root.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
        let pairing = NotebookSync(store: store, folder: folder, journal: dir.appendingPathComponent("journal"), relay: TestRelays.relay(for: folder))
        return (store, pairing, RecordSync(store: store, pairing: pairing, journal: dir.appendingPathComponent("journal")))
    }
    let a = try mac("a"), b = try mac("b")
    let code = try await a.pairing.pair(code: nil)
    _ = try await b.pairing.pair(code: code)
    let bookA = Cookbook(store: a.store), bookB = Cookbook(store: b.store)

    try await bookA.put(recipe("pie", "Sour cherry pie"))
    #expect(try await a.sync.publish(kind: "cookbook", items: try await bookA.syncRecords()) == 1)
    let (changes, token) = try await b.sync.pull()
    #expect(changes.map(\.k) == ["cookbook"])
    _ = try await b.sync.acknowledge(token, learning: nil, cookbook: bookB)
    #expect(await b.sync.cookbookAdopted == 1)
    #expect(try await bookB.get("pie")?["title"]?.stringValue == "Sour cherry pie")
    // What B just took in isn't sent back.
    #expect(try await b.sync.publish(kind: "cookbook", items: try await bookB.syncRecords()) == 0)

    // Deleted on B: gone on A too, and an older copy doesn't bring it back.
    _ = try await bookB.delete("pie")
    #expect(try await b.sync.publish(kind: "cookbook", items: try await bookB.syncRecords()) == 1)
    let (gone, again) = try await a.sync.pull()
    #expect(gone.first?.v == nil)
    _ = try await a.sync.acknowledge(again, learning: nil, cookbook: bookA)
    #expect(try await bookA.get("pie") == nil)
    #expect(try await a.sync.publish(kind: "cookbook", items: try await bookA.syncRecords()) == 0)

    // Cookbook sync off on a Mac: it takes nothing in.
    try await bookA.put(recipe("bread", "Bread"))
    _ = try await a.sync.publish(kind: "cookbook", items: try await bookA.syncRecords())
    try await b.sync.setKind("cookbook", on: false)
    let (_, off) = try await b.sync.pull()
    _ = try await b.sync.acknowledge(off, learning: nil, cookbook: bookB)
    #expect(try await bookB.get("bread") == nil)
}
