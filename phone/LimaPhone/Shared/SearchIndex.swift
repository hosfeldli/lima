import Foundation

/// Search's copy of your notes, recipes and lessons inside the module host
/// (phone-search.js `update`), so a keystroke sends only the words typed and
/// the Macs' pages instead of every note's text and every recipe. Only what
/// changed since the last search goes across (the stores' `version`s say when
/// to look). Ranking is still phone-search.js over Lima's own search-ranking,
/// search-teach and cookbook search: `search` gives exactly what `rank` gives
/// for the same things.
@MainActor
final class SearchIndex {
    static let shared = SearchIndex()

    let notebook: NotebookStore
    let cookbook: CookbookStore
    let lessons: SearchLessons

    init(notebook: NotebookStore = .shared, cookbook: CookbookStore = .shared, lessons: SearchLessons = .shared) {
        self.notebook = notebook
        self.cookbook = cookbook
        self.lessons = lessons
    }

    /// What Search shows for a query: rows in three groups.
    struct Ranked: Decodable, Equatable {
        var notes: [SearchModel.Row] = []
        var recipes: [SearchModel.Row] = []
        var pages: [SearchModel.Row] = []
        var offerTeach: Bool?
        var stale: Bool?

        init() {}

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            notes = try container.decodeIfPresent([SearchModel.Row].self, forKey: .notes) ?? []
            recipes = try container.decodeIfPresent([SearchModel.Row].self, forKey: .recipes) ?? []
            pages = try container.decodeIfPresent([SearchModel.Row].self, forKey: .pages) ?? []
            offerTeach = try container.decodeIfPresent(Bool.self, forKey: .offerTeach)
            stale = try container.decodeIfPresent(Bool.self, forKey: .stale)
        }

        private enum CodingKeys: String, CodingKey { case notes, recipes, pages, offerTeach, stale }
    }

    /// The note as the index keeps it (a locked note has no text).
    private struct Sent: Equatable {
        var title: String
        var text: String
        var modifiedAt: Double
    }

    /// Names the index in the module host; a new one starts it empty.
    private var generation = UUID().uuidString
    private var sentNotes: [String: Sent] = [:]
    private var sentNoteOrder: [String] = []
    private var sentRecipes: [String: JSON] = [:]
    private var sentRecipeOrder: [String] = []
    private var seen: (notes: Int, recipes: Int, lessons: Int)?

    /// Forgets what was sent: the next call sends everything under a new generation.
    func reset() {
        generation = UUID().uuidString
        sentNotes = [:]
        sentNoteOrder = []
        sentRecipes = [:]
        sentRecipeOrder = []
        seen = nil
    }

    /// What changed since the last call, for phone-search.js `update`; nil when nothing did.
    func changes() -> JSON? {
        // The stores' first read bumps their versions; read them before comparing.
        notebook.load()
        cookbook.load()
        let now = (notebook.version, cookbook.version, lessons.version)
        if let seen, seen == now { return nil }
        let notes = notebook.list.filter { $0.kind == .classic }
        let records = cookbook.newestFirst
        var out: [String: JSON] = ["generation": .string(generation)]

        var upserts: [JSON] = []
        var current: [String: Sent] = [:]
        current.reserveCapacity(notes.count)
        for note in notes {
            let sent = Sent(title: note.title, text: note.isLocked ? "" : note.markdown, modifiedAt: note.modifiedAt)
            current[note.id] = sent
            if sentNotes[note.id] != sent {
                upserts.append(["id": .string(note.id), "title": .string(sent.title), "text": .string(sent.text), "modifiedAt": .number(sent.modifiedAt)])
            }
        }
        let removed = sentNotes.keys.filter { current[$0] == nil }
        let order = notes.map(\.id)
        if !upserts.isEmpty { out["notes"] = .array(upserts) }
        if !removed.isEmpty { out["removedNotes"] = .array(removed.map(JSON.string)) }
        if order != sentNoteOrder { out["noteOrder"] = .array(order.map(JSON.string)) }
        sentNotes = current
        sentNoteOrder = order

        var recipeUpserts: [JSON] = []
        var currentRecipes: [String: JSON] = [:]
        currentRecipes.reserveCapacity(records.count)
        for record in records {
            guard let id = record["id"].string else { continue }
            currentRecipes[id] = record
            if sentRecipes[id] != record { recipeUpserts.append(record) }
        }
        let removedRecipes = sentRecipes.keys.filter { currentRecipes[$0] == nil }
        let recipeOrder = records.compactMap { $0["id"].string }
        if !recipeUpserts.isEmpty { out["recipes"] = .array(recipeUpserts) }
        if !removedRecipes.isEmpty { out["removedRecipes"] = .array(removedRecipes.map(JSON.string)) }
        if recipeOrder != sentRecipeOrder { out["recipeOrder"] = .array(recipeOrder.map(JSON.string)) }
        sentRecipes = currentRecipes
        sentRecipeOrder = recipeOrder

        if seen?.lessons != now.2 { out["lessons"] = .array(lessons.lessons) }
        seen = now
        return .object(out)
    }

    /// The last call in flight: calls go to the module host one after another,
    /// so an update encoded away from the main thread never arrives after a
    /// search that counts on it.
    private var tail: Task<Void, Never>?

    private func serial<T: Sendable>(_ work: @escaping @MainActor () async throws -> T) async throws -> T {
        let previous = tail
        let task = Task { @MainActor in
            await previous?.value
            return try await work()
        }
        tail = Task { _ = try? await task.value }
        return try await task.value
    }

    /// Sends what changed, ahead of the first keystroke (Search coming on screen).
    func prime() async {
        await notebook.preload()
        await cookbook.preload()
        _ = try? await serial { [self] in
            guard let update = changes() else { return }
            do {
                _ = try await ModuleHost.shared.callText("phone-search.js", "update", arguments: await Self.encode([update]))
            } catch {
                reset()
            }
        }
    }

    /// Your notes, recipes and `tabs` (the Macs' pages) ranked for `query`.
    func search(_ query: String, tabs: [JSON], now: Double = LocalFiles.now(), limit: Int = 8) async throws -> Ranked {
        try await serial { [self] in try await rank(query, tabs: tabs, now: now, limit: limit) }
    }

    /// The Cookbook's own search over the same recipes: ids, best first.
    func cookbookSearch(_ query: String, limit: Int = 40) async throws -> [String] {
        try await serial { [self] in try await findRecipes(query, limit: limit) }
    }

    private func rank(_ query: String, tabs: [JSON], now: Double, limit: Int) async throws -> Ranked {
        for _ in 0..<2 {
            var request: JSON = ["generation": .string(generation), "query": .string(query), "tabs": .array(tabs),
                                 "now": .number(now), "limit": JSON(limit)]
            let update = changes()
            if let update { request["update"] = update }
            let text: String
            do {
                text = try await ModuleHost.shared.callText("phone-search.js", "search", arguments: await Self.encode([request], big: update != nil))
            } catch {
                // What was sent may not have arrived: send it all next time.
                reset()
                throw error
            }
            let ranked = try JSONDecoder().decode(Ranked.self, from: Data(text.utf8))
            // The module host started again (WebKit ended its page): send it all.
            if ranked.stale == true { reset(); continue }
            return ranked
        }
        throw ModuleHost.Failure.badResult
    }

    private func findRecipes(_ query: String, limit: Int) async throws -> [String] {
        struct Hit: Decodable { var id: String }
        for _ in 0..<2 {
            var request: JSON = ["generation": .string(generation), "query": .string(query), "limit": JSON(limit)]
            let update = changes()
            if let update { request["update"] = update }
            let text: String
            do {
                text = try await ModuleHost.shared.callText("phone-search.js", "cookbook", arguments: await Self.encode([request], big: update != nil))
            } catch {
                reset()
                throw error
            }
            if text.hasPrefix("{") { reset(); continue }
            return try JSONDecoder().decode([Hit].self, from: Data(text.utf8)).map(\.id)
        }
        throw ModuleHost.Failure.badResult
    }

    /// JSON text for the module host; a big payload (everything, the first
    /// time) is encoded away from the main thread.
    private static func encode(_ arguments: [JSON], big: Bool = true) async -> String {
        guard big else { return JSON.array(arguments).text }
        return await Task.detached(priority: .userInitiated) { JSON.array(arguments).text }.value
    }
}
