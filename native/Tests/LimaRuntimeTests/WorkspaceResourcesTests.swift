import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime
@testable import LimaStorage

private func notes(_ runtime: Runtime, _ workspace: String) async -> Set<String> {
    Set(await runtime.resources.list(workspace: workspace, kind: .note).map(\.reference))
}

private func make(_ runtime: Runtime, _ name: String) async throws -> String {
    try #require(await call(runtime, "workspace.create", ["name": .string(name)]).result?["id"]?.stringValue)
}

private func agent(_ id: String) -> CallContext { CallContext(client: nil, origin: .mcp, workspaceID: id) }

@Test func onlyNoteAddressesNameANote() {
    #expect(WorkspaceResources.noteID("about:lima?note=abc") == "abc")
    #expect(WorkspaceResources.noteID("about:lima?note=abc#heading") == "abc")
    #expect(WorkspaceResources.noteID("about:lima?note=abc&from=chat") == "abc")
    for other in ["about:lima?view=notes", "about:lima?note=", "https://example.com/?note=abc", "about:lima?chat=abc"] {
        #expect(WorkspaceResources.noteID(other) == nil)
    }
}

@Test(.timeLimit(.minutes(1))) func aNoteStaysLinkedWhenItsTabCloses() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let first = try await make(runtime, "First")
    let second = try await make(runtime, "Second")
    let made = await call(runtime, "workspace.note", ["id": .string(first), "title": .string("Plan"), "markdown": .string("One copy")])
    let note = try #require(made.result?["note"]?.stringValue)
    #expect(await notes(runtime, first) == [note])

    _ = await call(runtime, "workspace.closeTab", ["id": .string(first), "url": .string("about:lima?note=\(note)")])
    #expect(try await runtime.workspaces.get(first).tabs.isEmpty)
    #expect(await notes(runtime, first) == [note])

    // One note, two workspaces; linking again makes no second record.
    for _ in 0..<2 {
        let linked = await call(runtime, "workspace.linkResource", ["id": .string(second), "kind": .string("note"), "reference": .string(note)])
        #expect(linked.error == nil)
    }
    #expect(await runtime.resources.list(reference: note).count == 2)
    #expect(await runtime.notes.all().count == 1)
    let byNote = await call(runtime, "notes.workspaces").result?[note]?.arrayValue?.compactMap(\.stringValue)
    #expect(Set(byNote ?? []) == [first, second])
}

@Test(.timeLimit(.minutes(1))) func anUnlinkedNoteStaysUnlinked() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try await make(runtime, "Unlink")
    let note = try #require(await call(runtime, "workspace.note", ["id": .string(id), "markdown": .string("x")]).result?["note"]?.stringValue)
    _ = await call(runtime, "workspace.unlinkResource", ["id": .string(id), "kind": .string("note"), "reference": .string(note)])
    #expect(await notes(runtime, id).isEmpty)

    // Its tab is still there: neither a later save nor a restart links it again.
    _ = await call(runtime, "workspace.rename", ["id": .string(id), "name": .string("Renamed")])
    #expect(await notes(runtime, id).isEmpty)
    let restarted = try await WorkspaceResources(store: runtime.store)
    await restarted.migrate(await runtime.workspaces.list())
    #expect(await restarted.list(workspace: id).isEmpty)
}

@Test(.timeLimit(.minutes(1))) func earlierWorkspacesAreLinkedOnceAndNeverRewritten() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try await make(runtime, "Earlier")
    let note = try await runtime.notes.create(title: "Old", kind: .classic)
    // As an earlier version saved it: a note tab, and no links or marker.
    var old = try await runtime.workspaces.get(id)
    old.tabs = [.init(url: "about:lima?note=\(note.id)", title: "Old")]
    try await runtime.store.put(old, collection: WorkspaceService.collection, id: id)
    try await runtime.store.delete(collection: "settings", id: "resources.migratedWorkspaces")
    let before = try await runtime.store.info(collection: WorkspaceService.collection)

    let resources = try await WorkspaceResources(store: runtime.store)
    await resources.migrate([old])
    #expect(await resources.list(workspace: id).map(\.reference) == [note.id])
    #expect(await resources.list(workspace: id).first?.source == .migration)
    #expect(try await runtime.store.info(collection: WorkspaceService.collection) == before)

    try await resources.unlink(workspace: id, kind: .note, reference: note.id)
    await resources.migrate([old])
    #expect(await resources.list(workspace: id).isEmpty)
}

@Test(.timeLimit(.minutes(1))) func deletingKeepsWhatItShould() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let gone = try await make(runtime, "Gone")
    let kept = try await make(runtime, "Kept")
    let note = try #require(await call(runtime, "workspace.note", ["id": .string(gone), "markdown": .string("keep me")]).result?["note"]?.stringValue)
    _ = await call(runtime, "workspace.linkResource", ["id": .string(kept), "kind": .string("note"), "reference": .string(note)])

    // Deleting a workspace removes its links, on disk too, and never its notes.
    _ = try await runtime.workspaces.beginRemoval(gone)
    try await runtime.workspaces.commitRemoval([gone])
    #expect(try await runtime.notes.get(note).markdown == "keep me")
    #expect(await runtime.resources.list(reference: note).map(\.workspaceID) == [kept])
    #expect(try await runtime.store.all(ResourceAssociation.self, collection: WorkspaceResources.collection).map(\.workspaceID) == [kept])

    // Permanently deleting the note removes the rest.
    try await runtime.notes.delete(note)
    for _ in 0..<100 where await !runtime.resources.list(reference: note).isEmpty { try await Task.sleep(for: .milliseconds(20)) }
    #expect(await runtime.resources.list(reference: note).isEmpty)
}

@Test(.timeLimit(.minutes(1))) func agentsLinkOnlyToTheirOwnWorkspace() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let mine = try await make(runtime, "Mine")
    let other = try await make(runtime, "Other")
    let note = try await runtime.notes.create(title: "Note", kind: .classic)
    func ask(_ method: String, _ id: String, kind: String = "note", reference: String? = nil) async -> BridgeResponse {
        await runtime.handle(BridgeRequest(id: "t", method: method, params: .object([
            "id": .string(id), "kind": .string(kind), "reference": .string(reference ?? note.id), "pinned": .bool(true),
        ])), context: agent(mine))
    }
    #expect(await ask("workspace.linkResource", other).error != nil)
    #expect(await ask("workspace.resources", other).error != nil)
    #expect(await ask("workspace.linkResource", mine).error == nil)
    #expect(await runtime.resources.list(workspace: mine).first?.source == .agent)
    #expect(await ask("workspace.linkResource", mine, reference: "missing").error != nil)
    for address in ["file:///etc/passwd", "about:config", "https://user:secret@example.com/"] {
        #expect(await ask("workspace.linkResource", mine, kind: "page", reference: address).error != nil)
    }
    for method in ["workspace.unlinkResource", "workspace.pinResource", "notes.workspaces"] { #expect(await ask(method, mine).error != nil) }
    #expect(await notes(runtime, mine) == [note.id])
    // Other AI tools have no links of their own.
    #expect(await call(runtime, "workspace.resources", ["id": .string(mine)], origin: .mcp).error != nil)
}

@Test(.timeLimit(.minutes(1))) func workspacesMadeTogetherAreAllRemembered() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let ids = (0..<40).map { "workspace-\($0)" }
    try await withThrowingTaskGroup(of: Void.self) { group in
        for id in ids { group.addTask { try await runtime.resources.startedFresh(id) } }
        try await group.waitForAll()
    }
    let saved = try await runtime.store.get([String].self, collection: "settings", id: "resources.migratedWorkspaces") ?? []
    #expect(Set(ids).isSubset(of: saved))
}

@Test(.timeLimit(.minutes(1))) func aFailedLinkIsTriedAgainWithoutStoppingLima() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let id = try await make(runtime, "Retry")
    let note = try await runtime.notes.create(title: "Old", kind: .classic)
    var old = try await runtime.workspaces.get(id)
    old.tabs = [.init(url: "about:lima?note=\(note.id)", title: "Old")]
    try await runtime.store.delete(collection: "settings", id: "resources.migratedWorkspaces")

    let resources = try await WorkspaceResources(store: runtime.store)
    await resources.failNextLink()
    await resources.migrate([old])
    #expect(await resources.list(workspace: id).isEmpty)
    await resources.migrate([old])
    #expect(await resources.list(workspace: id).map(\.reference) == [note.id])
}
