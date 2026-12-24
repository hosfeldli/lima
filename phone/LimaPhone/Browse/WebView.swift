import SwiftUI
import WebKit

/// A WKWebView that shows one page. Shared by Search and browse, YouTube and Pages.
struct WebView: UIViewRepresentable {
    let url: URL
    var configure: (WKWebViewConfiguration) -> Void = { _ in }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        configure(config)
        let view = WKWebView(frame: .zero, configuration: config)
        view.allowsBackForwardNavigationGestures = true
        Task { @MainActor in
            for feature in PageFeatures.all { await feature.install(into: view.configuration) }
            view.load(URLRequest(url: url))
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if view.url != url, !view.isLoading, view.url == nil { view.load(URLRequest(url: url)) }
    }
}
