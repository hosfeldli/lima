import WebKit
import os

/// YouTube's Home, for CarPlay's Home tab. Read in a page of its own, never shown,
/// with YouTube's own website data, so the video you're watching keeps playing and
/// Home stays Home while it does. Loaded when CarPlay connects and again when the tab
/// is opened after a while; the page is closed once it's read. Nothing is kept but
/// the list, on the phone only.
@MainActor
@Observable
final class YouTubeFeeds: NSObject {
    static let shared = YouTubeFeeds()
    private static let log = Logger(subsystem: "dev.lima.phone", category: "youtube-feeds")

    enum Feed: String, CaseIterable {
        case home

        var url: URL {
            switch self {
            case .home: URL(string: "https://m.youtube.com/")!
            }
        }
    }

    /// The videos each feed lists, as YouTube orders them. Empty until read.
    private(set) var videos: [Feed: [YouTubePlayer.Video]] = [.home: saved()]
    /// Whether a feed has been read at least once.
    private(set) var read: Set<Feed> = []
    private(set) var loading = false

    @ObservationIgnored private var readAt: Date?
    @ObservationIgnored private var page: WKWebView?
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var finished: CheckedContinuation<Void, Never>?

    /// The last Home, in Caches on the phone only, so the car shows it at once.
    private static let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("youtube-home.json")
    private static func saved() -> [YouTubePlayer.Video] {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([YouTubePlayer.Video].self, from: $0) } ?? []
    }

    /// Reads the feeds, unless they were read in the last 15 minutes. Without signal it
    /// tries again, less and less often.
    func refresh(force: Bool = false) {
        guard !loading else { return }
        if !force, let readAt, Date().timeIntervalSince(readAt) < 15 * 60 { return }
        loading = true
        Task {
            for wait in [5.0, 10, 20, 40, 60, 60, 60, 60, 60, 0] {
                var all = true
                for feed in Feed.allCases {
                    guard let found = await load(feed.url) else { all = false; continue }
                    videos[feed] = found
                    read.insert(feed)
                    if let data = try? JSONEncoder().encode(found) { try? data.write(to: Self.file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
                    Self.log.notice("\(feed.rawValue, privacy: .public): \(found.count) videos")
                }
                if all { readAt = Date(); break }
                try? await Task.sleep(for: .seconds(wait))
            }
            page = nil
            loading = false
        }
    }

    private func load(_ url: URL) async -> [YouTubePlayer.Video]? {
        let view: WKWebView
        if let page { view = page } else {
            view = await WebViews.make(features: [YouTubeFeedFeature()],
                                       dataStore: YouTubePlayer.dataStore)
            view.navigationDelegate = self
            page = view
        }
        await withCheckedContinuation { done in
            finished = done
            loaded = false
            view.load(URLRequest(url: url))
            // A connection that never answers.
            Task { try? await Task.sleep(for: .seconds(25)); self.done() }
        }
        guard loaded else { return nil }
        // The page's data is in place once it has loaded; a few tries for slow pages.
        for _ in 0..<10 {
            let answer = try? await view.evaluateJavaScript("window.__limaFeed ? JSON.stringify(window.__limaFeed.items()) : null")
            if let text = answer as? String, let data = text.data(using: .utf8),
               let items = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                let found = items.compactMap(YouTubePlayer.Video.init).filter { !$0.isFilm }
                if !found.isEmpty { return found }
            }
            try? await Task.sleep(for: .milliseconds(500))
        }
        return nil
    }

    /// YouTube's results for `words`, read in a page of their own like the feeds, so what
    /// plays isn't touched. Nil when YouTube didn't answer.
    static func search(_ words: String) async -> [YouTubePlayer.Video]? {
        guard let url = YouTubeLinks.search(words) else { return [] }
        let reader = YouTubeFeeds()
        let found = await reader.load(url)
        reader.page = nil
        return found
    }

    private func done() {
        finished?.resume()
        finished = nil
    }
}

extension YouTubeFeeds: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = true; done() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { done() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { done() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        done()
        page = nil
    }
}

/// Only youtube-feed.js: this page is read, never watched.
struct YouTubeFeedFeature: PageFeature {
    func install(into config: WKWebViewConfiguration) async {
        guard let url = Bundle.main.url(forResource: "youtube-feed", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return }
        config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                                                forMainFrameOnly: true, in: .page))
    }
}
