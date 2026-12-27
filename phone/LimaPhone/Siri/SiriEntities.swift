import AppIntents
import Foundation

/// A Cookbook recipe, as Siri and Shortcuts name it.
struct RecipeEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Recipe"
    static let defaultQuery = RecipeQuery()

    var id: String
    @Property(title: "Title") var title: String

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    @MainActor
    init?(_ record: JSON) {
        guard let id = record["id"].string else { return nil }
        self.init(id: id, title: record["title"].string ?? "Recipe")
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: nil, image: .init(systemName: "frying.pan"),
                              synonyms: Self.shortNames(title).map { "\($0)" })
    }

    /// What you'd call it: "Best Chocolate Chip Cookies Recipe" is "Chocolate Chip Cookies".
    static func shortNames(_ title: String) -> [String] {
        let praise: Set<String> = ["the", "best", "easy", "perfect", "classic", "homemade", "simple", "quick", "ultimate", "my", "our", "favorite",
                                   "favourite", "world's", "ever", "super", "really", "delicious", "a", "recipe"]
        var words = title.prefix { !"(|:".contains($0) }.split(separator: " ").map(String.init)
        while let first = words.first, praise.contains(first.lowercased()) { words.removeFirst() }
        while let last = words.last, praise.contains(last.lowercased()) { words.removeLast() }
        let short = words.joined(separator: " ")
        return short.isEmpty || short == title ? [] : [short]
    }
}

struct RecipeQuery: EntityStringQuery {
    /// Siri learns these by name (1,000 phrases at most for the whole app); any other
    /// recipe is found by asking.
    static let learned = 80

    @MainActor
    func entities(for identifiers: [String]) async throws -> [RecipeEntity] {
        try CookVoice.shared.ready()
        return identifiers.compactMap { CookbookStore.shared.record($0).flatMap(RecipeEntity.init) }
    }

    @MainActor
    func suggestedEntities() async throws -> [RecipeEntity] {
        try CookVoice.shared.ready()
        return CookbookStore.shared.newestFirst.prefix(Self.learned).compactMap(RecipeEntity.init)
    }

    /// By title first; then the Cookbook's own search, which knows ingredients too.
    @MainActor
    func entities(matching string: String) async throws -> [RecipeEntity] {
        try CookVoice.shared.ready()
        let store = CookbookStore.shared
        let byTitle = Self.titled(string, in: store.newestFirst)
        if !byTitle.isEmpty { return byTitle.compactMap(RecipeEntity.init) }
        struct Found: Decodable, Sendable { var id: String }
        let found = try await CookVoice.within(seconds: 8) {
            try await ModuleHost.shared.call("phone-cookbook.js", "search", [.array(store.newestFirst), .string(string), 10], as: [Found].self)
        }
        return found.compactMap { store.record($0.id).flatMap(RecipeEntity.init) }
    }

    /// Recipes with every word of `query` in the title; only the exact one if there is one.
    @MainActor
    static func titled(_ query: String, in records: [JSON]) -> [JSON] {
        let wanted = CookVoice.words(query)
        guard !wanted.isEmpty else { return [] }
        let found = records.filter { record in
            let have = Set(CookVoice.words(record["title"].textValue))
            return wanted.allSatisfy(have.contains)
        }
        let exact = found.filter { CookVoice.words($0["title"].textValue) == wanted }
        return exact.isEmpty ? found : exact
    }
}

/// An ingredient of the recipe you're cooking.
struct IngredientEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Ingredient"
    static let defaultQuery = IngredientQuery()

    /// Its name in the recipe.
    var id: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(id)") }
}

struct IngredientQuery: EntityStringQuery {
    @MainActor
    func entities(for identifiers: [String]) async throws -> [IngredientEntity] { identifiers.map(IngredientEntity.init(id:)) }

    @MainActor
    func suggestedEntities() async throws -> [IngredientEntity] {
        try CookVoice.shared.ready()
        guard CookVoice.shared.cookingID != nil else { return [] }
        return try await CookVoice.shared.ingredients().prefix(40).map { IngredientEntity(id: $0.name) }
    }

    @MainActor
    func entities(matching string: String) async throws -> [IngredientEntity] {
        CookVoice.matches(string, in: try await CookVoice.shared.ingredients()).prefix(8).map { IngredientEntity(id: $0.name) }
    }
}

/// A note. Locked notes aren't offered to Siri at all, not even by title.
struct NoteEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Note"
    static let defaultQuery = NoteQuery()

    var id: String
    @Property(title: "Title") var title: String

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    init(_ note: Note) { self.init(id: note.id, title: note.title) }

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)", image: .init(systemName: "note.text")) }
}

struct NoteQuery: EntityStringQuery {
    @MainActor
    func entities(for identifiers: [String]) async throws -> [NoteEntity] {
        try CookVoice.shared.ready()
        return identifiers.compactMap { NotebookStore.shared.note($0) }.filter { !$0.isLocked && $0.trashedAt == nil }.map(NoteEntity.init)
    }

    @MainActor
    func suggestedEntities() async throws -> [NoteEntity] {
        try CookVoice.shared.ready()
        return NotebookStore.shared.list.filter { !$0.isLocked }.prefix(20).map(NoteEntity.init)
    }

    /// Titles that match first, then notes with the words in their text.
    @MainActor
    func entities(matching string: String) async throws -> [NoteEntity] {
        try CookVoice.shared.ready()
        let wanted = CookVoice.words(string)
        let found = NotebookStore.shared.matching(string).filter { !$0.isLocked }
        let titled = found.filter { note in
            let have = Set(CookVoice.words(note.title))
            return wanted.allSatisfy(have.contains)
        }
        return (titled.isEmpty ? found : titled).prefix(10).map(NoteEntity.init)
    }
}
