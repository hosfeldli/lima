import CryptoKit
import Foundation
import Testing
@testable import LimaNotes
@testable import LimaStorage

// MARK: Version history

@Test func versionHistoryKeepsTheTextBeforeEachBurstOfEditing() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    await notes.setVersionGap(0)
    let note = try await notes.create(title: "Plan", kind: .classic, markdown: "first draft")
    try await notes.apply([.setMarkdown("second draft")], to: note.id, author: .user)
    try await notes.apply([.setMarkdown("third draft")], to: note.id, author: .user)
    let history = try await notes.history(note.id)
    #expect(history.map(\.words) == [2, 2])
    let older = try #require(try await notes.version(note.id, revision: history.last!.revision))
    #expect(older.markdown == "first draft")
    #expect(try await notes.version(note.id, revision: history.first!.revision)?.markdown == "second draft")
}

@Test func typingWithinTheGapMakesOneVersion() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await notes.create(title: "Plan", kind: .classic, markdown: "start")
    for word in ["a", "ab", "abc", "abcd"] { try await notes.apply([.setMarkdown(word)], to: note.id, author: .user) }
    #expect(try await notes.history(note.id).count == 1)
    // Someone else taking over keeps what you wrote.
    try await notes.apply([.setMarkdown("agent rewrite")], to: note.id, author: .agent("claude"))
    let history = try await notes.history(note.id)
    #expect(history.count == 2)
    #expect(history.first?.replacedBy == "agent:claude")
    #expect(try await notes.version(note.id, revision: history.first!.revision)?.markdown == "abcd")
}

@Test func restoringAVersionIsUndoableAndKeepsTheCurrentText() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    await notes.setVersionGap(0)
    let note = try await notes.create(title: "Plan", kind: .classic, markdown: "keep me")
    try await notes.apply([.setMarkdown("oops")], to: note.id, author: .user)
    let version = try #require(try await notes.history(note.id).first)
    let restored = try await notes.restoreVersion(note.id, revision: version.revision)
    #expect(restored.markdown == "keep me")
    #expect(try await notes.history(note.id).contains { $0.replacedBy == "restore" })
    #expect(try await notes.undo(note.id, author: .user).markdown == "oops")
}

@Test func versionsSurviveARestartAndGoWithTheNote() async throws {
    let (notes, store, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    await notes.setVersionGap(0)
    let note = try await notes.create(title: "Plan", kind: .classic, markdown: "one")
    try await notes.apply([.setMarkdown("two")], to: note.id, author: .user)
    let reopened = try await NotesService(store: store)
    #expect(try await reopened.history(note.id).count == 1)
    try await reopened.trash(note.id)
    try await reopened.delete(note.id)
    #expect(try await store.get([NoteVersion].self, collection: NotesService.versionsCollection, id: note.id) == nil)
}

// MARK: Autosave and concurrent edits

@Test func aSaveBasedOnAnOldRevisionIsRefusedAndChangesNothing() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await notes.create(title: "Shared", kind: .classic, markdown: "base")
    try await notes.apply([.setMarkdown("from another window")], to: note.id, author: .user, baseRevision: 0)
    await #expect(throws: NoteEditError.revisionConflict(expected: 0, actual: 1)) {
        try await notes.apply([.setMarkdown("stale editor")], to: note.id, author: .user, baseRevision: 0)
    }
    #expect(try await notes.get(note.id).markdown == "from another window")
}

@Test func rapidSavesInParallelAllLandInOrderWithoutLosingAny() async throws {
    let (notes, store, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await notes.create(title: "Fast", kind: .classic, markdown: "")
    // An editor saves each keystroke against the revision it last saw.
    var revision = 0
    var text = ""
    for character in "The quick brown fox jumps over the lazy dog" {
        text.append(character)
        revision = try await notes.apply([.setMarkdown(text)], to: note.id, author: .user, baseRevision: revision).revision
    }
    // Two writers racing: exactly one of each pair wins, none corrupts.
    let base = revision
    let id = note.id
    let results = await withTaskGroup(of: Bool.self) { group in
        for index in 0..<20 {
            group.addTask { (try? await notes.apply([.setMarkdown("racer \(index)")], to: id, author: .user, baseRevision: base)) != nil }
        }
        return await group.reduce(into: [Bool]()) { $0.append($1) }
    }
    #expect(results.filter { $0 }.count == 1)
    // What's stored after a "termination" (a fresh service on the same store) is the winner.
    let reopened = try await NotesService(store: store)
    #expect(try await reopened.get(note.id).markdown.hasPrefix("racer "))
    #expect(try await reopened.get(note.id).revision == revision + 1)
}

// MARK: Locked notes

@Test func aLockedNoteKeepsItsTextSealedAndOutOfSearch() async throws {
    let (notes, store, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let keys = SoftwareSecureNoteKeys()
    let note = try await notes.create(title: "Passwords", kind: .classic, markdown: "SECRET-MARKER bank pin")
    let locked = try await notes.secure(note.id, keys: keys)
    #expect(locked.markdown == "SECRET-MARKER bank pin") // you're looking at it
    let stored = try await notes.get(note.id)
    #expect(stored.markdown.isEmpty)
    #expect(stored.secured == true)
    #expect(stored.searchableText.isEmpty)
    #expect(await notes.list().first { $0.id == note.id }?.excerpt == "")
    #expect(await notes.list().first { $0.id == note.id }?.secured == true)
    // The record on disk holds neither the text nor anything readable.
    let raw = try #require(try await store.get(Note.self, collection: NotesService.collection, id: note.id))
    #expect(raw.markdown.isEmpty)
    #expect(raw.sealed.map { $0.range(of: Data("SECRET-MARKER".utf8)) == nil } == true)
}

@Test func aLockedNoteOpensOnlyAfterYouConfirmAndClosesAgain() async throws {
    let (notes, store, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let keys = SoftwareSecureNoteKeys()
    let note = try await notes.create(title: "Diary", kind: .classic, markdown: "dear diary")
    try await notes.secure(note.id, keys: keys)
    // Edits while it's open are sealed too.
    let edited = try await notes.apply([.setMarkdown("dear diary, today")], to: note.id, author: .user)
    #expect(edited.markdown == "dear diary, today")
    await notes.relock(note.id)
    await #expect(throws: SecureNoteError.self) { try await notes.apply([.setMarkdown("x")], to: note.id, author: .user) }
    keys.allow = false
    await #expect(throws: SecureNoteError.cancelled) { try await notes.open(note.id, keys: keys, reason: "test") }
    keys.allow = true
    #expect(try await notes.open(note.id, keys: keys, reason: "test").markdown == "dear diary, today")
    #expect(keys.prompts == 2)
    // Already open: no second prompt.
    _ = try await notes.open(note.id, keys: keys, reason: "test")
    #expect(keys.prompts == 2)
    // A restart forgets the key; the note opens again from its sealed text.
    let reopened = try await NotesService(store: store)
    await #expect(throws: SecureNoteError.self) { try await reopened.apply([.setMarkdown("x")], to: note.id, author: .user) }
    #expect(try await reopened.open(note.id, keys: keys, reason: "test").markdown == "dear diary, today")
}

@Test func connectedAppsCantChangeALockedNoteEvenWhileItsOpen() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await notes.create(title: "Mine", kind: .classic, markdown: "private")
    try await notes.secure(note.id, keys: SoftwareSecureNoteKeys())
    await #expect(throws: SecureNoteError.self) { try await notes.apply([.setMarkdown("agent")], to: note.id, author: .agent("x")) }
}

@Test func lockingDeletesVersionsAndUnlockingRestoresPlainText() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    await notes.setVersionGap(0)
    let note = try await notes.create(title: "Plan", kind: .classic, markdown: "v1")
    try await notes.apply([.setMarkdown("v2")], to: note.id, author: .user)
    #expect(try await notes.history(note.id).count == 1)
    try await notes.secure(note.id, keys: SoftwareSecureNoteKeys())
    #expect(try await notes.history(note.id).isEmpty)
    try await notes.apply([.setMarkdown("v3")], to: note.id, author: .user)
    #expect(try await notes.history(note.id).isEmpty) // no plain copies while locked
    let plain = try await notes.unsecure(note.id)
    #expect(plain.markdown == "v3")
    #expect(try await notes.get(note.id).secured == nil)
    #expect(try await notes.get(note.id).markdown == "v3")
}

@Test func lockedNotesUseTheirOwnKeys() throws {
    let a = SymmetricKey(size: .bits256), b = SymmetricKey(size: .bits256)
    let sealed = try SecureNoteSeal.seal("text", key: a, noteID: "1")
    #expect(throws: (any Error).self) { try SecureNoteSeal.open(sealed, key: b, noteID: "1") }
    // A sealed body can't be moved onto another note.
    #expect(throws: (any Error).self) { try SecureNoteSeal.open(sealed, key: a, noteID: "2") }
    #expect(try SecureNoteSeal.open(sealed, key: a, noteID: "1") == "text")
}

// MARK: Merging

@Test func mergingMovesTheTextTagsAndLinksAndEachChangeUndoes() async throws {
    let (notes, _, dir) = try await makeService()
    defer { try? FileManager.default.removeItem(at: dir) }
    let into = try await notes.create(title: "Lisbon", kind: .classic, markdown: "Trams and tiles")
    let from = try await notes.create(title: "Lisbon food", kind: .classic, markdown: "Pastéis de nata")
    try await notes.apply([.setTags(["travel"])], to: from.id, author: .user)
    let linker = try await notes.create(title: "Trips", kind: .classic, markdown: "- [[Lisbon food]]\n- [[Porto]]")
    let changed = try await notes.merge(from.id, into: into.id)
    #expect(Set(changed) == [into.id, linker.id])
    #expect(try await notes.get(into.id).markdown == "Trams and tiles\n\n## Lisbon food\n\nPastéis de nata")
    #expect(try await notes.get(into.id).tags == ["travel"])
    #expect(try await notes.get(linker.id).markdown == "- [[Lisbon]]\n- [[Porto]]")
    for id in changed { try await notes.undo(id, author: .user) }
    #expect(try await notes.get(into.id).markdown == "Trams and tiles")
    #expect(try await notes.get(linker.id).markdown == "- [[Lisbon food]]\n- [[Porto]]")
    await #expect(throws: (any Error).self) { try await notes.merge(into.id, into: into.id) }
}

// MARK: Relationships

@Test func relatedNotesComeOutInTheSameOrderWhateverOrderTheyGoIn() {
    var notes: [Note] = []
    for (index, title) in ["Garden plan", "Tomatoes", "Garden soil", "Seed list", "Compost"].enumerated() {
        var note = Note(id: "n\(index)", title: title, kind: .classic, markdown: "garden tomatoes compost soil seeds planting")
        note.modifiedAt = 1000
        notes.append(note)
    }
    let first = NoteRelations.related(to: notes[0], among: notes, explicit: [])
    for _ in 0..<10 {
        #expect(NoteRelations.related(to: notes[0], among: notes.shuffled(), explicit: []) == first)
    }
    #expect(first.map(\.title) == ["Compost", "Garden soil", "Seed list", "Tomatoes"])
}

@Test func brokenLinksAreFoundWithTheClosestTitle() {
    let notes = [
        Note(id: "a", title: "Trip to Lisbon", kind: .classic, markdown: "See [[Packing List]] and [[Budget]] and [[trip to lisbon]]"),
        Note(id: "b", title: "Packing list", kind: .classic, markdown: "socks"),
        Note(id: "c", title: "Budgets 2026", kind: .classic, markdown: "money [[Nowhere at all]]"),
    ]
    let broken = NoteRelations.brokenLinks(among: notes)
    #expect(broken.map(\.target) == ["Nowhere at all", "Budget"])
    #expect(broken.first { $0.target == "Budget" }?.suggestion == "Budgets 2026")
    #expect(broken.first { $0.target == "Nowhere at all" }?.suggestion == nil)
    #expect(NoteRelations.brokenLinks(among: notes, only: "b").isEmpty)
}

@Test func retargetingRewritesLinksButNotCode() {
    let markdown = "Read [[ Old Name ]] and [[old name]].\n```\n[[Old Name]]\n```\n[[Other]]"
    #expect(NoteRelations.retarget(markdown, from: "Old Name", to: "New $1 Name") ==
            "Read [[New $1 Name]] and [[New $1 Name]].\n```\n[[Old Name]]\n```\n[[Other]]")
}

@Test func theNotebookGraphHasLinkedNotesOnly() {
    let notes = [
        Note(id: "a", title: "Hub", kind: .classic, markdown: "[[Spoke one]] [[Spoke two]] [[Missing]]"),
        Note(id: "b", title: "Spoke one", kind: .classic, markdown: "back to [[Hub]]"),
        Note(id: "c", title: "Spoke two", kind: .classic, markdown: ""),
        Note(id: "d", title: "Alone", kind: .classic, markdown: "nothing"),
    ]
    let graph = NoteRelations.notebookGraph(notes, explicit: [])
    #expect(graph.nodes.map(\.title) == ["Hub", "Spoke one", "Spoke two"])
    #expect(graph.edges.count == 3)
}

@Test func notesMentioningAPageAreFoundByItsAddress() {
    let notes = [
        Note(id: "a", title: "Saved", kind: .classic, markdown: "From <https://www.example.com/article/>"),
        Note(id: "b", title: "Other", kind: .classic, markdown: "https://example.org"),
    ]
    #expect(NoteRelations.notes(mentioning: "https://example.com/article#top", among: notes).map(\.id) == ["a"])
}
