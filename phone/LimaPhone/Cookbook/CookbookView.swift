import SwiftUI

/// The Cookbook tab: the Mac's own book (cookbook.js), one page at a time, in a
/// web view: the contents, chapter pages, search and recipes, turned by hand
/// (Engine/JS/phone-cookbook-turn.js). Around it, only what iOS needs: the
/// navigation bar with ‹ Contents, Share, the shopping list, and a recipe's cart.
struct CookbookView: View {
    @Bindable private var router = AppRouter.shared
    @State private var book: RecipePageController?
    @State private var shopping = false

    var body: some View {
        NavigationStack {
            Group {
                if let book {
                    RecipePageContent(page: book, onDelete: {}, onShoppingList: { shopping = true })
                } else {
                    Theme.bookDesk.ignoresSafeArea()
                        .navigationTitle("Cookbook")
                        .navigationBarTitleDisplayMode(.inline)
                }
            }
            .sheet(isPresented: $shopping) { ShoppingListView() }
        }
        .task {
            // The book opens at the recipe a link asked for, else at its contents.
            guard book == nil else { return }
            let id = router.cooking ?? router.recipe
            let cook = router.cooking != nil
            router.recipe = nil
            router.cooking = nil
            book = .book(opening: id.flatMap { CookbookStore.shared.record($0) != nil ? $0 : nil }, cook: cook)
        }
        // `lima://recipe/<id>` (the timers widget) and Search: that recipe's page in the book.
        .onChange(of: router.recipe) { _, id in
            guard let id, let book else { return }
            router.recipe = nil
            if CookbookStore.shared.record(id) != nil { book.open(id) }
        }
        // Siri's Cook: that recipe in Cook along.
        .onChange(of: router.cooking) { _, id in
            guard let id, let book else { return }
            router.cooking = nil
            shopping = false
            if CookbookStore.shared.record(id) != nil { book.cook(id) }
        }
    }
}
