import SwiftUI
import WebKit

/// One of Lima's two YouTube pages, and what the bar shows of it: the one that plays
/// (YouTubePlayer.webView), or the one for browsing beside it while a video plays.
@MainActor
@Observable
final class YouTubePage {
    let view: WKWebView
    private(set) var url: URL?
    private(set) var title = ""
    private(set) var canGoBack = false
    private(set) var isLoading = false
    private(set) var progress = 0.0
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private let refresh = UIRefreshControl()

    var isWatching: Bool { YouTubeLinks.videoID(url) != nil }

    init(_ view: WKWebView, moved: @escaping @MainActor (YouTubePage) -> Void) {
        self.view = view
        refresh.addAction(UIAction { [weak view] _ in view?.reload() }, for: .valueChanged)
        observations = [
            view.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.canGoBack = view.canGoBack }
            },
            view.observe(\.url, options: [.new]) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.url = view.url
                    // Pulling down loads a list again, never the video you're watching.
                    view.scrollView.refreshControl = self.isWatching ? nil : self.refresh
                    moved(self)
                }
            },
            view.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    self?.isLoading = view.isLoading
                    if !view.isLoading { self?.refresh.endRefreshing() }
                }
            },
            view.observe(\.estimatedProgress, options: [.new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.progress = view.estimatedProgress }
            },
            view.observe(\.title, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.title = view.title ?? "" }
            },
        ]
    }

    /// Within the page when YouTube is showing (youtube-move.js), else a load.
    func move(to url: URL) {
        guard YouTubeLinks.isYouTube(view.url) else { view.load(URLRequest(url: url)); return }
        Task {
            let went = try? await view.callAsyncJavaScript("return window.__limaGo ? window.__limaGo(path) : null",
                                                           arguments: ["path": url.absoluteString], in: nil, contentWorld: .page)
            if !(went is String) { view.load(URLRequest(url: url)) }
        }
    }

    /// Scrolls to the top; false if it's there already.
    func toTop() -> Bool {
        let scroll = view.scrollView, top = -scroll.adjustedContentInset.top
        guard scroll.contentOffset.y > top + 8 else { return false }
        scroll.setContentOffset(CGPoint(x: 0, y: top), animated: true)
        return true
    }
}
