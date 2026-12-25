import Foundation
import Observation

/// The Cookbook on this phone: one file per recipe under Application Support/Lima/
/// Cookbook/recipes, each the record exactly as Lima's cookbook.sys.mjs makes it and
/// the Mac's Cookbook.swift keeps it:
///
///     { id, title, chapter, drawing, note, photo, recipe (recipe.sys.mjs recipeFrom),
///       state: { servings, system: "grams" | "cups", checked, done, order },
///       savedAt, updatedAt, cookedAt, fromNote }
///
/// Fields the phone doesn't know are kept as they are, so a record from the Mac
/// comes back unchanged. The shopping list is its own small file.
@Observable
@MainActor
final class CookbookStore {
    static let shared = CookbookStore(root: LocalFiles.root.appendingPathComponent("Cookbook", isDirectory: true))

    /// Recipes by id.
    private(set) var records: [String: JSON] = [:] {
        didSet { version &+= 1; sorted = nil }
    }
    /// Goes up with every change to `records`, so Search's index knows when to look again.
    @ObservationIgnored private(set) var version = 0
    @ObservationIgnored private var sorted: [JSON]?
    @ObservationIgnored private var preloading: Task<Void, Never>?
    /// Recipes on the shopping list (ids, in the order added), and lines ticked off.
    private(set) var shopping = Shopping()

    struct Shopping: Codable, Equatable {
        var recipes: [String] = []
        var checked: [String] = []
    }

    @ObservationIgnored let root: URL
    @ObservationIgnored private var loaded = false
    /// Sync (PhoneRecordSync): told after a recipe is kept, changed or removed here.
    @ObservationIgnored var onChange: (@MainActor () -> Void)?

    init(root: URL) {
        self.root = root
    }

    private var recipesFolder: URL { root.appendingPathComponent("recipes", isDirectory: true) }
    private var shoppingFile: URL { root.appendingPathComponent("shopping.json") }
    private func file(_ id: String) -> URL { recipesFolder.appendingPathComponent("\(id).json") }

    /// Reads the Cookbook from disk the first time it's needed.
    func load() {
        guard !loaded else { return }
        loaded = true
        let (read, list) = Self.read(recipesFolder, shoppingFile)
        records = read
        if let list { shopping = list }
    }

    /// Reads the Cookbook from disk away from the main thread (at launch).
    /// Anything that needs it sooner still reads it at once (`load`).
    func preload() async {
        guard !loaded else { return }
        if preloading == nil {
            let folder = recipesFolder, list = shoppingFile
            preloading = Task { [weak self] in
                let (read, shopping) = await Task.detached(priority: .userInitiated) { Self.read(folder, list) }.value
                guard let self, !self.loaded else { return }
                self.loaded = true
                self.records = read
                if let shopping { self.shopping = shopping }
            }
        }
        await preloading?.value
    }

    nonisolated private static func read(_ folder: URL, _ shoppingFile: URL) -> ([String: JSON], Shopping?) {
        var out: [String: JSON] = [:]
        for url in LocalFiles.files(in: folder) {
            // One file that can't be read doesn't hide the rest.
            if let record = LocalFiles.read(url), let id = record["id"].string { out[id] = record }
        }
        let list = (try? Data(contentsOf: shoppingFile)).flatMap { try? JSONDecoder().decode(Shopping.self, from: $0) }
        return (out, list)
    }

    /// Newest first, as the Cookbook lists them. Sorted once per change.
    var newestFirst: [JSON] {
        load()
        let records = self.records
        if let sorted { return sorted }
        let made = records.values.sorted { ($0["updatedAt"].number ?? 0) > ($1["updatedAt"].number ?? 0) }
        sorted = made
        return made
    }

    func record(_ id: String) -> JSON? {
        load()
        return records[id]
    }

    /// The saved recipe that came from `url`, if there is one.
    func record(fromPage url: String) -> JSON? {
        load()
        guard !url.isEmpty else { return nil }
        let key = Self.pageKey(url)
        return records.values.first { Self.pageKey($0["recipe"]["source"]["url"].textValue) == key }
    }

    static func pageKey(_ url: String) -> String {
        guard var parts = URLComponents(string: url) else { return url }
        parts.fragment = nil
        parts.host = parts.host?.replacingOccurrences(of: "www.", with: "")
        parts.scheme = "https"
        return parts.string ?? url
    }

    /// Keeps a record, as the Mac's Cookbook.put does: a valid id, a title, the
    /// time first saved kept, the time changed set now.
    @discardableResult
    func put(_ value: JSON, now: Double = LocalFiles.now()) throws -> JSON {
        load()
        guard var record = value.objectValue, let id = record["id"]?.string, LocalFiles.safeID(id) else {
            throw StoreError.invalid("That recipe's id isn't valid.")
        }
        guard record["recipe"]?.objectValue != nil else { throw StoreError.invalid("A recipe needs its ingredients and steps.") }
        let title = (record["title"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        record["title"] = .string(String((title.isEmpty ? "Recipe" : title).prefix(300)))
        record["savedAt"] = record["savedAt"].flatMap { $0.isNull ? nil : $0 } ?? records[id]?["savedAt"] ?? .number(now)
        record["updatedAt"] = .number(now)
        let saved = JSON.object(record)
        try LocalFiles.write(saved, to: file(id))
        records[id] = saved
        onChange?()
        return saved
    }

    /// Changes a saved recipe (its state, note or chapter) and keeps it.
    func update(_ id: String, _ change: (inout JSON) -> Void) {
        guard var record = record(id) else { return }
        change(&record)
        _ = try? put(record)
    }

    /// A recipe found on a page, saved as Lima's cookbook module makes the record.
    @discardableResult
    func save(recipe: JSON) async throws -> JSON {
        if let saved = record(fromPage: recipe["source"]["url"].textValue) { return saved }
        let record = try await ModuleHost.shared.call("phone-cookbook.js", "record", [recipe, .number(LocalFiles.now())])
        return try put(record)
    }

    /// Removes a recipe and returns it, so Undo can put it back as it was.
    @discardableResult
    func delete(_ id: String) -> JSON? {
        let existing = record(id)
        LocalFiles.remove(file(id))
        records[id] = nil
        if shopping.recipes.contains(id) { setShopping { $0.recipes.removeAll { $0 == id } } }
        onChange?()
        return existing
    }

    /// Puts back a recipe exactly as it was (Undo).
    func restore(_ record: JSON) {
        guard let id = record["id"].string, LocalFiles.safeID(id) else { return }
        try? LocalFiles.write(record, to: file(id))
        records[id] = record
        onChange?()
    }

    /// A recipe as another device kept it (nil: it deleted it), as the Mac's
    /// Cookbook.adopt takes it: a valid id and a recipe, stored as it came,
    /// its times untouched, and sync not told again. Returns whether anything changed.
    @discardableResult
    func adoptSynced(_ id: String, _ value: JSON?) -> Bool {
        load()
        guard LocalFiles.safeID(id) else { return false }
        guard var record = value?.objectValue else {
            guard records[id] != nil else { return false }
            LocalFiles.remove(file(id))
            records[id] = nil
            if shopping.recipes.contains(id) { setShopping { $0.recipes.removeAll { $0 == id } } }
            return true
        }
        guard record["id"]?.string == id, record["recipe"]?.objectValue != nil else { return false }
        let title = (record["title"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        record["title"] = .string(String((title.isEmpty ? "Recipe" : title).prefix(300)))
        let kept = JSON.object(record)
        guard records[id] != kept, (try? LocalFiles.write(kept, to: file(id))) != nil else { return false }
        records[id] = kept
        return true
    }

    // MARK: Shopping list

    func setShopping(_ change: (inout Shopping) -> Void) {
        load()
        change(&shopping)
        if let data = try? JSONEncoder().encode(shopping) { try? LocalFiles.write(data, to: shoppingFile) }
    }

    func isShopping(_ id: String) -> Bool { shopping.recipes.contains(id) }

    func toggleShopping(_ id: String) {
        setShopping { list in
            if list.recipes.contains(id) { list.recipes.removeAll { $0 == id } } else { list.recipes.append(id) }
        }
    }
}

enum StoreError: LocalizedError {
    case invalid(String)
    var errorDescription: String? { if case .invalid(let message) = self { message } else { nil } }
}
