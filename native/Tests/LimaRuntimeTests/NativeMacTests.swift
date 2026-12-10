import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol
@testable import LimaRuntime
import LimaShareDrop
import Testing

// Share extension drops, Spotlight for chosen notes, and the Shortcuts note actions.

private func waitFor(_ condition: () async -> Bool) async throws {
    for _ in 0..<100 {
        if await condition() { return }
        try await Task.sleep(for: .milliseconds(30))
    }
}

@Test(.timeLimit(.minutes(1))) func sharedItemsBecomeInboxNotesAndTheirDropsGo() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let inbox = runtime.shareInbox
    // The runtime leaves its public key for the extension, in the test's own folder.
    #expect(inbox.directory.path.hasPrefix(dir.path))
    let keyFile = inbox.directory.appendingPathComponent(ShareDropFolder.publicKeyName)
    try await waitFor { FileManager.default.fileExists(atPath: keyFile.path) }
    let attributes = try FileManager.default.attributesOfItem(atPath: inbox.directory.path)
    #expect((attributes[.posixPermissions] as? Int) == 0o700)

    // A page from Safari, text from Notes, an image and a text file from Finder.
    try ShareDropFolder.write(ShareDrop(kind: .url, title: "Swift Testing", url: "https://swift.org/testing", text: "Expressive tests", source: "Safari"), to: inbox.directory)
    try ShareDropFolder.write(ShareDrop(kind: .text, text: "Groceries\n- oat milk"), to: inbox.directory)
    let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")!
    try ShareDropFolder.write(ShareDrop(kind: .file, fileName: "dot.png", fileType: "public.png", data: png), to: inbox.directory)
    try ShareDropFolder.write(ShareDrop(kind: .file, fileName: "todo.txt", fileType: "public.plain-text", data: Data("Call Sam".utf8)), to: inbox.directory)
    // Things Lima won't take, and a damaged drop, are dropped without a note.
    try ShareDropFolder.write(ShareDrop(kind: .url, url: "file:///etc/passwd"), to: inbox.directory)
    try ShareDropFolder.write(ShareDrop(kind: .file, fileName: "app.zip", fileType: "public.zip-archive", data: Data([1, 2, 3])), to: inbox.directory)
    try Data("not a drop".utf8).write(to: inbox.directory.appendingPathComponent("0-broken.limadrop"))

    let made = await inbox.importPending(into: runtime)
    // The folder watch may have taken some first; either way all of them end up as notes.
    try await waitFor { ShareDropFolder.pending(in: inbox.directory).isEmpty }
    #expect(ShareDropFolder.pending(in: inbox.directory).isEmpty)
    try await waitFor { await runtime.notes.all().count >= 4 }
    let notes = await runtime.notes.all()
    #expect(notes.count == 4, "\(made.map(\.title))")
    let page = notes.first { $0.title == "Swift Testing" }
    #expect(page?.markdown == "[Swift Testing](https://swift.org/testing)\n\n> Expressive tests\n\n*Shared from Safari*")
    #expect(notes.contains { $0.title == "Groceries" && $0.markdown.contains("oat milk") })
    let image = notes.first { $0.title == "dot" }
    let attachment = try #require(image?.markdown.firstMatch(of: /lima-attachment:([A-F0-9-]+)/)?.1)
    #expect(try await runtime.store.attachment(id: String(attachment)) != nil)
    #expect(notes.contains { $0.title == "todo" && $0.markdown == "Call Sam" })
}

@Test func dropsAreSealedToThisMacsKey() throws {
    let key = Curve25519.KeyAgreement.PrivateKey()
    let drop = ShareDrop(kind: .text, text: "private words")
    let sealed = try ShareDropFolder.seal(drop, to: key.publicKey)
    #expect(String(decoding: sealed, as: UTF8.self).contains("private words") == false)
    #expect(try ShareDropFolder.open(sealed, with: key) == drop)
    #expect(throws: ShareDropError.unreadable) { try ShareDropFolder.open(sealed, with: Curve25519.KeyAgreement.PrivateKey()) }
    // The extension refuses to write without Lima's key, and anything over 25 MB.
    let empty = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-share-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: empty) }
    #expect(throws: ShareDropError.noKey) { try ShareDropFolder.write(drop, to: empty) }
    try key.publicKey.rawRepresentation.write(to: empty.appendingPathComponent(ShareDropFolder.publicKeyName))
    #expect(throws: ShareDropError.tooLarge) {
        try ShareDropFolder.write(ShareDrop(kind: .file, fileName: "big", data: Data(count: ShareDropFolder.maxBytes + 1)), to: empty)
    }
    let written = try ShareDropFolder.write(drop, to: empty)
    #expect(ShareDropFolder.pending(in: empty) == [written])
    #expect(((try FileManager.default.attributesOfItem(atPath: written.path))[.posixPermissions] as? Int) == 0o600)
}

/// Records what would reach Core Spotlight.
private actor RecordingIndexer: SpotlightIndexing {
    var changes: [SpotlightChange] = []
    func apply(_ change: SpotlightChange) async { changes.append(change) }
    func all() -> [SpotlightChange] { changes }
}

@Test(.timeLimit(.minutes(1))) func onlyChosenUnlockedNotesReachSpotlight() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let indexer = RecordingIndexer()
    let spotlight = SpotlightNotes(store: runtime.store, indexer: indexer, delay: .milliseconds(20))
    let recipe = try await runtime.notes.create(title: "Risotto", kind: .classic, markdown: "Stir **often**")
    let diary = try await runtime.notes.create(title: "Diary", kind: .classic, markdown: "private")

    // Nothing is indexed until you choose a note.
    await spotlight.resync(await runtime.notes.all())
    #expect(await indexer.all().isEmpty)
    try await spotlight.set(recipe, on: true)
    #expect(await indexer.all().last?.add.map(\.title) == ["Risotto"])
    #expect(await spotlight.contains(recipe.id))
    #expect(await !spotlight.contains(diary.id))

    // Edits to it are gathered and sent; edits to other notes never are.
    let edited = try await runtime.notes.apply([.setMarkdown("Stir often, add stock")], to: recipe.id, author: .user)
    await spotlight.changed(edited, id: edited.id)
    await spotlight.changed(diary, id: diary.id)
    try await waitFor { await indexer.all().count == 2 }
    #expect(await indexer.all().last?.add.first?.text == "Stir often, add stock")

    // Locking it takes it out and forgets the choice; a locked note can't be chosen.
    var locked = edited
    locked.secured = true
    await spotlight.changed(locked, id: locked.id)
    try await waitFor { await indexer.all().count == 3 }
    #expect(await indexer.all().last?.remove == [recipe.id])
    #expect(await !spotlight.contains(recipe.id))
    await #expect(throws: BridgeError.self) { try await spotlight.set(locked, on: true) }

    // Deleting a chosen note, unmarking one, and a fresh start.
    try await spotlight.set(diary, on: true)
    await spotlight.changed(nil, id: diary.id)
    try await waitFor { await indexer.all().last?.remove == [diary.id] }
    #expect(await !spotlight.contains(diary.id))
    try await spotlight.set(recipe.withoutLock, on: true)
    try await spotlight.set(recipe, on: false)
    #expect(await indexer.all().last?.remove == [recipe.id])
    try await spotlight.set(recipe, on: true)
    await spotlight.clear()
    #expect(await indexer.all().last == SpotlightChange(removeAll: true))
    #expect(await !spotlight.contains(recipe.id))

    // The choice is kept, and resyncs at start (dropping notes that went away).
    try await spotlight.set(recipe, on: true)
    let reopened = SpotlightNotes(store: runtime.store, indexer: indexer, delay: .milliseconds(20))
    await reopened.resync([recipe])
    #expect(await indexer.all().last == SpotlightChange(add: [SpotlightNotes.item(recipe)], remove: [], removeAll: true))
    await reopened.resync([])
    #expect(await !reopened.contains(recipe.id))
}

private extension Note {
    var withoutLock: Note { var copy = self; copy.secured = nil; return copy }
}

@Test(.timeLimit(.minutes(1))) func spotlightChoiceIsTheUsersAlone() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await runtime.notes.create(title: "Plans", kind: .classic, markdown: "Trip")
    let on = await call(runtime, "notes.spotlight", ["id": .string(note.id), "on": .bool(true)])
    #expect(on.result?["on"] == .bool(true), "\(String(describing: on.error))")
    #expect(await call(runtime, "notes.spotlight", ["id": .string(note.id)]).result?["on"] == .bool(true))
    #expect(await call(runtime, "notes.spotlight", ["id": .string(note.id), "on": .bool(false)], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "notes.spotlight", ["id": .string(note.id), "on": .bool(false)], origin: .shortcuts).error?.code == .notAuthorized)
    #expect(await call(runtime, "notes.spotlight", ["id": .string("missing"), "on": .bool(true)]).error?.code == .badRequest)
    // Deleting the note forgets the choice.
    try await runtime.notes.delete(note.id)
    try await waitFor { await !runtime.spotlightNotes.contains(note.id) }
    #expect(await !runtime.spotlightNotes.contains(note.id))
}

@Test(.timeLimit(.minutes(1))) func shortcutsFindAndAppendToNotesButNotLockedOnes() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let list = try await runtime.notes.create(title: "Packing list", kind: .classic, markdown: "- passport")
    let secret = try await runtime.notes.create(title: "Packing secrets", kind: .classic, markdown: "hidden")
    _ = try await runtime.notes.secure(secret.id, keys: SoftwareSecureNoteKeys())
    try await Task.sleep(for: .milliseconds(100))

    let found = await call(runtime, "shortcuts.run", ["action": .string("notes"), "query": .string("packing")], origin: .shortcuts)
    let titles = found.result?["notes"]?.arrayValue?.compactMap { $0["title"]?.stringValue } ?? []
    #expect(titles == ["Packing list"], "\(String(describing: found))")
    let byID = await call(runtime, "shortcuts.run", ["action": .string("notes"), "ids": .string("\(list.id)\n\(secret.id)\nnope")], origin: .shortcuts)
    #expect(byID.result?["notes"]?.arrayValue?.compactMap { $0["id"]?.stringValue } == [list.id])
    let recent = await call(runtime, "shortcuts.run", ["action": .string("notes")], origin: .shortcuts)
    #expect(recent.result?["notes"]?.arrayValue?.compactMap { $0["id"]?.stringValue } == [list.id])

    let added = await call(runtime, "shortcuts.run", ["action": .string("appendNote"), "id": .string(list.id), "text": .string("- charger")], origin: .shortcuts)
    #expect(added.result?["message"] == .string("Added to “Packing list”"), "\(String(describing: added.error))")
    #expect(try await runtime.notes.get(list.id).markdown == "- passport\n\n- charger")
    #expect(await runtime.notes.canUndo(list.id, author: .user))
    #expect(await call(runtime, "shortcuts.run", ["action": .string("appendNote"), "id": .string(secret.id), "text": .string("x")], origin: .shortcuts).error?.code == .notAuthorized)
    #expect(await call(runtime, "shortcuts.run", ["action": .string("appendNote"), "id": .string("gone"), "text": .string("x")], origin: .shortcuts).error?.code == .badRequest)
    #expect(await call(runtime, "shortcuts.run", ["action": .string("appendNote"), "id": .string(list.id), "text": .string("  ")], origin: .shortcuts).error?.code == .badRequest)
    // Opening a note (a Spotlight result) needs a Lima window.
    #expect(await call(runtime, "shortcuts.run", ["action": .string("openNote"), "id": .string(list.id)], origin: .shortcuts).error?.message.hasPrefix("noWindow") == true)
}

@Test func theRuntimeBuildIsItsLinkUUIDSoSignedCopiesAgree() {
    let id = RuntimeBuild.linkUUID()
    #expect(id != nil)
    #expect(RuntimeBuild.id == id)
}

@Test(.timeLimit(.minutes(1))) func aNoteMarkedWhileSpotlightResyncsStaysMarked() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let spotlight = runtime.spotlightNotes
    let before = await spotlight.ids()
    let snapshot = try await runtime.notes.all()   // read before the note exists
    let note = try await runtime.notes.create(title: "Fresh", kind: .classic, markdown: "New")
    try await spotlight.set(note, on: true)
    await spotlight.resync(snapshot, considering: before)
    #expect(await spotlight.contains(note.id))
    // A choice the list really doesn't have (a deleted note) still goes.
    let gone = try await runtime.notes.create(title: "Gone", kind: .classic, markdown: "x")
    try await spotlight.set(gone, on: true)
    await spotlight.resync(try await runtime.notes.all().filter { $0.id != gone.id }, considering: await spotlight.ids())
    #expect(await !spotlight.contains(gone.id))
    #expect(await spotlight.contains(note.id))
}

@Test(.timeLimit(.minutes(1))) func aSharedAddressCantCloseItsLinkAndAddMarkdown() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    // Any local process can drop into the inbox: an address holding ")" or a
    // space stays one percent-encoded address, opening the same page.
    let wiki = try #require(await ShareInbox.note(for: ShareDrop(kind: .url, title: "Swift [language]", url: "https://en.wikipedia.org/wiki/Swift_(programming_language)"), runtime: runtime))
    #expect(wiki.markdown == "[Swift (language)](https://en.wikipedia.org/wiki/Swift_%28programming_language%29)")
    let hostile = try #require(await ShareInbox.note(for: ShareDrop(kind: .url, title: "Docs", url: "https://a.example/x)![p](https://b.example/t.png)"), runtime: runtime))
    let target = try #require(hostile.markdown.firstMatch(of: /^\[Docs\]\(([^)\s]+)\)$/)?.1, "\(hostile.markdown)")
    #expect(!target.contains("(") && URL(string: String(target))?.host == "a.example")
    #expect(MarkdownLink.target("https://a.example/a b<c>") == "https://a.example/a%20b%3Cc%3E")
    #expect(MarkdownLink.target("https://a.example/\u{2003}") == "https://a.example/%E2%80%83")
}
