import AVFoundation
import SwiftUI
import WebKit
import os

/// The bottled YouTube: m.youtube.com in its own web view and its own website
/// data (so its Google sign-in stays with it), with Shorts and ads taken out,
/// sponsor skipping, Picture in Picture and playing with the screen off.
@MainActor
@Observable
final class YouTubePlayer: NSObject {
    /// One player for the YouTube tab and CarPlay, so the car picks what the phone plays.
    static let shared = YouTubePlayer()

    /// A video the page lists to play next, as YouTube shows it ("8:01", "15M views").
    struct Video: Equatable, Identifiable {
        var id: String
        var title: String
        var channel: String
        var length: String
        var views: String
        var thumbnail: URL?

        init?(_ item: [String: Any]) {
            guard let id = item["id"] as? String, !id.isEmpty,
                  let title = item["title"] as? String, !title.isEmpty else { return nil }
            self.id = id
            self.title = title
            channel = item["channel"] as? String ?? ""
            length = item["length"] as? String ?? ""
            views = item["views"] as? String ?? ""
            thumbnail = (item["thumbnail"] as? String).flatMap(URL.init(string:))
        }

        /// The line under the title in CarPlay: "8:01 · 15M views".
        var detail: String { [length, views].filter { !$0.isEmpty }.joined(separator: " · ") }
    }

    struct NowPlaying: Equatable {
        var id: String
        var title: String
        var artist: String
        var artwork: URL?
        var duration: Double
        var position: Double
        var playing: Bool
    }

    private(set) var webView: WKWebView?
    private(set) var nowPlaying: NowPlaying?
    /// A short note when Lima acted ("Skipped sponsor"); clears itself.
    private(set) var note: String?
    private(set) var canGoBack = false
    /// What the page lists next: a video's Up next, else the home feed.
    private(set) var upNext: [Video] = []
    /// Whether `upNext` is a video's Up next (true) or the home feed (false).
    private(set) var upNextIsWatching = false

    /// YouTube's own website data, kept apart from Search and browse's.
    static let dataStoreID = UUID(uuidString: "6C1A7E55-0B5E-4D1B-9E0B-5C0A1D7E0001")!
    private static let log = Logger(subsystem: "dev.lima.phone", category: "youtube")

    #if DEBUG
    @ObservationIgnored private var playedUpNext = false
    #endif
    @ObservationIgnored private var noteTask: Task<Void, Never>?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var backObservation: NSKeyValueObservation?

    func start() async {
        guard webView == nil else { return }
        let view = await WebViews.make(features: [YouTubeFeature(handler: self)],
                                       dataStore: WKWebsiteDataStore(forIdentifier: Self.dataStoreID))
        view.navigationDelegate = self
        view.uiDelegate = self
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        backObservation = view.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
            MainActor.assumeIsolated { self?.canGoBack = view.canGoBack }
        }
        webView = view
        var first = YouTubeLinks.home
        #if DEBUG
        if let text = UserDefaults.standard.string(forKey: "LimaYouTubeOpen"), let url = URL(string: text) { first = url }
        #endif
        activateAudio()
        view.load(URLRequest(url: first))
        #if DEBUG
        // -LimaShowNote <text>: shows Lima's note for checking its look by hand.
        if let text = UserDefaults.standard.string(forKey: "LimaShowNote") {
            Task { try? await Task.sleep(for: .seconds(6)); show(note: text) }
        }
        // -LimaProbe <script>: logs what the script returns every 5 s, for checking by hand.
        if let probe = UserDefaults.standard.string(forKey: "LimaProbe") {
            Task { [weak view] in
                while let view {
                    try? await Task.sleep(for: .seconds(5))
                    let result = try? await view.evaluateJavaScript(probe)
                    Self.log.notice("probe: \(String(describing: result), privacy: .public)")
                    FileHandle.standardError.write(Data("probe: \(String(describing: result))\n".utf8))
                }
            }
        }
        #endif
        watchAppState()
    }

    /// Plays one of `upNext` (CarPlay), in the page, so it plays on with the screen off.
    func play(_ video: Video) {
        let id = video.id.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
        guard !id.isEmpty, let url = YouTubeLinks.watch(id) else { return }
        if webView == nil {
            Task { await start(); webView?.load(URLRequest(url: url)) }
        } else {
            call("window.__limaYT ? window.__limaYT.playVideo('\(id)') : location.assign('/watch?v=\(id)')")
        }
    }

    func goHome() {
        webView?.load(URLRequest(url: YouTubeLinks.home))
    }

    func pictureInPicture() {
        call("window.__limaYT?.pip()")
    }

    private func call(_ script: String) {
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    private func show(note text: String) {
        noteTask?.cancel()
        note = text
        noteTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled else { return }
            self?.note = nil
        }
    }

    // MARK: Playing with the screen off

    private func watchAppState() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.call("window.__limaYT?.willBackground()") }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.enteredBackground() }
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.call("window.__limaYT?.background(false)") }
            },
        ]
    }

    /// WebKit and YouTube both pause a video when the app leaves the screen; play
    /// on if it was playing. A few tries, as the pause can come a moment later.
    private func enteredBackground() {
        guard nowPlaying?.playing == true else { return }
        activateAudio()
        Task { [weak self] in
            for delay in [0.0, 0.4, 1.2, 2.5] {
                try? await Task.sleep(for: .seconds(delay))
                self?.call("window.__limaYT?.background(true)")
            }
        }
    }

    /// Set once, before anything plays. Setting the category or activating the
    /// session while a video plays counts as an interruption: iOS sends the page a
    /// pause, and youtube-player.js (rightly) obeys pauses from the system.
    @ObservationIgnored private var audioReady = false
    private func activateAudio() {
        guard !audioReady else { return }
        let session = AVAudioSession.sharedInstance()
        do {
            if session.category != .playback || session.mode != .moviePlayback {
                try session.setCategory(.playback, mode: .moviePlayback)
            }
            try session.setActive(true)
            audioReady = true
        } catch {
            Self.log.error("audio session: \(error.localizedDescription, privacy: .public)")
        }
    }

    // MARK: Now Playing and the lock screen

    /// WebKit publishes Now Playing itself, from the page's media session, and sends
    /// every button (Lock Screen, Control Center, a car, AirPods) to the page, where
    /// youtube-player.js answers them. The app only keeps the audio session up.
    private func update(_ now: NowPlaying?) {
        nowPlaying = now
    }
}

extension YouTubePlayer: WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return (nil, nil) }
        Self.log.notice("page: \(type, privacy: .public) \(String(describing: body["id"] ?? body["category"] ?? ""), privacy: .public)")
        switch type {
        case "segments":
            guard let id = body["id"] as? String, !id.isEmpty else { return ([], nil) }
            let segments = await SponsorBlock.fetch(id)
            return (segments.map { ["segment": $0.segment, "category": $0.category, "UUID": $0.UUID] }, nil)
        case "skipped":
            show(note: "Skipped sponsor")
        case "adSkipped":
            show(note: "Skipped ad")
        case "nowPlaying":
            guard let id = body["id"] as? String else { break }
            update(NowPlaying(
                id: id,
                title: body["title"] as? String ?? "",
                artist: body["artist"] as? String ?? "",
                artwork: (body["artwork"] as? String).flatMap(URL.init(string:)),
                duration: body["duration"] as? Double ?? 0,
                position: body["position"] as? Double ?? 0,
                playing: (body["playing"] as? Bool ?? false) && !(body["ad"] as? Bool ?? false)))
        case "stopped":
            update(nil)
        case "upNext":
            upNext = (body["items"] as? [[String: Any]] ?? []).compactMap(Video.init)
            upNextIsWatching = body["watching"] as? Bool ?? false
            Self.log.notice("up next: \(self.upNext.count) videos, first \(self.upNext.first.map { "\($0.title) | \($0.detail)" } ?? "-", privacy: .public)")
            #if DEBUG
            // -LimaPlayUpNext YES: plays the first video listed, as choosing it in CarPlay does.
            if UserDefaults.standard.bool(forKey: "LimaPlayUpNext"), !playedUpNext, let first = upNext.first {
                playedUpNext = true
                Self.log.notice("playing up next \(first.id, privacy: .public)")
                play(first)
            }
            #endif
        default:
            break
        }
        return (nil, nil)
    }
}

extension YouTubePlayer: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .allow }
        // Shorts open as ordinary videos.
        if action.targetFrame?.isMainFrame != false, let watch = YouTubeLinks.watchURL(forShorts: url) {
            webView.load(URLRequest(url: watch))
            return .cancel
        }
        guard let scheme = url.scheme?.lowercased() else { return .allow }
        if ["http", "https", "about", "blob", "data"].contains(scheme) { return .allow }
        // youtube:// and intent links would leave for YouTube's own app.
        return .cancel
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        BlockedCounter.shared.reset(webView)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

extension YouTubePlayer: WKUIDelegate {
    /// YouTube and Google sign-in open some links as new windows: they stay here.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if YouTubeLinks.isYouTube(url) || url.host()?.hasSuffix("google.com") == true {
                webView.load(action.request)
            } else {
                UIApplication.shared.open(url)
            }
        }
        return nil
    }
}
