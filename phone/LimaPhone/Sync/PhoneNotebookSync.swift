import CryptoKit
import Foundation
import LimaRelay

/// The Notebook between the phone and your Macs, as the Macs' NotebookSync and
/// LimaNotebookSync send it: each note's Yjs updates, sealed with the Notebook's
/// key, appended to this phone's own log on the relay's "notebook" channel. The
/// other devices' logs are read and merged by Lima's own note-crdt (phone-notes.js
/// `merge`), so an edit here and one on a Mac to the same note merge instead of
/// one overwriting the other.
///
/// - Sent: after a note's history moves (each save), what's new since the journal's
///   `pushed`; a note moved to Recently Deleted, or back, as a record that
///   carries only that (`x`).
/// - Never sent or taken in: locked notes (as on the Mac, they stay on each
///   device) and canvases.
/// - Read: on launch, on coming to the front, when the relay says a log changed,
///   and once paired.
///
/// The cursors and the log's generation are in Application Support/Lima/Sync/
/// notebook.json with complete file protection.
@MainActor
final class PhoneNotebookSync {
    static let shared = PhoneNotebookSync(file: LocalFiles.root.appendingPathComponent("Sync/notebook.json"), sync: .shared, store: .shared)
    static let channel = "notebook"
    /// Past this the log is written again as each note's whole state.
    static let compactAfter = 4_000_000

    struct State: Codable, Equatable {
        var cursors: [String: String] = [:]
        var generation: String?
        var logBytes = 0
    }

    private let file: URL
    private let sync: PhoneSync
    private let store: NotebookStore
    private var state = State()
    private var loaded = false
    private var running: Task<Void, Never>?

    init(file: URL, sync: PhoneSync, store: NotebookStore) {
        self.file = file
        self.sync = sync
        self.store = store
        sync.onChange[Self.channel] = { [weak self] in await self?.pull() }
        sync.onPaired.append { [weak self] in await self?.joined() }
        sync.onTurnedOff.append { [weak self] in self?.forget() }
        sync.onKind.append { [weak self] kind, on in
            guard kind == "notebook", on else { return }
            await self?.joined()
        }
        store.onHistory = { [weak self] id in await self?.pushNow(id) }
        store.onTrash = { [weak self] note, at in await self?.sendTrash(note, at: at) }
    }

    private var on: Bool { sync.isOn("notebook") }

    private func load() {
        guard !loaded else { return }
        loaded = true
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode(State.self, from: data) { state = saved }
    }

    private func save() {
        if let data = try? JSONEncoder().encode(state) { try? LocalFiles.write(data, to: file) }
    }

    private func forget() {
        state = State()
        LocalFiles.remove(file)
    }

    private func serially(_ work: @escaping @MainActor () async -> Void) async {
        let previous = running
        let task = Task { @MainActor in
            await previous?.value
            await work()
        }
        running = task
        await task.value
    }

    /// Paired, or the Notebook switched on: every note's whole state as this
    /// phone's log (a new generation), then what the Macs have.
    func joined() async {
        load()
        state.cursors = [:]
        save()
        await snapshot()
        await pull()
    }

    // MARK: Sending

    private func syncable(_ note: Note) -> Bool { !note.isLocked && note.kind == .classic && note.trashedAt == nil }

    /// Sends what's new in note `id`'s history (in the note's own queue, after its save).
    private func pushNow(_ id: String) async {
        guard on, let note = store.note(id), syncable(note), let journal = store.journal(id), journal.revision == note.revision else { return }
        guard let out = try? await ModuleHost.shared.call("phone-notes.js", "outgoing", [["journal": try JSON(encoding: journal)]]),
              out["changed"].bool == true, let update = out["update"].string else { return }
        let record = NoteSyncRecord(n: id, u: update, t: note.title, a: LocalFiles.now(), d: sync.device)
        guard await write([record], replace: false) else { return }
        var sent = journal
        if let state = out["state"].string { sent.updates = [state] }
        sent.pushed = out["vector"].string
        try? store.writeJournal(id, sent)
        if state.logBytes > Self.compactAfter { await snapshot() }
    }

    /// A note moved to Recently Deleted here (`at`), or back from it (0).
    private func sendTrash(_ note: Note, at: Double) async {
        guard on, !note.isLocked, note.kind == .classic else { return }
        let record = NoteSyncRecord(n: note.id, u: NoteSyncRecord.emptyUpdate, t: note.title, x: at, a: LocalFiles.now(), d: sync.device)
        _ = await write([record], replace: false)
    }

    /// Every note's whole state, under a new generation.
    func snapshot() async {
        guard on else { return }
        await store.settle()
        var records: [NoteSyncRecord] = []
        var sent: [(String, NoteJournal)] = []
        for note in store.list where syncable(note) {
            guard let journal = store.journal(note.id), journal.revision == note.revision,
                  let out = try? await ModuleHost.shared.call("phone-notes.js", "outgoing", [["journal": try JSON(encoding: NoteJournal(updates: journal.updates))]]),
                  let whole = out["state"].string else { continue }
            records.append(NoteSyncRecord(n: note.id, u: whole, t: note.title, a: LocalFiles.now(), d: sync.device))
            var kept = journal
            kept.updates = [whole]
            kept.pushed = out["vector"].string
            sent.append((note.id, kept))
        }
        guard await write(records, replace: true) else { return }
        for (id, journal) in sent where store.journal(id)?.revision == journal.revision { try? store.writeJournal(id, journal) }
    }

    /// Appends sealed records to this phone's log. Returns whether they went.
    private func write(_ records: [NoteSyncRecord], replace: Bool) async -> Bool {
        load()
        guard sync.paired, let credentials = sync.credentials, let key = sync.notebookKey else { return false }
        var next = state
        if replace || next.generation == nil {
            next.generation = UUID().uuidString
            next.logBytes = 0
        }
        do {
            // Nothing to send: a new generation is only noted here, and its
            // first batch replaces the old log, as on the Mac.
            let frames = try records.map { RelayFrames.frame(try RelaySyncKeys.seal(try JSONEncoder().encode($0), key)) }
            if !frames.isEmpty { next.logBytes += try await sync.transport.appendFrames(credentials, channel: Self.channel, device: sync.device,
                                                                    generation: next.generation!, frames: frames)
                sync.report(nil) }
        } catch {
            sync.report(error)
            return false
        }
        guard sync.paired else { return false }
        state.generation = next.generation
        state.logBytes = next.logBytes
        save()
        return true
    }

    // MARK: Reading

    /// Reads the other devices' logs and merges them into the notes they're for.
    func pull() async {
        load()
        // Paired before the Notebook synced (or its first log never went): send it whole once.
        if on, state.generation == nil { await snapshot() }
        await serially { [weak self] in await self?.pullNow() }
    }

    private func pullNow() async {
        load()
        guard on, let credentials = sync.credentials, let key = sync.notebookKey else { return }
        let streams: [RelayStream]
        do {
            streams = try await sync.transport.readAll(credentials, channel: Self.channel, cursors: state.cursors)
            sync.report(nil)
        } catch {
            sync.report(error)
            return
        }
        let mine = credentials.handle(sync.device)
        var byNote: [String: [NoteSyncRecord]] = [:]
        var order: [String] = []
        var cursors = state.cursors
        for stream in streams where stream.device != mine {
            for box in RelayFrames.unframe(stream.frames).records {
                // A record sealed with another key (an old sync) is skipped, not fatal.
                guard let plain = try? RelaySyncKeys.open(box, key), let record = try? JSONDecoder().decode(NoteSyncRecord.self, from: plain),
                      LocalFiles.safeID(record.n) else { continue }
                if byNote[record.n] == nil { order.append(record.n) }
                byNote[record.n, default: []].append(record)
            }
            cursors[stream.device] = "\(stream.generation):\(stream.next)"
        }
        for id in order {
            guard let list = byNote[id] else { continue }
            await store.queued(id) { [weak self] in await self?.merge(id, list) }
        }
        guard sync.paired else { return }
        state.cursors = cursors
        save()
    }

    /// Merges one note's records, as the Mac's mergeRecords does, and takes its
    /// newest move to or from Recently Deleted.
    private func merge(_ id: String, _ list: [NoteSyncRecord]) async {
        // What's typed in an open editor is saved first, so it merges too.
        store.flush(id)
        let moved = list.filter { $0.x != nil }.max { $0.a < $1.a }
        let updates = list.filter { $0.x == nil }.map(\.u)
        var note = store.note(id)
        if note?.isLocked == true || note?.kind == .canvas { return }
        let made = note == nil
        if note == nil {
            // Deleted on another device before this phone ever had it: nothing to make.
            if let moved, moved.x ?? 0 > 0, updates.isEmpty { return }
            guard !updates.isEmpty else { return }
            note = try? store.adoptSynced(id: id, title: list.last?.t ?? "")
        }
        guard var current = note else { return }
        let editedHere = made ? 0 : current.modifiedAt
        if let trashed = current.trashedAt {
            // Back from Recently Deleted on another device after it went there here.
            guard let moved, moved.x == 0, moved.a > trashed else { return }
            store.setTrashed(id, at: nil)
            current.trashedAt = nil
        }
        if !updates.isEmpty {
            let fresh = store.journal(id) == nil && current.markdown.isEmpty && current.revision == 0
            let arguments: JSON = ["id": .string(id), "markdown": .string(current.markdown), "updates": .array(updates.map(JSON.string)),
                                   "journal": (try? store.journal(id).map { try JSON(encoding: $0) }) ?? .null, "fresh": .bool(fresh)]
            guard let result = try? await ModuleHost.shared.call("phone-notes.js", "merge", [arguments]),
                  let journal = try? result["journal"].decode(NoteJournal.self) else { return }
            // The newest rename made by hand on another device (the phone renames nothing itself).
            let named = list.filter { $0.s == true && $0.t?.isEmpty == false }.max { $0.a < $1.a }
            var title: String?
            if let named, named.t != current.title { title = named.t }
            else if current.markdown.isEmpty, let last = list.last?.t, !last.isEmpty, last != current.title { title = last }
            try? store.applySynced(id, markdown: result["markdown"].string, title: title, named: named != nil && title != nil, journal: journal)
        }
        // Moved to Recently Deleted on another device, unless it was changed here since.
        if let moved, let at = moved.x, at > 0, store.note(id)?.trashedAt == nil, editedHere <= moved.a {
            store.setTrashed(id, at: at)
        }
    }
}
