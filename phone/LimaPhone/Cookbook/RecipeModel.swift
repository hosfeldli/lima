import Foundation
import Observation

/// What the recipe view and cooking mode show, worked out by Lima's own recipe
/// modules (phone-cookbook.js `view`): amounts scaled to the servings wanted and in
/// grams or cups, the steps with their timers, the order of the recipe's parts.
struct RecipeFacts: Decodable, Equatable {
    struct Source: Decodable, Equatable { var url: String?; var site: String? }
    struct Ingredient: Decodable, Equatable, Identifiable {
        var group: String?
        var index: Int?
        var amount: String?
        var name: String?
        var gentle: Bool?
        var swap: String?
        var id: String { index.map { "i\($0)" } ?? "g\(group ?? "")" }
    }
    struct Timer: Decodable, Equatable, Hashable {
        /// Its place in the step's own times, unfiltered: its sync id with the recipe and step.
        var index: Int
        var seconds: Int
        var maxSeconds: Int?
        var label: String
        var typical: Bool
        var passive: Bool
    }
    struct Step: Decodable, Equatable, Identifiable {
        var index: Int
        var text: String
        var section: String
        var timers: [Timer]
        var id: Int { index }
    }

    var id: String
    var title: String
    var facts: String
    var description: String
    var image: String
    var source: Source
    var author: String
    var written: Int
    var servings: Int
    var system: String
    var ingredients: [Ingredient]
    var steps: [Step]
    var sequence: [Int]
    var parts: String

    var imageURL: URL? { image.isEmpty ? nil : URL(string: image) }
    var sourceURL: URL? { source.url.flatMap { $0.isEmpty ? nil : URL(string: $0) } }
    var scaled: Bool { servings != written }
    /// Steps in the order cooking mode takes them.
    var cookingOrder: [Step] {
        let byIndex = Dictionary(uniqueKeysWithValues: steps.map { ($0.index, $0) })
        let ordered = sequence.compactMap { byIndex[$0] }
        return ordered.count == steps.count ? ordered : steps
    }
}

/// One recipe on screen: a saved Cookbook record, or one just found on a page and
/// not saved yet. Changes to a saved one (servings, measures, ticks, your note)
/// are kept at once; an unsaved one keeps them until it's saved.
@Observable
@MainActor
final class RecipeModel {
    private(set) var record: JSON
    private(set) var facts: RecipeFacts?
    private(set) var failure: String?
    /// Whether the record is in the Cookbook.
    private(set) var saved: Bool
    @ObservationIgnored private let store: CookbookStore
    @ObservationIgnored private var generation = 0

    init(record: JSON, saved: Bool, store: CookbookStore = .shared) {
        self.record = record
        self.saved = saved
        self.store = store
    }

    /// A saved recipe by id.
    convenience init?(id: String, store: CookbookStore = .shared) {
        guard let record = store.record(id) else { return nil }
        self.init(record: record, saved: true, store: store)
    }

    var id: String { record["id"].textValue }
    var state: JSON { record["state"] }
    var checked: Set<Int> { Set(state["checked"].items.compactMap(\.int)) }
    var done: Set<Int> { Set(state["done"].items.compactMap(\.int)) }
    var note: String { record["note"].textValue }

    /// Works out what to show, again after each change.
    func refresh() async {
        generation += 1
        let mine = generation
        do {
            let value = try await ModuleHost.shared.call("phone-cookbook.js", "view", [record], as: RecipeFacts.self)
            // A newer change may have finished first.
            guard mine == generation else { return }
            facts = value
            failure = nil
        } catch {
            guard mine == generation else { return }
            failure = error.localizedDescription
        }
    }

    private func change(redraw: Bool = true, _ edit: (inout JSON) -> Void) {
        var next = record
        edit(&next)
        record = next
        if saved, let kept = try? store.put(next) { record = kept }
        if redraw { Task { await refresh() } }
    }

    private func setState(_ key: String, _ value: JSON, redraw: Bool = true) {
        change(redraw: redraw) { record in
            var state = record["state"].objectValue ?? [:]
            state[key] = value
            record["state"] = .object(state)
        }
    }

    func setServings(_ servings: Int) {
        setState("servings", .number(Double(min(99, max(1, servings)))))
    }

    func setSystem(_ system: String) { setState("system", .string(system)) }

    func toggleChecked(_ index: Int) {
        var set = checked
        if set.contains(index) { set.remove(index) } else { set.insert(index) }
        setState("checked", .array(set.sorted().map { JSON($0) }), redraw: false)
    }

    func toggleDone(_ index: Int) {
        var set = done
        if set.contains(index) { set.remove(index) } else { set.insert(index) }
        setState("done", .array(set.sorted().map { JSON($0) }), redraw: false)
    }

    func markDone(_ index: Int) {
        guard !done.contains(index) else { return }
        toggleDone(index)
    }

    func setNote(_ text: String) {
        change(redraw: false) { $0["note"] = .string(String(text.prefix(4000))) }
    }

    func setChapter(_ name: String) {
        change { $0["chapter"] = .string(name) }
    }

    /// Cooking it counts: the Cookbook files a cooked recipe as tried.
    func cooked() {
        change(redraw: false) { $0["cookedAt"] = .number(LocalFiles.now()) }
    }

    /// Saves a recipe found on a page, with the servings and measures set on it.
    func save() async throws {
        guard !saved else { return }
        if let existing = store.record(fromPage: record["recipe"]["source"]["url"].textValue) {
            record = existing
        } else {
            var made = try await ModuleHost.shared.call("phone-cookbook.js", "record", [record["recipe"], .number(LocalFiles.now())])
            made["state"] = record["state"]
            record = try store.put(made)
        }
        saved = true
        await refresh()
    }

    /// The model for a recipe found on a page: the record Lima would save, not
    /// saved yet, or the saved one if this page's recipe is already in the Cookbook.
    static func fromPage(recipe: JSON, store: CookbookStore = .shared) async throws -> RecipeModel {
        if let existing = store.record(fromPage: recipe["source"]["url"].textValue) {
            return RecipeModel(record: existing, saved: true, store: store)
        }
        let record = try await ModuleHost.shared.call("phone-cookbook.js", "record", [recipe, .number(LocalFiles.now())])
        return RecipeModel(record: record, saved: false, store: store)
    }

    /// Hints and tips beside a step in cooking mode (recipe-tips.sys.mjs).
    func hints(for index: Int) async -> [Hint] {
        (try? await ModuleHost.shared.call("phone-cookbook.js", "hints", [record, JSON(index), .array(done.sorted().map { JSON($0) })], as: [Hint].self)) ?? []
    }

    struct Hint: Decodable, Hashable {
        var title: String
        var text: String
    }
}
