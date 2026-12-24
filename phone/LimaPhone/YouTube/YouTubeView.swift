import SwiftUI

/// youtube.com itself, with Shorts and ads taken out.
struct YouTubeView: View {
    var body: some View {
        WebView(url: URL(string: "https://m.youtube.com/")!)
            .ignoresSafeArea(edges: .bottom)
    }
}
