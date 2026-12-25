import CryptoKit
import Foundation
import Observation

/// The Notebook on this phone, under Application Support/Lima/Notebook:
///
/// - `notes/<id>.json`: each note as the Mac's `Note` record (Note.swift);
/// - `crdt/<id>.json`: its CRDT journal (`NoteJournal`), kept by Lima's own
///   note-crdt through phone-notes.js `adopt`, the way the Mac's LimaNotebookSync
///   keeps it: seeded from the note's id and text, then one Yjs update per save.
///   So when sync comes, the phone's edits merge with the Mac's instead of
///   overwriting them;
/// - `lock-key`: the handle of the key that wraps locked notes' keys (NoteLock.swift).
///
/// Every file has complete file protection. Locked notes keep no journal.
@Observable
@MainActor
final class NotebookStore {
    static let shared = NotebookStore(root: LocalFiles.root.appendingPathComponent("Notebook", isDirectory: true))

    private(set) var notes: [String: Note] = [:] {
        didSet { version &+= 1; sortedList = nil }
    }
    /// Goes up with every change to `notes`, so Search's index and the list
    /// know when to look again.
    @ObservationIgnored private(set) var version = 0
    @ObservationIgnored private var sortedList: [Note]?
    /// Each note's title and text in lower case, for the Notebook's own search.
    @ObservationIgnored private var lowered: [String: (title: String, markdown: String, text: String)] = [:]
    @ObservationIgnored let root: URL
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var preloading: Task<Void, Never>?
    @ObservationIgnored private var journalQueue: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var keysValue: NoteKeys?
    @ObservationIgnored var makeKeys: (URL) throws -> NoteKeys = { try DeviceNoteKeys.load(from: $0) }
    /// Sync (PhoneNotebookSync): told when a note's history moved, in the
    /// note's own queue, and when a note went to or came back from Recently
    /// Deleted (0).
    @ObservationIgnored var onHistory: (@MainActor (String) async -> Void)?
    @ObservationIgnored var onTrash: (@MainActor (Note, Double) async -> Void)?
    /// An open editor's unsaved text, saved now: before another device's
    /// edits merge into its note, so the two merge instead of one undoing the other.
    @ObservationIgnored var flushers: [String: @MainActor () -> Void] = [:]
    /// Told after any note is written (the widgets' snapshot, WidgetPublisher).
    @ObservationIgnored var onWrite: (@MainActor () -> Void)?

    func flush(_ id: String) { flushers[id]?() }

    init(root: URL) {
        self.root = root
    }

    private var notesFolder: URL { root.appendingPathComponent("notes", isDirectory: true) }
    private var journalFolder: URL { root.appendingPathComponent("crdt", isDirectory: true) }
    private func noteFile(_ id: String) -> URL { notesFolder.appendingPathComponent("\(id).json") }
    private func journalFile(_ id: String) -> URL { journalFolder.appendingPathComponent("\(id).json") }

    func load() {
        guard !loaded else { return }
        loaded = true
        notes = Self.read(notesFolder)
    }

    /// Reads the Notebook from disk away from the main thread (at launch, so
    /// the first screen and Search don't wait on a thousand files). Anything
    /// that needs the notes sooner still reads them at once (`load`).
    func preload() async {
        guard !loaded else { return }
        if preloading == nil {
            let folder = notesFolder
            preloading = Task { [weak self] in
                let read = await Task.detached(priority: .userInitiated) { Self.read(folder) }.value
                guard let self, !self.loaded else { return }
                self.loaded = true
                self.notes = read
            }
        }
        await preloading?.value
    }

    nonisolated private static func read(_ folder: URL) -> [String: Note] {
        let decoder = JSONDecoder()
        var out: [String: Note] = [:]
        for url in LocalFiles.files(in: folder) {
            if let data = try? Data(contentsOf: url), let note = try? decoder.decode(Note.self, from: data) { out[note.id] = note }
        }
        return out
    }

    /// Notes in the list: pinned first, then the most recently changed.
    /// Sorted once per change, not every time a view asks.
    var list: [Note] {
        load()
        let notes = self.notes
        if let sortedList { return sortedList }
        let sorted = notes.values.filter { $0.trashedAt == nil }.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            return $0.modifiedAt > $1.modifiedAt
        }
        sortedList = sorted
        return sorted
    }

    /// The Notebook's search: notes whose title and text hold every word,
    /// in the list's order. A locked note matches on its title only.
    func matching(_ query: String) -> [Note] {
        let words = query.lowercased().split(separator: " ")
        guard !words.isEmpty else { return list }
        return list.filter { note in
            let markdown = note.isLocked ? "" : note.markdown
            let text: String
            if let kept = lowered[note.id], kept.title == note.title, kept.markdown == markdown {
                text = kept.text
            } else {
                text = "\(note.title) \(markdown)".lowercased()
                lowered[note.id] = (note.title, markdown, text)
            }
            return words.allSatisfy { text.contains($0) }
        }
    }

    func note(_ id: String) -> Note? {
        load()
        return notes[id]
    }

    private func write(_ note: Note) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try LocalFiles.write(try encoder.encode(note), to: noteFile(note.id))
        notes[note.id] = note
        onWrite?()
    }

    // MARK: Notes

    @discardableResult
    func create(markdown: String = "") throws -> Note {
        load()
        var note = Note(markdown: markdown)
        note.title = Note.title(from: markdown)
        try write(note)
        recordHistory(note)
        return note
    }

    /// Keeps a note's new text: the title follows its first line unless you named
    /// it, the revision goes up, and the change goes into its CRDT journal.
    func save(_ id: String, markdown: String, now: Double = LocalFiles.now()) throws {
        guard var note = note(id), !note.isLocked, note.markdown != markdown else { return }
        note.markdown = markdown
        if note.automaticTitle != false { note.title = Note.title(from: markdown) }
        note.modifiedAt = now
        note.revision += 1
        try write(note)
        recordHistory(note)
    }

    func setPinned(_ id: String, _ pinned: Bool) {
        guard var note = note(id) else { return }
        note.pinned = pinned
        try? write(note)
    }

    /// Moves a note to Recently Deleted, as the Mac does, and returns it for Undo.
    @discardableResult
    func trash(_ id: String) -> Note? {
        guard var note = note(id) else { return nil }
        let before = note
        note.trashedAt = LocalFiles.now()
        try? write(note)
        if let at = note.trashedAt, let onTrash { Task { await onTrash(note, at) } }
        return before
    }

    /// Puts a note back as it was (Undo); one back from Recently Deleted syncs so.
    func restore(_ note: Note) {
        let wasTrashed = notes[note.id]?.trashedAt != nil
        try? write(note)
        if wasTrashed, note.trashedAt == nil, let onTrash { Task { await onTrash(note, 0) } }
    }

    // MARK: History

    /// Records the note as stored into its journal, one note at a time, in order.
    private func recordHistory(_ note: Note) {
        guard !note.isLocked, note.kind == .classic else { return }
        let previous = journalQueue[note.id]
        journalQueue[note.id] = Task { [weak self] in
            await previous?.value
            await self?.adopt(note)
            await self?.onHistory?(note.id)
        }
    }

    /// Runs `work` in note `id`'s queue, after every save already queued.
    func queued(_ id: String, _ work: @escaping @MainActor () async -> Void) async {
        let previous = journalQueue[id]
        let task = Task { @MainActor in
            await previous?.value
            await work()
        }
        journalQueue[id] = task
        await task.value
    }

    func writeJournal(_ id: String, _ journal: NoteJournal) throws {
        try LocalFiles.write(try JSONEncoder().encode(journal), to: journalFile(id))
    }

    // MARK: Sync

    /// A note another device made, here under its id, empty until its history is merged.
    func adoptSynced(id: String, title: String) throws -> Note {
        load()
        if let existing = notes[id] { return existing }
        var note = Note(id: id)
        note.title = title.isEmpty ? "Untitled" : String(title.prefix(300))
        try write(note)
        return note
    }

    /// Keeps what a merge from another device made: its text (when it
    /// changed), a title given by hand there, and the journal that reaches
    /// it, so nothing here records it again or sends it back as new.
    func applySynced(_ id: String, markdown: String?, title: String?, named: Bool, journal: NoteJournal, now: Double = LocalFiles.now()) throws {
        guard var note = note(id), !note.isLocked else { return }
        var journal = journal
        if markdown != nil || (title != nil && title != note.title) {
            if let markdown { note.markdown = markdown }
            if let title {
                note.title = String(title.prefix(300))
                if named { note.automaticTitle = false }
            } else if note.automaticTitle != false {
                note.title = Note.title(from: note.markdown)
            }
            note.modifiedAt = now
            note.revision += 1
            try write(note)
        }
        journal.revision = note.revision
        try writeJournal(id, journal)
    }

    /// Moves a note to or from Recently Deleted because another device did,
    /// without telling sync again.
    func setTrashed(_ id: String, at: Double?) {
        guard var note = note(id), note.trashedAt != at else { return }
        note.trashedAt = at
        try? write(note)
    }

    private func adopt(_ note: Note) async {
        // A newer save already queued records the newer text.
        guard let current = notes[note.id], current.revision == note.revision, !current.isLocked else { return }
        let journal = self.journal(note.id)
        guard journal?.revision != note.revision || journal == nil else { return }
        do {
            let arguments: JSON = ["id": .string(note.id), "markdown": .string(note.markdown),
                                   "journal": try journal.map { try JSON(encoding: $0) } ?? .null, "revision": JSON(note.revision)]
            let result = try await ModuleHost.shared.call("phone-notes.js", "adopt", [arguments])
            let updated = try result["journal"].decode(NoteJournal.self)
            try LocalFiles.write(try JSONEncoder().encode(updated), to: journalFile(note.id))
        } catch {
            // The next save records the difference as one update (adoptStored's
            // fourth case), so a missed one loses nothing.
        }
    }

    /// Waits until every note's history is written (for tests and before sync).
    func settle() async {
        for task in journalQueue.values { await task.value }
    }

    func journal(_ id: String) -> NoteJournal? {
        guard let data = try? Data(contentsOf: journalFile(id)) else { return nil }
        return try? JSONDecoder().decode(NoteJournal.self, from: data)
    }

    // MARK: Locked notes

    private func keys() throws -> NoteKeys {
        if let keysValue { return keysValue }
        let made = try makeKeys(root.appendingPathComponent("lock-key"))
        keysValue = made
        return made
    }

    /// Locks a note: its text sealed with a new key, the key wrapped for this
    /// phone's key, the journal gone. Needs no Face ID. Returns the note's key,
    /// for locked notes already open (LockedNotes).
    @discardableResult
    func lock(_ id: String) throws -> SymmetricKey? {
        guard var note = note(id), !note.isLocked else { return nil }
        let key = SymmetricKey(size: .bits256)
        note.sealed = try NoteSeal.seal(note.markdown, key: key, noteID: id)
        note.wrappedKey = try keys().wrap(key)
        note.secured = true
        note.markdown = ""
        note.revision += 1
        try write(note)
        journalQueue[id] = nil
        LocalFiles.remove(journalFile(id))
        return key
    }

    /// Locked notes in the list (not in Recently Deleted), as the list orders them.
    var lockedList: [Note] { list.filter(\.isLocked) }

    /// Every locked note's key after one Face ID (or the passcode), by note id.
    /// The text stays sealed on disk; each note opens with its key (`open(_:key:)`).
    func openAll(reason: String = "Open your locked notes") async throws -> [String: SymmetricKey] {
        let locked = lockedList.filter { $0.wrappedKey != nil && $0.sealed != nil }
        guard !locked.isEmpty else { return [:] }
        let keys = try await keys().unwrapAll(locked.map { $0.wrappedKey! }, reason: reason)
        var out: [String: SymmetricKey] = [:]
        for (note, key) in zip(locked, keys) { if let key { out[note.id] = key } }
        return out
    }

    /// A locked note's text with a key already opened, without asking again.
    func open(_ id: String, key: SymmetricKey) throws -> Opened {
        guard let note = note(id), note.isLocked, let sealed = note.sealed else { throw NoteLockError.unavailable("that note isn't locked") }
        return Opened(markdown: try NoteSeal.open(sealed, key: key, noteID: id), key: key)
    }

    /// An open locked note: its text and the key that seals it again.
    struct Opened {
        var markdown: String
        var key: SymmetricKey
    }

    /// Opens a locked note with Face ID (or the passcode). The text stays sealed on disk.
    func open(_ id: String) async throws -> Opened {
        guard let note = note(id), note.isLocked, let sealed = note.sealed, let wrapped = note.wrappedKey else {
            throw NoteLockError.unavailable("that note isn't locked")
        }
        let key = try await keys().unwrap(wrapped, reason: "Open your locked note")
        return Opened(markdown: try NoteSeal.open(sealed, key: key, noteID: id), key: key)
    }

    /// Saves an open locked note's text, sealed again with its key.
    func saveLocked(_ id: String, markdown: String, key: SymmetricKey, now: Double = LocalFiles.now()) throws {
        guard var note = note(id), note.isLocked else { return }
        note.sealed = try NoteSeal.seal(markdown, key: key, noteID: id)
        if note.automaticTitle != false { note.title = Note.title(from: markdown) }
        note.modifiedAt = now
        note.revision += 1
        try write(note)
    }

    /// Takes the lock off an open note: its text back in the open, and a journal again.
    func removeLock(_ id: String, markdown: String) throws {
        guard var note = note(id), note.isLocked else { return }
        note.secured = nil
        note.sealed = nil
        note.wrappedKey = nil
        note.markdown = markdown
        note.revision += 1
        note.modifiedAt = LocalFiles.now()
        try write(note)
        recordHistory(note)
    }
}
