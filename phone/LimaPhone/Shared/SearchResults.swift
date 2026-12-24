import SwiftUI

/// Your own things that match a search: notes, recipes, pages on your Macs and YouTube.
/// Shown above the web results in Search and browse.
struct SearchResults: View {
    let query: String
    var open: (URL) -> Void

    var body: some View {
        ContentUnavailableView(
            "Search the web and your own things",
            systemImage: "magnifyingglass",
            description: Text("Notes, recipes, pages on your Macs and YouTube, together with the web."))
    }
}
