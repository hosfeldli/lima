import CryptoKit
import Foundation
import LimaStorage

/// Who made an edit. Undo is scoped per author so an agent's concurrent
/// edits never get rolled back by the user's Command-Z, and vice versa
/// (spec v1 §6.3).
public enum EditAuthor: Codable, Hashable, Sendable {
    case user
    case agent(String)

    public var label: String {
        switch self {
        case .user: "user"
        case .agent(let id): "agent:\(id)"
        }
    }

    public init(label: String) {
        self = label.hasPrefix("agent:") ? .agent(String(label.dropFirst(6))) : .user
    }
}

public struct NoteTransaction: Codable, Equatable, Sendable {
    public var id: String
    public var author: EditAuthor
    public var edits: [NoteEdit]
    public var inverse: [NoteEdit]
    public var timestamp: Double
}

public struct NoteSummary: Codable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var kind: Note.Kind
    public var pinned: Bool
    public var favorite: Bool
    public var modifiedAt: Double
    public var excerpt: String
    public var trashed: Bool
    public var archived: Bool
    /// Locked (SecureNotes): the excerpt is empty.
    public var secured: Bool = false
    public var tags: [String] = []
}

/// An earlier version of a note's text: what it said before a burst of
/// edits that started at least `NotesService.versionGap` after the last
/// version, or before someone else (an app, a restore) changed it.
public struct NoteVersion: Codable, Equatable, Sendable {
    /// When the note last read like this (its modification time then).
    public var at: Double
    public var revision: Int
    public var title: String
    public var markdown: String
    /// Who changed it next: "user", "agent:…" or "restore".
    public var replacedBy: String

    public var summary: NoteVersionSummary {
        NoteVersionSummary(at: at, revision: revision, title: title, characters: markdown.count,
                           words: markdown.split(whereSeparator: { $0.isWhitespace }).count, replacedBy: replacedBy)
    }
}

public struct NoteVersionSummary: Codable, Equatable, Sendable {
    public var at: Double
    public var revision: Int
    public var title: String
    public var characters: Int
    public var words: Int
    public var replacedBy: String
}

/// Owns notes, their undo/redo history, and change notifications. Views and
/// agents never hold editor state that undo depends on.
public actor NotesService {
    public static let collection = "notes"
    private static let archivedKey = "notes.archived"
    private static let historyLimit = 200
    public static let versionsCollection = "noteVersions"
    /// A new version starts after this long without one (ten minutes).
    public private(set) var versionGap: Double = 10 * 60_000
    /// For tests: how long a pause starts a new version.
    public func setVersionGap(_ value: Double) { versionGap = value }
    public static let versionLimit = 50
    /// Versions kept per note stop at this many characters in all.
    public static let versionBudget = 4_000_000

    private let store: EncryptedStore
    private var cache: [String: Note] = [:]
    /// The archive is a bookmark folder, so the browser reports what's in it.
    private var archivedIDs: Set<String> = []
    private var undoStacks: [String: [NoteTransaction]] = [:]
    private var redoStacks: [String: [NoteTransaction]] = [:]
    private var observers: [@Sendable (Note?, String) -> Void] = []
    private var versions: [String: [NoteVersion]] = [:]
    private var lastAuthor: [String: EditAuthor] = [:]
    /// Keys of locked notes you've opened this session (memory only).
    private var unlocked: [String: SymmetricKey] = [:]
    /// Stored notes that couldn't be read when the Notebook opened.
    public private(set) var unreadableIDs: [String] = []

    public init(store: EncryptedStore) async throws {
        self.store = store
        // A note that doesn't read (damaged, or from a build that saved
        // another shape) stays in the store untouched and never stops the
        // rest of the Notebook from opening.
        let read = try await store.allReadable(Note.self, collection: Self.collection)
        for note in read.values { cache[note.id] = note }
        unreadableIDs = read.unreadable.map(\.id)
        if !unreadableIDs.isEmpty { FileHandle.standardError.write(Data("[lima] notes: \(unreadableIDs.count) unreadable, kept as they are\n".utf8)) }
        archivedIDs = Set(try await store.get([String].self, collection: "settings", id: Self.archivedKey) ?? [])
    }

    public func onChange(_ observer: @escaping @Sendable (Note?, String) -> Void) {
        observers.append(observer)
    }

    // MARK: Queries

    public func list() -> [NoteSummary] {
        cache.values
            .sorted { ($0.pinned ? 1 : 0, $0.modifiedAt) > ($1.pinned ? 1 : 0, $1.modifiedAt) }
            .map { note in
                let source = note.kind == .classic ? note.markdown : note.blocks.map(\.content).joined(separator: " ")
                return NoteSummary(
                    id: note.id, title: note.title, kind: note.kind, pinned: note.pinned, favorite: note.favorite,
                    modifiedAt: note.modifiedAt, excerpt: String(source.prefix(160)), trashed: note.trashedAt != nil,
                    archived: archivedIDs.contains(note.id), secured: note.secured == true, tags: note.tags
                )
            }
    }

    public func get(_ id: String) throws -> Note {
        guard let note = cache[id] else { throw NoteEditError.noteNotFound(id) }
        return note
    }

    public func all() -> [Note] { Array(cache.values) }

    /// Notes that search may show: not in the trash, the archive, or purged.
    public func searchableIDs() -> Set<String> {
        Set(cache.values.lazy.filter { $0.trashedAt == nil }.map(\.id)).subtracting(archivedIDs)
    }

    public func canUndo(_ id: String, author: EditAuthor) -> Bool {
        undoStacks[id]?.contains { $0.author == author } ?? false
    }

    // MARK: Mutations

    /// `id` is for a note another Mac made (Notebook sync), so both agree on it.
    public func create(id: String? = nil, title: String, kind: Note.Kind, markdown: String = "") async throws -> Note {
        let automaticTitle = kind == .classic && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if let id, cache[id] != nil { throw NoteEditError.noteNotFound(id) }
        var note = Note(id: id ?? UUID().uuidString, title: automaticTitle ? Note.titleFromMarkdown(markdown) : title.isEmpty ? "Untitled" : title,
                        kind: kind, markdown: markdown)
        if automaticTitle { note.automaticTitle = true }
        try await persist(note)
        return note
    }

    public func delete(_ id: String) async throws {
        guard cache[id] != nil else { throw NoteEditError.noteNotFound(id) }
        // The store first: if the write fails, the note is still here.
        try await store.delete(collection: Self.collection, id: id)
        cache[id] = nil
        undoStacks[id] = nil
        redoStacks[id] = nil
        versions[id] = nil
        unlocked[id] = nil
        try? await store.delete(collection: Self.versionsCollection, id: id)
        for observer in observers { observer(nil, id) }
    }

    /// Applies edits atomically: all succeed or the note is unchanged.
    @discardableResult
    public func apply(_ edits: [NoteEdit], to id: String, author: EditAuthor, baseRevision: Int? = nil) async throws -> Note {
        guard cache[id] != nil else { throw NoteEditError.noteNotFound(id) }
        if cache[id]?.secured == true, author != .user { throw SecureNoteError.locked(id) }
        var note = try working(id)
        if let baseRevision, baseRevision != note.revision {
            throw NoteEditError.revisionConflict(expected: baseRevision, actual: note.revision)
        }
        let before = note
        let expanded = note.expandRemovals(edits)
        var inverse: [NoteEdit] = []
        for edit in expanded { inverse.insert(try note.apply(edit), at: 0) }

        note.revision += 1
        note.modifiedAt = Note.now()
        let previousAuthor = lastAuthor[id]
        lastAuthor[id] = author
        try await commit(note)
        // A version that couldn't be kept never fails the save itself.
        try? await recordVersion(before: before, after: note, author: author.label, previousAuthor: previousAuthor?.label)

        let transaction = NoteTransaction(id: UUID().uuidString, author: author, edits: expanded, inverse: inverse, timestamp: note.modifiedAt)
        undoStacks[id, default: []].append(transaction)
        if undoStacks[id]!.count > Self.historyLimit { undoStacks[id]!.removeFirst() }
        redoStacks[id] = redoStacks[id]?.filter { $0.author != author }
        return note
    }

    /// Undo the author's most recent transaction on this note. If later
    /// edits by someone else made it inapplicable (e.g. the block was
    /// deleted), the note is left untouched and an error explains why.
    @discardableResult
    public func undo(_ id: String, author: EditAuthor) async throws -> Note {
        try await replay(id, author: author, isUndo: true)
    }

    @discardableResult
    public func redo(_ id: String, author: EditAuthor) async throws -> Note {
        try await replay(id, author: author, isUndo: false)
    }

    private func replay(_ id: String, author: EditAuthor, isUndo: Bool) async throws -> Note {
        guard cache[id] != nil else { throw NoteEditError.noteNotFound(id) }
        var note = try working(id)
        var source = (isUndo ? undoStacks[id] : redoStacks[id]) ?? []
        guard let index = source.lastIndex(where: { $0.author == author }) else { throw NoteEditError.nothingToUndo }
        let transaction = source[index]
        var reapplied: [NoteEdit] = []
        do {
            for edit in transaction.inverse { reapplied.insert(try note.apply(edit), at: 0) }
        } catch {
            throw NoteEditError.undoNoLongerApplicable(String(describing: error))
        }
        note.revision += 1
        note.modifiedAt = Note.now()
        try await commit(note)
        source.remove(at: index)
        let replayed = NoteTransaction(id: UUID().uuidString, author: author, edits: transaction.inverse, inverse: reapplied, timestamp: note.modifiedAt)
        if isUndo {
            undoStacks[id] = source
            redoStacks[id, default: []].append(replayed)
        } else {
            redoStacks[id] = source
            undoStacks[id, default: []].append(replayed)
        }
        return note
    }

    /// Soft delete (bookmark removed). Content stays encrypted and restorable.
    public func trash(_ id: String) async throws {
        guard var note = cache[id] else { throw NoteEditError.noteNotFound(id) }
        note.trashedAt = Note.now()
        try await persist(note)
    }

    public func restore(_ id: String) async throws -> Note {
        guard var note = cache[id] else { throw NoteEditError.noteNotFound(id) }
        note.trashedAt = nil
        try await persist(note)
        return note
    }

    public func syncArchived(_ ids: Set<String>) async throws {
        guard ids != archivedIDs else { return }
        let previous = archivedIDs
        archivedIDs = ids
        do {
            try await store.put(ids.sorted(), collection: "settings", id: Self.archivedKey)
        } catch {
            if archivedIDs == ids { archivedIDs = previous }
            throw error
        }
    }

    /// Insert or replace a whole note (migration, MCP import).
    public func upsert(_ note: Note) async throws {
        try await persist(note)
    }

    // MARK: Versions

    /// Earlier versions of a note, newest first.
    public func history(_ id: String) async throws -> [NoteVersionSummary] {
        guard cache[id] != nil else { throw NoteEditError.noteNotFound(id) }
        return try await loadVersions(id).reversed().map(\.summary)
    }

    /// One earlier version, by the revision it was.
    public func version(_ id: String, revision: Int) async throws -> NoteVersion? {
        try await loadVersions(id).last { $0.revision == revision }
    }

    private func loadVersions(_ id: String) async throws -> [NoteVersion] {
        if let known = versions[id] { return known }
        let stored = try await store.get([NoteVersion].self, collection: Self.versionsCollection, id: id) ?? []
        versions[id] = stored
        return stored
    }

    /// Keeps what the note said before this edit when a new burst of
    /// editing starts, or when someone else takes over.
    private func recordVersion(before: Note, after: Note, author: String, previousAuthor: String?) async throws {
        guard before.kind == .classic, before.secured != true, before.markdown != after.markdown,
              !before.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        var list = try await loadVersions(before.id)
        let gap = versionGap
        let quiet = list.last.map { before.modifiedAt - $0.at >= gap } ?? true || after.modifiedAt - before.modifiedAt >= gap
        let handedOver = previousAuthor != nil && previousAuthor != author
        guard quiet || handedOver, list.last?.markdown != before.markdown else { return }
        try await keepVersion(NoteVersion(at: before.modifiedAt, revision: before.revision, title: before.title,
                                          markdown: before.markdown, replacedBy: author), of: before.id, in: &list)
    }

    private func keepVersion(_ version: NoteVersion, of id: String, in list: inout [NoteVersion]) async throws {
        list.append(version)
        while list.count > Self.versionLimit || (list.count > 1 && list.reduce(0, { $0 + $1.markdown.count }) > Self.versionBudget) {
            list.removeFirst()
        }
        versions[id] = list
        try await store.put(list, collection: Self.versionsCollection, id: id)
    }

    /// Puts an earlier version back as one undoable edit, keeping what the
    /// note says now as a version of its own.
    @discardableResult
    public func restoreVersion(_ id: String, revision: Int) async throws -> Note {
        guard let version = try await version(id, revision: revision) else { throw NoteEditError.undoNoLongerApplicable("that version is gone") }
        let current = try working(id)
        if current.markdown != version.markdown {
            var list = try await loadVersions(id)
            if list.last?.markdown != current.markdown {
                try await keepVersion(NoteVersion(at: current.modifiedAt, revision: current.revision, title: current.title,
                                                  markdown: current.markdown, replacedBy: "restore"), of: id, in: &list)
            }
        }
        lastAuthor[id] = .user
        return try await apply([.setMarkdown(version.markdown)], to: id, author: .user)
    }

    // MARK: Merging

    /// Merges `from` into `into`: its text goes at the end under its title,
    /// its tags join, and every `[[from's title]]` in other notes now names
    /// `into`. Returns the ids of every note changed, so each can be undone
    /// (`undo` per note). The caller moves `from` to the trash.
    public func merge(_ fromID: String, into intoID: String) async throws -> [String] {
        let from = try working(fromID), into = try working(intoID)
        guard fromID != intoID, from.kind == .classic, into.kind == .classic else { throw NoteEditError.undoNoLongerApplicable("only two different text notes can merge") }
        guard from.secured != true, into.secured != true else { throw SecureNoteError.locked(from.secured == true ? fromID : intoID) }
        var changed: [String] = []
        let body = from.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
        let joined = [into.markdown.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression),
                      body.isEmpty ? "" : "## \(from.title)\n\n\(body)"].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let tags = Array(NSOrderedSet(array: into.tags + from.tags)) as? [String] ?? into.tags
        var edits: [NoteEdit] = []
        if joined != into.markdown { edits.append(.setMarkdown(NoteRelations.retarget(joined, from: from.title, to: into.title))) }
        if tags != into.tags { edits.append(.setTags(tags)) }
        if !edits.isEmpty { try await apply(edits, to: intoID, author: .user); changed.append(intoID) }
        for note in cache.values.sorted(by: NoteRelations.stableOrder) where note.id != fromID && note.id != intoID && note.trashedAt == nil && note.secured != true {
            let rewritten = NoteRelations.retarget(note.markdown, from: from.title, to: into.title)
            guard rewritten != note.markdown else { continue }
            try await apply([.setMarkdown(rewritten)], to: note.id, author: .user)
            changed.append(note.id)
        }
        return changed
    }

    // MARK: Locked notes

    /// The note as it reads: a locked note's text opened with its key.
    private func working(_ id: String) throws -> Note {
        guard var note = cache[id] else { throw NoteEditError.noteNotFound(id) }
        guard note.secured == true else { return note }
        guard let key = unlocked[id], let sealed = note.sealed else { throw SecureNoteError.locked(id) }
        note.markdown = try SecureNoteSeal.open(sealed, key: key, noteID: id)
        return note
    }

    /// Saves the note; a locked note's text is sealed with its key first.
    private func commit(_ note: Note) async throws {
        guard note.secured == true else { return try await persist(note) }
        guard let key = unlocked[note.id] else { throw SecureNoteError.locked(note.id) }
        var stored = note
        stored.sealed = try SecureNoteSeal.seal(note.markdown, key: key, noteID: note.id)
        stored.markdown = ""
        try await persist(stored)
    }

    public func isSecured(_ id: String) -> Bool { cache[id]?.secured == true }
    public func isOpen(_ id: String) -> Bool { unlocked[id] != nil }

    /// Locks a note with its own key. Its earlier versions and undo history
    /// (which hold its text in the clear) are deleted. It stays open for
    /// this session until you lock it again.
    @discardableResult
    public func secure(_ id: String, keys: SecureNoteKeys) async throws -> Note {
        var note = try working(id)
        guard note.secured != true else { return note }
        guard note.kind == .classic else { throw SecureNoteError.unavailable("only text notes can be locked") }
        let key = SymmetricKey(size: .bits256)
        note.wrappedKey = try keys.wrap(key)
        note.secured = true
        note.automaticTitle = false
        note.revision += 1
        note.modifiedAt = Note.now()
        unlocked[id] = key
        undoStacks[id] = nil
        redoStacks[id] = nil
        versions[id] = []
        try? await store.delete(collection: Self.versionsCollection, id: id)
        try await commit(note)
        return note
    }

    /// Opens a locked note for this session (asks for Touch ID or your
    /// password unless it's already open). Returns it with its text.
    public func open(_ id: String, keys: SecureNoteKeys, reason: String) async throws -> Note {
        guard let note = cache[id] else { throw NoteEditError.noteNotFound(id) }
        guard note.secured == true else { return note }
        if unlocked[id] != nil { return try working(id) }
        guard let wrapped = note.wrappedKey, let sealed = note.sealed else { throw SecureNoteError.unavailable("the note's key is missing") }
        let key = try await keys.unwrap(wrapped, reason: reason)
        _ = try SecureNoteSeal.open(sealed, key: key, noteID: id)
        unlocked[id] = key
        return try working(id)
    }

    /// Closes an opened locked note (or all of them): its key and undo
    /// history leave memory.
    public func relock(_ id: String? = nil) {
        let ids = id.map { [$0] } ?? Array(unlocked.keys)
        for id in ids {
            unlocked[id] = nil
            undoStacks[id] = nil
            redoStacks[id] = nil
        }
    }

    /// Removes the lock: the text is stored like any other note's again.
    @discardableResult
    public func unsecure(_ id: String) async throws -> Note {
        var note = try working(id)
        guard note.secured == true else { throw SecureNoteError.notSecured(id) }
        note.secured = nil
        note.sealed = nil
        note.wrappedKey = nil
        note.revision += 1
        note.modifiedAt = Note.now()
        unlocked[id] = nil
        try await persist(note)
        return note
    }


    /// The cache changes before the write is awaited, so a second edit that
    /// arrives meanwhile (the actor is reentrant) sees the new revision and
    /// is refused instead of overwriting this one. A failed write puts the
    /// note back as it was.
    private func persist(_ note: Note) async throws {
        let previous = cache[note.id]
        cache[note.id] = note
        do {
            try await store.put(note, collection: Self.collection, id: note.id)
        } catch {
            if cache[note.id] == note { cache[note.id] = previous }
            throw error
        }
        for observer in observers { observer(note, note.id) }
    }
}
