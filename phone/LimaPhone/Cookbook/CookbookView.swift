import SwiftUI

/// The Cookbook: your recipes by chapter, as Lima's cookbook module files them.
struct CookbookView: View {
    private let store = CookbookStore.shared
    @Bindable private var router = AppRouter.shared
    @State private var library = Library()
    @State private var query = ""
    @State private var hits: [String]?
    @State private var shopping = false
    @State private var path = NavigationPath()

    struct Library: Equatable {
        var chapters: [(name: String, ids: [String])] = []
        var facts: [String: String] = [:]
        static func == (a: Library, b: Library) -> Bool { a.facts == b.facts && a.chapters.map(\.name) == b.chapters.map(\.name) && a.chapters.map(\.ids) == b.chapters.map(\.ids) }
    }

    var body: some View {
        let records = store.newestFirst
        NavigationStack(path: $path) {
            Group {
                if records.isEmpty {
                    ContentUnavailableView("No recipes yet", systemImage: "frying.pan",
                                           description: Text("Save a recipe from any page with its Recipe button."))
                } else {
                    list
                }
            }
            .navigationTitle("Cookbook")
            .navigationDestination(for: RecipeRoute.self) { route in
                if store.record(route.id) != nil {
                    RecipePage(source: .saved(route.id)) { path = NavigationPath() }
                } else {
                    ContentUnavailableView("That recipe isn't in the Cookbook any more", systemImage: "frying.pan")
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { shopping = true } label: {
                        Image(systemName: store.shopping.recipes.isEmpty ? "cart" : "cart.fill")
                    }
                    .accessibilityLabel("Shopping List")
                }
            }
            .sheet(isPresented: $shopping) { ShoppingListView() }
            // `lima://recipe/<id>` (the timers widget): that recipe, on top of the list.
            .onChange(of: router.recipe, initial: true) { _, id in
                guard let id else { return }
                router.recipe = nil
                if store.record(id) != nil { path = NavigationPath([RecipeRoute(id: id)]) }
            }
            .searchable(text: $query, prompt: "Recipes, ingredients, chapters")
            .task(id: records) {
                guard let value = try? await ModuleHost.shared.call("phone-cookbook.js", "library", [.array(records)]) else { return }
                library = Library(
                    chapters: value["chapters"].items.map { ($0["name"].textValue, $0["ids"].items.compactMap(\.string)) },
                    facts: (value["facts"].objectValue ?? [:]).compactMapValues(\.string))
            }
            .task(id: query) {
                let text = query.trimmingCharacters(in: .whitespaces)
                guard !text.isEmpty else { hits = nil; return }
                try? await Task.sleep(for: .milliseconds(120))
                let found = try? await ModuleHost.shared.call("phone-cookbook.js", "search", [.array(store.newestFirst), .string(text)])
                if !Task.isCancelled { hits = found?.items.compactMap { $0["id"].string } ?? [] }
            }
        }
    }

    private var list: some View {
        List {
            if let hits {
                if hits.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else {
                    ForEach(hits, id: \.self) { row($0) }
                }
            } else {
                ForEach(library.chapters, id: \.name) { chapter in
                    SwiftUI.Section(chapter.name) {
                        ForEach(chapter.ids, id: \.self) { row($0) }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .animation(.default, value: library)
    }

    @ViewBuilder
    private func row(_ id: String) -> some View {
        if let record = store.record(id) {
            NavigationLink(value: RecipeRoute(id: id)) {
                RecipeRow(record: record, facts: library.facts[id] ?? "")
            }
            .swipeActions(edge: .leading) {
                Button {
                    store.toggleShopping(id)
                } label: {
                    Label(store.isShopping(id) ? "Remove" : "Shop", systemImage: store.isShopping(id) ? "cart.badge.minus" : "cart.badge.plus")
                }
                .tint(Theme.accent)
            }
        }
    }
}

struct RecipeRoute: Hashable {
    let id: String
}

/// A recipe in a list: its picture, title and facts.
struct RecipeRow: View {
    let record: JSON
    let facts: String

    var body: some View {
        HStack(spacing: 14) {
            RecipeThumbnail(url: record["recipe"]["image"].string.flatMap { $0.hasPrefix("https:") ? URL(string: $0) : nil })
            VStack(alignment: .leading, spacing: 3) {
                Text(record["title"].textValue).font(.body.weight(.medium)).lineLimit(2)
                if !facts.isEmpty { Text(facts).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .padding(.vertical, 2)
    }
}

struct RecipeThumbnail: View {
    let url: URL?
    var size: CGFloat = 52

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 12, style: .continuous).fill(.quaternary.opacity(0.7))
            if let url {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable().aspectRatio(contentMode: .fill) } else { placeholder }
                }
            } else {
                placeholder
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityHidden(true)
    }

    private var placeholder: some View {
        Image(systemName: "fork.knife").foregroundStyle(.secondary)
    }
}
