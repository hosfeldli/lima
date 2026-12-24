import SwiftUI

struct CookbookView: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView("No recipes yet", systemImage: "frying.pan",
                                   description: Text("Save a recipe from any page with its Recipe button."))
                .navigationTitle("Cookbook")
        }
    }
}
