import SwiftUI

/// One box for the web and your own things. Web results come from Google, as on the Mac.
struct BrowseView: View {
    @State private var query = ""
    @State private var page: URL?

    var body: some View {
        NavigationStack {
            Group {
                if let page {
                    WebView(url: page)
                        .ignoresSafeArea(edges: .bottom)
                } else {
                    ContentUnavailableView(
                        "Search the web and your own things",
                        systemImage: "magnifyingglass",
                        description: Text("Notes, recipes, pages on your Macs and YouTube, together with the web."))
                }
            }
            .navigationTitle(page == nil ? "Lima" : "")
            .navigationBarTitleDisplayMode(page == nil ? .large : .inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search or enter address")
            .onSubmit(of: .search) { page = Self.destination(for: query) }
            .toolbar {
                if page != nil {
                    Button("Close Page", systemImage: "xmark") { page = nil }
                }
            }
        }
    }

    /// An address opens directly; anything else searches Google.
    static func destination(for text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.contains(" "), trimmed.contains("."),
           let url = URL(string: trimmed.hasPrefix("http") ? trimmed : "https://\(trimmed)"),
           url.host != nil {
            return url
        }
        var parts = URLComponents(string: "https://www.google.com/search")!
        parts.queryItems = [URLQueryItem(name: "q", value: trimmed)]
        return parts.url
    }
}
