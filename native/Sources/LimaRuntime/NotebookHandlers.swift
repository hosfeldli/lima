import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// Notebook state that lives only while the runtime runs: the key that
/// locked notes are wrapped for, and which web addresses notes mention.
actor NotebookState {
    static let secureKeyID = "notes.secureKey"
    private var keys: SecureNoteKeys?
    private var addressIndex: [String: [String]]?

    /// Tests put software keys here; Lima makes a Secure Enclave key the
    /// first time you lock a note.
    func useKeys(_ keys: SecureNoteKeys) { self.keys = keys }

    func secureKeys(_ store: EncryptedStore) async throws -> SecureNoteKeys {
        if let keys { return keys }
        let saved = try await store.get(Data.self, collection: "settings", id: Self.secureKeyID)
        let made = try EnclaveSecureNoteKeys(handle: saved)
        if saved == nil { try await store.put(made.handle, collection: "settings", id: Self.secureKeyID) }
        keys = made
        return made
    }

    func invalidateAddresses() { addressIndex = nil }

    /// Note ids by the web addresses they mention, built once and rebuilt
    /// after a note changes.
    func notes(for url: String, all: () async -> [Note]) async -> [String] {
        guard let wanted = NoteRelations.addresses(in: url).first else { return [] }
        if addressIndex == nil {
            var index: [String: [String]] = [:]
            for note in await all() where note.trashedAt == nil && note.secured != true {
                for address in NoteRelations.addresses(in: note.searchableText) { index[address, default: []].append(note.id) }
            }
            addressIndex = index
        }
        return addressIndex?[wanted] ?? []
    }
}

/// A passage you highlighted on a web page, anchored the W3C way: the
/// exact text with what comes before and after it, and its position in the
/// page's text. `page` is the address without its fragment.
struct WebHighlight: Codable, Equatable, Sendable {
    var id: String
    var page: String
    var title: String
    var exact: String
    var prefix: String
    var suffix: String
    var start: Int
    var end: Int
    var color: String
    /// Your annotation, if you wrote one.
    var note: String
    var createdAt: Double
    var modifiedAt: Double
}

struct NoteDraft: Codable, Equatable, Sendable {
    var id: String
    var revision: Int
    var markdown: String
    var title: String
    var at: Double
}

extension Runtime {
    static let highlightsCollection = "webHighlights"
    static let draftsCollection = "noteDrafts"

    func registerNotebook() {
        let state = notebookState
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, in Lima.") }
        }
        @Sendable func noteError<T>(_ body: () async throws -> T) async throws -> T {
            do { return try await body() }
            catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
            catch let error as SecureNoteError { throw BridgeError(error == .cancelled ? .notAuthorized : .badRequest, error.description) }
        }
        Task { [notes] in await notes.onChange { _, _ in Task { await state.invalidateAddresses() } } }

        // MARK: Versions

        register("notes.history") { [unowned self] params, context in
            try userOnly(context)
            return try await noteError { try JSONValue.from(try await self.notes.history(try params.string("id"))) }
        }
        register("notes.version") { [unowned self] params, context in
            try userOnly(context)
            guard let revision = params?["revision"]?.intValue else { throw BridgeError(.badRequest, "revision is required") }
            guard let version = try await self.notes.version(try params.string("id"), revision: revision) else { throw BridgeError(.badRequest, "That version is gone.") }
            return try JSONValue.from(version)
        }
        register("notes.restoreVersion") { [unowned self] params, context in
            try userOnly(context)
            guard let revision = params?["revision"]?.intValue else { throw BridgeError(.badRequest, "revision is required") }
            return try await noteError { try JSONValue.from(try await self.notes.restoreVersion(try params.string("id"), revision: revision)) }
        }

        // MARK: Locked notes

        register("notes.secure") { [unowned self] params, context in
            try userOnly(context)
            let keys = try await state.secureKeys(self.store)
            return try await noteError { try JSONValue.from(try await self.notes.secure(try params.string("id"), keys: keys)) }
        }
        register("notes.open") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            let title = try await self.notes.get(id).title
            let keys = try await state.secureKeys(self.store)
            // Lima's unlock card, over the window that asked, names the note.
            let frame = params?["frame"].flatMap { try? $0.decode(as: UnlockCard.Frame.self) }
            (keys as? EnclaveSecureNoteKeys)?.presence = CardPresence(data: self.paths.data, purpose: .note, detail: "Touch ID to open “\(title)”.", frame: frame)
            return try await noteError { try JSONValue.from(try await self.notes.open(id, keys: keys, reason: "open “\(title)”")) }
        }
        register("notes.relock") { [unowned self] params, context in
            try userOnly(context)
            await self.notes.relock(params.optionalString("id"))
            return .null
        }
        register("notes.unsecure") { [unowned self] params, context in
            try userOnly(context)
            return try await noteError { try JSONValue.from(try await self.notes.unsecure(try params.string("id"))) }
        }

        // MARK: Unsaved drafts

        // What the editor couldn't save (a conflict, a failed save, the tab
        // closing mid-save), kept encrypted until the note opens again.
        register("notes.draft.put") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard await !self.notes.isSecured(id) else { throw BridgeError(.badRequest, "Locked notes keep no drafts.") }
            let markdown = try params.string("markdown")
            guard markdown.utf8.count <= 4_000_000 else { throw BridgeError(.badRequest, "That draft is too long.") }
            let draft = NoteDraft(id: id, revision: params?["revision"]?.intValue ?? 0, markdown: markdown,
                                  title: String((params.optionalString("title") ?? "").prefix(300)), at: Note.now())
            try await self.store.put(draft, collection: Self.draftsCollection, id: id)
            return .null
        }
        register("notes.draft.get") { [unowned self] params, context in
            try userOnly(context)
            return try await self.store.get(NoteDraft.self, collection: Self.draftsCollection, id: try params.string("id")).map { try JSONValue.from($0) } ?? .null
        }
        register("notes.draft.clear") { [unowned self] params, context in
            try userOnly(context)
            try await self.store.delete(collection: Self.draftsCollection, id: try params.string("id"))
            return .null
        }

        // MARK: Links

        register("notes.merge") { [unowned self] params, context in
            try userOnly(context)
            let changed = try await noteError { try await self.notes.merge(try params.string("from"), into: try params.string("into")) }
            return .object(["changed": .array(changed.map { .string($0) })])
        }
        register("notes.brokenLinks") { [unowned self] params, context in
            try userOnly(context)
            return try JSONValue.from(NoteRelations.brokenLinks(among: await self.notes.all(), only: params.optionalString("id")))
        }
        register("notes.forURL") { [unowned self] params, context in
            try userOnly(context)
            let ids = await state.notes(for: try params.string("url")) { await self.notes.all() }
            var out: [JSONValue] = []
            for id in ids.prefix(20) {
                guard let note = try? await self.notes.get(id), note.trashedAt == nil else { continue }
                out.append(.object(["id": .string(note.id), "title": .string(note.title), "modifiedAt": .number(note.modifiedAt)]))
            }
            return .array(out)
        }

        // MARK: Web highlights

        register("highlights.pages") { [unowned self] _, context in
            try userOnly(context)
            let all = try await self.store.all(WebHighlight.self, collection: Self.highlightsCollection)
            return .array(Set(all.map(\.page)).sorted().map { .string($0) })
        }
        register("highlights.list") { [unowned self] params, context in
            try userOnly(context)
            let page = params.optionalString("page")
            let all = try await self.store.all(WebHighlight.self, collection: Self.highlightsCollection)
            return try JSONValue.from(all.filter { page == nil || $0.page == page }.sorted { $0.createdAt < $1.createdAt })
        }
        register("highlights.put") { [unowned self] params, context in
            try userOnly(context)
            var highlight = try params.decode("highlight", as: WebHighlight.self)
            guard highlight.page.hasPrefix("https://") || highlight.page.hasPrefix("http://") else {
                throw BridgeError(.badRequest, "Only web pages can be highlighted.")
            }
            guard !highlight.exact.isEmpty, highlight.exact.count <= 10_000, highlight.note.count <= 20_000 else {
                throw BridgeError(.badRequest, "That highlight is empty or too long.")
            }
            highlight.prefix = String(highlight.prefix.suffix(64))
            highlight.suffix = String(highlight.suffix.prefix(64))
            highlight.title = String(highlight.title.prefix(300))
            highlight.modifiedAt = Note.now()
            if highlight.createdAt <= 0 { highlight.createdAt = highlight.modifiedAt }
            try await self.store.put(highlight, collection: Self.highlightsCollection, id: highlight.id)
            self.broadcast("highlights.changed", .object(["page": .string(highlight.page)]))
            return try JSONValue.from(highlight)
        }
        register("highlights.delete") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            let existing = try await self.store.get(WebHighlight.self, collection: Self.highlightsCollection, id: id)
            try await self.store.delete(collection: Self.highlightsCollection, id: id)
            self.broadcast("highlights.changed", .object(["page": .string(existing?.page ?? "")]))
            return try existing.map { try JSONValue.from($0) } ?? .null
        }
    }
}
