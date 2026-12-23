import Foundation
import LimaProtocol
import LimaStorage

/// The Cookbook: saved recipes, apart from the Notebook. Each recipe is one
/// record in Lima's encrypted store (`cookbook`), the way notes and page
/// settings are kept: the recipe itself (ingredients, steps, timers, the
/// appendix), its place in the book (chapter, drawing), your own note on it,
/// a photo you added, and how you left it (servings, measures, ticked steps,
/// the order of its parts). Only Lima's pages read and write it; nothing
/// leaves this Mac except as a sealed sync record between your own Macs
/// (RecordSync, kind "cookbook"), which the runtime publishes and applies
/// itself, as it does learned habits. ui/cookbook.sys.mjs has the format.
struct Cookbook: Sendable {
    static let collection = "cookbook"
    /// One recipe, its photo included.
    static let recordLimit = 600_000
    static let countLimit = 5_000

    let store: EncryptedStore

    static func check(_ id: String) throws {
        guard (1...80).contains(id.utf8.count), id.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" }) else {
            throw BridgeError(.badRequest, "That recipe's id isn't valid.")
        }
    }

    /// A recipe as kept: an object with an id, a title and a recipe.
    static func validated(_ value: JSONValue?) throws -> (id: String, record: [String: JSONValue]) {
        guard var record = value?.objectValue, let id = record["id"]?.stringValue else {
            throw BridgeError(.badRequest, "A recipe needs an id.")
        }
        try check(id)
        guard record["recipe"]?.objectValue != nil else { throw BridgeError(.badRequest, "A recipe needs its ingredients and steps.") }
        let title = (record["title"]?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        record["title"] = .string(String((title.isEmpty ? "Recipe" : title).prefix(300)))
        let size = (try? JSONEncoder().encode(JSONValue.object(record)).count) ?? Int.max
        guard size <= recordLimit else { throw BridgeError(.badRequest, "That recipe is too large to keep. Try a smaller photo.") }
        return (id, record)
    }

    func all() async throws -> [[String: JSONValue]] {
        var out: [[String: JSONValue]] = []
        for info in try await store.info(collection: Self.collection) {
            // One record that can't be read doesn't hide the rest.
            if let value = try? await store.get(JSONValue.self, collection: Self.collection, id: info.id), let record = value.objectValue { out.append(record) }
        }
        return out
    }

    func get(_ id: String) async throws -> JSONValue? {
        try Self.check(id)
        return try await store.get(JSONValue.self, collection: Self.collection, id: id)
    }

    @discardableResult
    func put(_ value: JSONValue?, now: Date = Date()) async throws -> JSONValue {
        let checked = try Self.validated(value)
        let id = checked.id
        var record = checked.record
        let existing = try await store.get(JSONValue.self, collection: Self.collection, id: id)
        if existing == nil, try await store.count(collection: Self.collection) >= Self.countLimit {
            throw BridgeError(.badRequest, "The Cookbook is full.")
        }
        let time = JSONValue.number((now.timeIntervalSince1970 * 1000).rounded())
        record["savedAt"] = record["savedAt"] ?? existing?["savedAt"] ?? time
        record["updatedAt"] = time
        let saved = JSONValue.object(record)
        try await store.put(saved, collection: Self.collection, id: id)
        return saved
    }

    /// Removes a recipe and returns it, so Undo can put it back as it was.
    func delete(_ id: String) async throws -> JSONValue? {
        try Self.check(id)
        let existing = try await store.get(JSONValue.self, collection: Self.collection, id: id)
        try await store.delete(collection: Self.collection, id: id)
        return existing
    }

    /// What the contents and search need, without steps or photos.
    static func summary(_ record: [String: JSONValue]) -> JSONValue {
        var out = record
        out["photo"] = record["photo"] == nil ? nil : .bool(true)
        if let recipe = record["recipe"]?.objectValue {
            var small: [String: JSONValue] = [:]
            for key in ["title", "description", "servings", "yieldText", "totalMinutes", "prepMinutes", "cookMinutes", "source", "author", "image", "difficulty"] {
                if let value = recipe[key] { small[key] = value }
            }
            if let appendix = recipe["appendix"]?.objectValue {
                small["appendix"] = .object(appendix.filter { ["course", "cuisine", "keywords", "diet"].contains($0.key) })
            }
            let names = (recipe["ingredients"]?.arrayValue ?? []).prefix(80).compactMap { item -> JSONValue? in
                guard let name = item["name"]?.stringValue ?? item["text"]?.stringValue ?? item.stringValue else { return nil }
                return .string(String(name.prefix(80)))
            }
            small["ingredientNames"] = .array(Array(names))
            small["stepCount"] = .number(Double(recipe["steps"]?.arrayValue?.count ?? 0))
            if let steps = recipe["steps"]?.arrayValue {
                small["stepTimes"] = .array(steps.map { $0["minutes"] ?? .null })
            }
            out["recipe"] = .object(small)
        }
        return .object(out)
    }

    // MARK: Sync

    /// Each recipe as one sync record (last writer wins per recipe; a deleted
    /// recipe is a tombstone, so it stays deleted on every Mac).
    func syncRecords() async throws -> [(id: String, value: JSONValue, list: Bool)] {
        try await all().compactMap { record in
            guard let id = record["id"]?.stringValue else { return nil }
            return (id, .object(record), false)
        }
    }

    /// Applies what another Mac changed. Returns how many recipes changed here.
    func adopt(_ items: [SyncItem]) async throws -> Int {
        var changed = 0
        for item in items where item.k == "cookbook" {
            guard (try? Self.check(item.i)) != nil else { continue }
            if let value = item.v {
                guard let (id, record) = try? Self.validated(value), id == item.i else { continue }
                if try await store.get(JSONValue.self, collection: Self.collection, id: id) == .object(record) { continue }
                try await store.put(JSONValue.object(record), collection: Self.collection, id: id)
            } else {
                guard try await store.get(JSONValue.self, collection: Self.collection, id: item.i) != nil else { continue }
                try await store.delete(collection: Self.collection, id: item.i)
            }
            changed += 1
        }
        return changed
    }
}

extension Runtime {
    var cookbook: Cookbook { Cookbook(store: store) }

    func registerCookbook() {
        let book = cookbook
        @Sendable func pagesOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima can open the Cookbook.") }
        }
        register("cookbook.list") { _, context in
            try pagesOnly(context)
            let records = try await book.all().sorted {
                ($0["updatedAt"]?.doubleValue ?? 0) > ($1["updatedAt"]?.doubleValue ?? 0)
            }
            return .array(records.map(Cookbook.summary))
        }
        register("cookbook.get") { params, context in
            try pagesOnly(context)
            return try await book.get(try params.string("id")) ?? .null
        }
        register("cookbook.put") { [unowned self] params, context in
            try pagesOnly(context)
            let saved = try await book.put(params?["recipe"])
            // Never the recipe: every connected program gets this.
            self.broadcast("cookbook.changed", .object(["id": saved["id"] ?? .null]))
            return saved
        }
        register("cookbook.delete") { [unowned self] params, context in
            try pagesOnly(context)
            let id = try params.string("id")
            let removed = try await book.delete(id)
            self.broadcast("cookbook.changed", .object(["id": .string(id), "deleted": .bool(true)]))
            return removed ?? .null
        }
    }
}
