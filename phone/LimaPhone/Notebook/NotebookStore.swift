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

    private(set) var notes: [String: Note] = [:]
    @ObservationIgnored let root: URL
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var journalQueue: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var keysValue: NoteKeys?
    @ObservationIgnored var makeKeys: (URL) throws -> NoteKeys = { try DeviceNoteKeys.load(from: $0) }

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
        var out: [String: Note] = [:]
        for url in LocalFiles.files(in: notesFolder) {
            if let data = try? Data(contentsOf: url), let note = try? JSONDecoder().decode(Note.self, from: data) { out[note.id] = note }
        }
        notes = out
    }

    /// Notes in the list: pinned first, then the most recently changed.
    var list: [Note] {
        load()
        return notes.values.filter { $0.trashedAt == nil }.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            return $0.modifiedAt > $1.modifiedAt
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
        return before
    }

    func restore(_ note: Note) {
        try? write(note)
    }

    // MARK: History

    /// Records the note as stored into its journal, one note at a time, in order.
    private func recordHistory(_ note: Note) {
        guard !note.isLocked, note.kind == .classic else { return }
        let previous = journalQueue[note.id]
        journalQueue[note.id] = Task { [weak self] in
            await previous?.value
            await self?.adopt(note)
        }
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
    /// phone's key, the journal gone. Needs no Face ID.
    func lock(_ id: String) throws {
        guard var note = note(id), !note.isLocked else { return }
        let key = SymmetricKey(size: .bits256)
        note.sealed = try NoteSeal.seal(note.markdown, key: key, noteID: id)
        note.wrappedKey = try keys().wrap(key)
        note.secured = true
        note.markdown = ""
        note.revision += 1
        try write(note)
        journalQueue[id] = nil
        LocalFiles.remove(journalFile(id))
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
