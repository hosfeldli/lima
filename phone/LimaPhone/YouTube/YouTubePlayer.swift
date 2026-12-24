import AVFoundation
import MediaPlayer
import SwiftUI
import WebKit
import os

/// The bottled YouTube: m.youtube.com in its own web view and its own website
/// data (so its Google sign-in stays with it), with Shorts and ads taken out,
/// sponsor skipping, Picture in Picture and playing with the screen off.
@MainActor
@Observable
final class YouTubePlayer: NSObject {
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

    /// YouTube's own website data, kept apart from Search and browse's.
    static let dataStoreID = UUID(uuidString: "6C1A7E55-0B5E-4D1B-9E0B-5C0A1D7E0001")!
    private static let log = Logger(subsystem: "dev.lima.phone", category: "youtube")

    @ObservationIgnored private var noteTask: Task<Void, Never>?
    @ObservationIgnored private var artworkFor: URL?
    @ObservationIgnored private var artwork: MPMediaItemArtwork?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var backObservation: NSKeyValueObservation?
    @ObservationIgnored private var commandsReady = false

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
                }
            }
        }
        #endif
        watchAppState()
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

    private func activateAudio() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .moviePlayback, policy: .longFormVideo)
            try session.setActive(true)
        } catch {
            Self.log.error("audio session: \(error.localizedDescription, privacy: .public)")
        }
    }

    // MARK: Now Playing and the lock screen

    private func update(_ now: NowPlaying?) {
        nowPlaying = now
        let center = MPNowPlayingInfoCenter.default()
        guard let now else {
            center.nowPlayingInfo = nil
            center.playbackState = .stopped
            return
        }
        if now.playing { activateAudio() }
        setUpCommands()
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: now.title,
            MPMediaItemPropertyArtist: now.artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: now.position,
            MPNowPlayingInfoPropertyPlaybackRate: now.playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
        ]
        if now.duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = now.duration }
        if let artwork, artworkFor == now.artwork { info[MPMediaItemPropertyArtwork] = artwork }
        center.nowPlayingInfo = info
        center.playbackState = now.playing ? .playing : .paused
        if let url = now.artwork, url != artworkFor { loadArtwork(url) }
    }

    private func loadArtwork(_ url: URL) {
        artworkFor = url
        artwork = nil
        Task { [weak self] in
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let image = UIImage(data: data) else { return }
            let art = Self.artwork(image)
            guard let self, self.artworkFor == url else { return }
            self.artwork = art
            MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork] = art
        }
    }

    /// MediaPlayer asks for the picture on its own queue, so the closure mustn't be the main actor's.
    nonisolated private static func artwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
    }

    private func setUpCommands() {
        guard !commandsReady else { return }
        commandsReady = true
        let commands = MPRemoteCommandCenter.shared()
        let run: (String) -> MPRemoteCommandHandlerStatus = { [weak self] script in
            MainActor.assumeIsolated { self?.call(script) }
            return .success
        }
        commands.playCommand.addTarget { _ in run("window.__limaYT?.play()") }
        commands.pauseCommand.addTarget { _ in run("window.__limaYT?.pause()") }
        commands.togglePlayPauseCommand.addTarget { _ in run("window.__limaYT?.toggle()") }
        commands.skipForwardCommand.preferredIntervals = [10]
        commands.skipBackwardCommand.preferredIntervals = [10]
        commands.skipForwardCommand.addTarget { _ in run("window.__limaYT?.skip(10)") }
        commands.skipBackwardCommand.addTarget { _ in run("window.__limaYT?.skip(-10)") }
        commands.changePlaybackPositionCommand.addTarget { event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            return run("window.__limaYT?.seek(\(event.positionTime))")
        }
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
