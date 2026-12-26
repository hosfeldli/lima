import SwiftUI

/// One shopping list from the recipes you add to it, each at the servings it's set
/// to. Lima's recipe module adds up the same ingredient across recipes.
struct ShoppingListView: View {
    private let store = CookbookStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var lines: [String] = []

    var body: some View {
        let recipes = store.shopping.recipes.compactMap { store.record($0) }
        NavigationStack {
            Group {
                if recipes.isEmpty {
                    ContentUnavailableView("Nothing to buy yet", systemImage: "cart",
                                           description: Text("Add a recipe with Add to Shopping List in its menu."))
                } else {
                    LimaList {
                        SwiftUI.Section {
                            ForEach(lines, id: \.self) { line in
                                let ticked = store.shopping.checked.contains(line)
                                Button {
                                    store.setShopping { list in
                                        if ticked { list.checked.removeAll { $0 == line } } else { list.checked.append(line) }
                                    }
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: ticked ? "checkmark.circle.fill" : "circle")
                                            .foregroundStyle(ticked ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.tertiary))
                                        Text(line).strikethrough(ticked, color: .secondary).foregroundStyle(ticked ? .secondary : .primary)
                                    }
                                }
                                .buttonStyle(.plain)
                                .sensoryFeedback(.selection, trigger: ticked)
                            }
                        }
                        SwiftUI.Section("For") {
                            ForEach(recipes, id: \.self) { record in
                                Text(record["title"].textValue)
                            }
                            .onDelete { offsets in
                                let ids = offsets.map { recipes[$0]["id"].textValue }
                                store.setShopping { $0.recipes.removeAll { ids.contains($0) } }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Shopping List")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                if !recipes.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        ShareLink(item: lines.filter { !store.shopping.checked.contains($0) }.map { "• \($0)" }.joined(separator: "\n"))
                    }
                    ToolbarItem(placement: .bottomBar) {
                        Button("Clear the List", role: .destructive) {
                            store.setShopping { $0 = .init() }
                        }
                    }
                }
            }
            .task(id: recipes) {
                lines = (try? await ModuleHost.shared.call("phone-cookbook.js", "shopping", [.array(recipes)], as: [String].self)) ?? []
            }
        }
    }
}
