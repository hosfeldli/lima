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
            let id = router.recipe
            router.recipe = nil
            book = .book(opening: id.flatMap { CookbookStore.shared.record($0) != nil ? $0 : nil })
        }
        // `lima://recipe/<id>` (the timers widget) and Search: that recipe's page in the book.
        .onChange(of: router.recipe) { _, id in
            guard let id, let book else { return }
            router.recipe = nil
            if CookbookStore.shared.record(id) != nil { book.open(id) }
        }
    }
}
