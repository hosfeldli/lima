import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// "Show in Spotlight" for the notes you choose. Only notes you mark are
/// indexed, with their title and text; a note leaves Spotlight when you
/// unmark it, lock it, delete it or empty the Notebook. Locked notes and
/// canvases are never indexed. macOS keeps the index on this Mac.
///
/// The index belongs to Lima's helper app (`lima-helper.app`), so opening a
/// result starts the helper, which asks Lima to open the note
/// (`ShortcutsHost`, the `openNote` Shortcuts action). The runtime runs the
/// helper briefly for each change (`lima-host spotlight`); nothing runs
/// while Lima is closed.
struct SpotlightItem: Codable, Equatable, Sendable {
    var id: String
    var title: String
    var text: String
    var tags: [String]
}

/// One batch of changes for the helper: `lima-host spotlight` reads it as
/// JSON on standard input.
struct SpotlightChange: Codable, Equatable, Sendable {
    var add: [SpotlightItem] = []
    var remove: [String] = []
    var removeAll = false

    var isEmpty: Bool { add.isEmpty && remove.isEmpty && !removeAll }
}

protocol SpotlightIndexing: Sendable {
    func apply(_ change: SpotlightChange) async
}

/// Runs `lima-helper.app … spotlight` so the items belong to the helper.
struct HelperSpotlightIndexer: SpotlightIndexing {
    func apply(_ change: SpotlightChange) async {
        guard let helper = CodeTrust.helperExecutable, let input = try? JSONEncoder().encode(change) else { return }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: helper)
        process.arguments = ["spotlight"]
        let pipe = Pipe()
        process.standardInput = pipe
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return }
        pipe.fileHandleForWriting.write(input)
        try? pipe.fileHandleForWriting.close()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            process.terminationHandler = { _ in continuation.resume() }
            if !process.isRunning { process.terminationHandler = nil; continuation.resume() }
        }
    }
}

/// Which notes you chose, and changes waiting to reach Spotlight. Edits
/// are gathered for a few seconds so typing doesn't run the helper.
actor SpotlightNotes {
    static let settingsID = "spotlight.notes"
    private let store: EncryptedStore
    private let indexer: SpotlightIndexing
    private let delay: Duration
    private var chosen: Set<String>?
    private var pending = SpotlightChange()
    private var flushing: Task<Void, Never>?

    init(store: EncryptedStore, indexer: SpotlightIndexing = HelperSpotlightIndexer(), delay: Duration = .seconds(3)) {
        self.store = store
        self.indexer = indexer
        self.delay = delay
    }

    /// A note Spotlight may show: an ordinary, unlocked note not in the trash.
    static func indexable(_ note: Note) -> Bool {
        note.trashedAt == nil && note.secured != true && note.kind == .classic
    }

    static func item(_ note: Note) -> SpotlightItem {
        SpotlightItem(id: note.id, title: note.title, text: String(note.markdown.prefix(20_000)), tags: note.tags)
    }

    func ids() async -> Set<String> {
        if let chosen { return chosen }
        let saved = ((try? await store.get([String].self, collection: "settings", id: Self.settingsID)) ?? nil) ?? []
        // Another call may have loaded (and changed) the list while this read
        // waited; a late read never replaces it.
        if chosen == nil { chosen = Set(saved) }
        return chosen ?? []
    }

    private func save(_ ids: Set<String>) async throws {
        chosen = ids
        try await store.put(ids.sorted(), collection: "settings", id: Self.settingsID)
    }

    func contains(_ id: String) async -> Bool { await ids().contains(id) }

    /// Marks or unmarks a note. Refuses notes that can't be shown.
    func set(_ note: Note, on: Bool) async throws {
        var ids = await ids()
        if on {
            guard Self.indexable(note) else {
                throw BridgeError(.badRequest, note.secured == true ? "Locked notes stay out of Spotlight." : "Only notes (not canvases) can be in Spotlight.")
            }
            ids.insert(note.id)
            try await save(ids)
            queue(add: Self.item(note))
        } else {
            ids.remove(note.id)
            try await save(ids)
            queue(remove: note.id)
        }
        await flush()
    }

    /// A note changed or was deleted (`note` nil). A chosen note that is
    /// now locked, trashed or gone leaves Spotlight and your choice.
    func changed(_ note: Note?, id: String) async {
        guard await ids().contains(id) else { return }
        if let note, Self.indexable(note) {
            queue(add: Self.item(note))
        } else {
            var ids = await ids()
            ids.remove(id)
            try? await save(ids)
            queue(remove: id)
        }
        schedule()
    }

    /// At start: Spotlight matches your choices (a restored backup or a
    /// note changed elsewhere can't leave stale items behind). `considering`
    /// is the set chosen before `notes` was read, so a note marked while
    /// this runs (newer than the list) is never dropped.
    func resync(_ notes: [Note], considering: Set<String>? = nil) async {
        let considered: Set<String>
        if let considering { considered = considering } else { considered = await ids() }
        guard !considered.isEmpty else { return }
        let byID = Dictionary(notes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let gone = considered.filter { byID[$0].map(Self.indexable) != true }
        if !gone.isEmpty {
            var current = await ids()
            current.subtract(gone)
            try? await save(current)
        }
        // Everything chosen goes back in, after anything already waiting.
        let waiting = pending
        var change = SpotlightChange(add: considered.subtracting(gone).sorted().compactMap { byID[$0].map(Self.item) }, remove: [], removeAll: true)
        for item in waiting.add { change.add.removeAll { $0.id == item.id }; change.add.append(item) }
        change.remove = waiting.remove.filter { id in !change.add.contains { $0.id == id } }
        pending = change
        await flush()
    }

    /// Everything out of Spotlight, and every choice forgotten.
    func clear() async {
        try? await save([])
        pending = SpotlightChange(removeAll: true)
        await flush()
    }

    private func queue(add item: SpotlightItem) {
        pending.remove.removeAll { $0 == item.id }
        pending.add.removeAll { $0.id == item.id }
        pending.add.append(item)
    }

    private func queue(remove id: String) {
        pending.add.removeAll { $0.id == id }
        if !pending.remove.contains(id) { pending.remove.append(id) }
    }

    private func schedule() {
        guard flushing == nil else { return }
        flushing = Task { [delay] in
            try? await Task.sleep(for: delay)
            await self.flush()
        }
    }

    /// Sends what's waiting to Spotlight now.
    func flush() async {
        flushing?.cancel()
        flushing = nil
        let change = pending
        pending = SpotlightChange()
        guard !change.isEmpty else { return }
        await indexer.apply(change)
    }
}

extension Runtime {
    func registerSpotlight() {
        let spotlight = spotlightNotes
        Task { [notes] in
            await notes.onChange { note, id in Task { await spotlight.changed(note, id: id) } }
            // Choices first, then the notes, so a choice made meanwhile survives.
            let chosen = await spotlight.ids()
            await spotlight.resync(await notes.all(), considering: chosen)
        }
        register("notes.spotlight") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can choose what's in Spotlight, in Lima.") }
            let id = try params.string("id")
            if let on = params?["on"]?.boolValue {
                let note: Note
                do { note = try await self.notes.get(id) } catch { throw BridgeError(.badRequest, "That note is gone.") }
                try await spotlight.set(note, on: on)
            }
            return .object(["on": .bool(await spotlight.contains(id))])
        }
    }
}
