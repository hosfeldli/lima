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
    struct Video: Equatable, Identifiable, Codable {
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

        init(id: String, title: String, channel: String = "", length: String = "", views: String = "", thumbnail: URL? = nil) {
            self.id = id
            self.title = title
            self.channel = channel
            self.length = length
            self.views = views
            self.thumbnail = thumbnail
        }

        /// The line under the title in CarPlay: "Nintendo UK · 8:01 · 15M views".
        var detail: String { [channel, length, views].filter { !$0.isEmpty }.joined(separator: " · ") }
    }

    /// Videos you chose with Play Next, in the order they play: before YouTube's
    /// own Up Next, on the phone and in CarPlay. Kept on the phone only, for as
    /// long as Lima is open; never sent anywhere.
    struct PlayQueue: Equatable {
        private(set) var videos: [Video] = []

        var isEmpty: Bool { videos.isEmpty }

        /// Plays `video` after the one playing now, before the others you chose.
        mutating func playNext(_ video: Video) {
            videos.removeAll { $0.id == video.id }
            videos.insert(video, at: 0)
        }

        /// Plays `video` after the others you chose.
        mutating func playLast(_ video: Video) {
            videos.removeAll { $0.id == video.id }
            videos.append(video)
        }

        mutating func remove(_ id: String) { videos.removeAll { $0.id == id } }

        mutating func move(from source: IndexSet, to destination: Int) {
            let moving = source.sorted().map { videos[$0] }
            var rest = videos.enumerated().filter { !source.contains($0.offset) }.map(\.element)
            let before = source.filter { $0 < destination }.count
            rest.insert(contentsOf: moving, at: min(max(0, destination - before), rest.count))
            videos = rest
        }

        /// The next video to play, taken off the queue; nil plays YouTube's own next.
        mutating func next() -> Video? { videos.isEmpty ? nil : videos.removeFirst() }

        /// A video started (chosen by hand, or from the queue): it isn't queued any more.
        mutating func started(_ id: String) { remove(id) }
    }

    struct NowPlaying: Equatable {
        var id: String
        var title: String
        var artist: String
        var artwork: URL?
        var duration: Double
        var position: Double
        var playing: Bool
        /// False once you've paused it; true while it plays, or is only stopped for a moment.
        var wanted = true
    }

    /// The video playing last and where, in Caches on the phone only, so getting into
    /// the car plays on from there even after Lima was closed.
    struct LastPlayed: Codable, Equatable {
        var video: Video
        var position: Double
        var duration: Double

        static var file: URL {
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("last-played.json")
        }
        static func read() -> LastPlayed? {
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(LastPlayed.self, from: $0) }
        }
        func write() {
            guard let data = try? JSONEncoder().encode(self) else { return }
            try? data.write(to: Self.file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }

        /// Its watch page, from where it was (not from the very start or end).
        var link: URL? {
            guard var parts = YouTubeLinks.watch(video.id).flatMap({ URLComponents(url: $0, resolvingAgainstBaseURL: false) }) else { return nil }
            if position > 5, duration <= 0 || position < duration - 15 {
                parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "t", value: "\(Int(position))s")]
            }
            return parts.url
        }
    }

    private(set) var webView: WKWebView?
    private(set) var nowPlaying: NowPlaying?
    /// A short note when Lima acted ("Skipped sponsor"); clears itself.
    private(set) var note: String?
    /// The page that plays, as the bar sees it.
    private(set) var page: YouTubePage?
    /// The page beside it, for finding things while a video plays on in the small
    /// window. Made when a video has been on for a moment; nil until then.
    private(set) var browser: YouTubePage?
    /// Where the video is: the whole screen, the small window, or closed.
    enum VideoPlace { case full, small, closed }
    private(set) var videoPlace = VideoPlace.full
    /// Where you were in YouTube before the video, for the page beside it.
    @ObservationIgnored private var lastPlace = YouTubeLinks.home
    /// What the page lists next: a video's Up next, else the home feed. The last list is
    /// kept on the phone, so CarPlay shows it at once, before the page has loaded again.
    private(set) var upNext: [Video] = Saved.read()?.items ?? []
    /// Whether `upNext` is a video's Up next (true) or the home feed (false).
    private(set) var upNextIsWatching = Saved.read()?.watching ?? false

    /// The last Up Next, in Caches on the phone only. Readable once the phone has been
    /// unlocked after starting, so a phone locked in the car can still show it.
    private struct Saved: Codable {
        var items: [Video]
        var watching: Bool

        static var file: URL {
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("up-next.json")
        }
        static func read() -> Saved? {
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) }
        }
        func write() {
            guard let data = try? JSONEncoder().encode(self) else { return }
            try? data.write(to: Self.file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
    /// Play Next: what plays before YouTube's own Up Next.
    private(set) var queue = PlayQueue()

    /// YouTube's own website data, kept apart from Search and browse's.
    static let dataStoreID = UUID(uuidString: "6C1A7E55-0B5E-4D1B-9E0B-5C0A1D7E0001")!
    /// One for every YouTube page: the player's and CarPlay's feeds (YouTubeFeeds).
    static let dataStore = WKWebsiteDataStore(forIdentifier: dataStoreID)
    private static let log = Logger(subsystem: "dev.lima.phone", category: "youtube")

    #if DEBUG
    @ObservationIgnored private var playedUpNext = false
    #endif
    @ObservationIgnored private var noteTask: Task<Void, Never>?
    /// The page loading now is a video to play (`load(playing:)`).
    @ObservationIgnored fileprivate var playOnLoad = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private lazy var edge: UIScreenEdgePanGestureRecognizer = {
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwiped(_:)))
        edge.edges = .left
        return edge
    }()

    /// Makes the page and loads YouTube (or `opening`, a video). Lima does this as soon
    /// as it opens, so YouTube is always ready to play, on the phone and in the car.
    func start(opening: URL? = nil) async {
        guard webView == nil else { return }
        let view = await WebViews.make(features: [YouTubeFeature(handler: self)],
                                       dataStore: Self.dataStore)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        view.addGestureRecognizer(edge)
        page = YouTubePage(view) { [weak self] page in self?.playerMoved(page) }
        webView = view
        var first = opening ?? YouTubeLinks.home
        #if DEBUG
        if let text = UserDefaults.standard.string(forKey: "LimaYouTubeOpen"), let url = URL(string: text) { first = url }
        #endif
        prepareAudio()
        if opening != nil { activateAudio(); playOnLoad = true }
        view.load(URLRequest(url: first))
        #if DEBUG
        // -LimaShowNote <text>: shows Lima's note for checking its look by hand.
        if let text = UserDefaults.standard.string(forKey: "LimaShowNote") {
            Task { try? await Task.sleep(for: .seconds(6)); show(note: text) }
        }
        // -LimaProbe <script>, or the script in Caches/probe.js (put there with devicectl, for a
        // phone that's locked in a car): logs what it returns every 5 s, also to Caches/probe.log.
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let script = caches.appendingPathComponent("probe.js")
        if UserDefaults.standard.string(forKey: "LimaProbe") != nil || FileManager.default.fileExists(atPath: script.path) {
            let out = caches.appendingPathComponent("probe.log")
            Task { [weak view] in
                while let view {
                    try? await Task.sleep(for: .seconds(5))
                    // Read again each time, so a new probe.js needs no relaunch.
                    guard let probe = UserDefaults.standard.string(forKey: "LimaProbe")
                        ?? (try? String(contentsOf: script, encoding: .utf8)) else { continue }
                    let asked = Date()
                    let result = try? await view.evaluateJavaScript(probe)
                    let waited = String(format: "%.1fs", Date().timeIntervalSince(asked))
                    let held = view.window.map { "\(type(of: $0)) \($0.windowScene.map { "\(type(of: $0)) \($0.activationState.rawValue)" } ?? "no scene")" } ?? "no window"
                    let scenes = UIApplication.shared.connectedScenes.map { "\(type(of: $0)):\($0.activationState.rawValue)" }.joined(separator: ",")
                    let state = (UIApplication.shared.applicationState == .active ? "active" : "background") + " [\(held); \(scenes)]"
                    let line = "\(Date().formatted(date: .omitted, time: .standard)) \(state), answered in \(waited): \(String(describing: result))\n"
                    Self.log.notice("probe: \(line, privacy: .public)")
                    FileHandle.standardError.write(Data(line.utf8))
                    if let handle = try? FileHandle(forWritingTo: out) { handle.seekToEndOfFile(); handle.write(Data(line.utf8)); try? handle.close() }
                    else { try? Data(line.utf8).write(to: out) }
                }
            }
        }
        #endif
        watchAppState()
        // Not yet on screen in the YouTube tab (CarPlay started it): kept in a window anyway.
        DispatchQueue.main.async { [weak self] in self?.park() }
    }

    /// WebKit loads no video in a web view that isn't in a window, and YouTube draws no
    /// tiles there. When the YouTube tab isn't showing the page (you're on another tab,
    /// or CarPlay started Lima on a locked phone), it waits out of sight behind Lima's
    /// own screens, or in CarPlay's window when the phone has none. The tab takes it back.
    @ObservationIgnored private static var offscreen: UIWindow?

    func park() {
        guard let view = webView, view.window == nil else { return }
        let scenes = UIApplication.shared.connectedScenes
        let phone = scenes.compactMap { $0 as? UIWindowScene }.filter { $0.activationState != .unattached }
            .sorted { $0.activationState.rawValue < $1.activationState.rawValue }
            .lazy.compactMap { $0.windows.first { $0.isKeyWindow } ?? $0.windows.first }.first
        // CarPlay started Lima on a locked phone: its only scene is the car's, and an audio
        // app has no window there. A window of Lima's own, in no scene, is never drawn on
        // any screen but is enough for WebKit to load and play the video.
        let window = phone ?? {
            if let offscreen = Self.offscreen { return offscreen }
            let made = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
            made.isHidden = false
            Self.offscreen = made
            return made
        }()
        view.removeFromSuperview()
        view.frame = window.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.alpha = 0.01
        view.isUserInteractionEnabled = false
        window.insertSubview(view, at: 0)
        // Moving it can pause the video: it plays on.
        call("window.__limaYT?.background()")
        Self.log.notice("kept YouTube in \(phone != nil ? "the phone's window" : "a window of its own", privacy: .public)")
    }

    /// Plays one of `upNext` (CarPlay), in the page, so it plays on with the screen off.
    func play(_ video: Video) {
        let id = video.id.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
        guard !id.isEmpty, let url = YouTubeLinks.watch(id) else { return }
        activateAudio()
        if videoPlace == .closed { videoPlace = .small }
        if webView == nil {
            Task { await start(opening: url); park() }
        } else if webView?.url == nil {
            // Made, but nothing loaded yet: no page to ask.
            playOnLoad = true
            webView?.load(URLRequest(url: url))
        } else {
            park()
            call("window.__limaYT ? window.__limaYT.playVideo('\(id)') : location.assign('/watch?v=\(id)')")
        }
    }

    /// The car connected: plays on, as a car's radio does. What was playing, else the
    /// video played last from where it was, else the first one listed.
    /// False when there's nothing to play yet.
    @discardableResult
    func playForCar() async -> Bool {
        let resumable = webView != nil && nowPlaying != nil
        if nowPlaying?.playing == true { return true }
        activateAudio()
        if resumable {
            call("window.__limaYT?.play()")
        } else if let last = LastPlayed.read(), let link = last.link {
            Self.log.notice("car: playing on \(last.video.id, privacy: .public) from \(Int(last.position))s")
            if webView == nil { await start(opening: link); park() } else { playOnLoad = true; webView?.load(URLRequest(url: link)) }
        } else if let first = queue.videos.first ?? upNext.first {
            queue.started(first.id)
            play(first)
        } else {
            return false
        }
        return true
    }

    // MARK: Play Next and the mini player

    func playNext(_ video: Video) { queue.playNext(video) }
    func playLast(_ video: Video) { queue.playLast(video) }
    func unqueue(_ id: String) { queue.remove(id) }
    func moveQueue(from source: IndexSet, to destination: Int) { queue.move(from: source, to: destination) }

    /// Next: the first video you chose with Play Next, else YouTube's own next.
    func next() {
        if let video = queue.next() { play(video) } else { call("window.__limaYT?.next()") }
    }

    func togglePlaying() {
        call("window.__limaYT?.toggle()")
    }

    /// The speeds CarPlay's speed button steps through, in order.
    static let rates: [Double] = [1, 1.25, 1.5, 2, 0.75]
    /// The speed set from CarPlay; YouTube's player keeps it for the videos after.
    private(set) var rate: Double = 1
    /// Whether this video plays again when it ends (until another one starts).
    private(set) var repeating = false

    /// The next speed in `rates`, shown as a quiet note on the phone too.
    func nextRate() {
        let index = Self.rates.firstIndex(of: rate).map { ($0 + 1) % Self.rates.count } ?? 0
        rate = Self.rates[index]
        call("window.__limaYT?.rate(\(rate))")
        show(note: rate == 1 ? "Normal speed" : "\(Self.rateText(rate)) speed")
    }

    func toggleRepeat() {
        repeating.toggle()
        call("window.__limaYT?.repeat(\(repeating))")
        show(note: repeating ? "Repeating this video" : "Repeat off")
    }

    /// "1.25×", "2×".
    static func rateText(_ rate: Double) -> String {
        (rate == rate.rounded() ? String(Int(rate)) : String(rate)) + "×"
    }

    /// A video a link points at, as the page lists it (title, channel), for Play Next.
    func video(for link: URL, in view: WKWebView? = nil) async -> Video? {
        guard let id = YouTubeLinks.videoID(link), id.count <= 20,
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        if let listed = upNext.first(where: { $0.id == id }) { return listed }
        let found = try? await (view ?? webView)?.callAsyncJavaScript("return window.__limaYT ? window.__limaYT.describe(id) : null",
                                                           arguments: ["id": id], in: nil, contentWorld: .page)
        if let item = found as? [String: Any], let video = Video(item) { return video }
        return Video(id: id, title: "YouTube video", thumbnail: URL(string: "https://i.ytimg.com/vi/\(id)/mqdefault.jpg"))
    }

    /// YouTube from the start, as after signing out: one page, no video.
    func goHome() {
        browser = nil
        videoPlace = .full
        lastPlace = YouTubeLinks.home
        nowPlaying = nil
        webView?.load(URLRequest(url: YouTubeLinks.home))
    }

    // MARK: The small window

    /// The page beside the video is the one you see.
    var browsing: Bool {
        guard page?.isWatching == true else { return browser != nil }
        return videoPlace != .full
    }
    /// The page the bar speaks for; nil while the one beside the video is being made.
    var front: YouTubePage? { browsing ? browser : page }
    /// The video fills the screen.
    var watching: Bool { !browsing && page?.isWatching == true }

    /// The video on the whole screen is the one playing, not the last one's news.
    var playingHere: Bool {
        guard watching, let now = nowPlaying else { return false }
        return now.playing && now.id == YouTubeLinks.videoID(page?.url)
    }

    private func playerMoved(_ page: YouTubePage) {
        let watching = page.isWatching
        // On a video, back from the edge makes it small; YouTube's own back would stop it.
        page.view.allowsBackForwardNavigationGestures = !watching
        edge.isEnabled = watching
        guard watching else {
            if browser == nil, YouTubeLinks.isYouTube(page.url), let url = page.url { lastPlace = url }
            return
        }
        // Ready beside the video before you ask, once it's clear you're staying.
        guard browser == nil else { return }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, self.watching, UIApplication.shared.applicationState == .active, AppRouter.shared.page == .youtube else { return }
            await self.makeBrowser()
        }
    }

    @ObservationIgnored private var making: Task<Void, Never>?

    /// Makes the page beside the video, at `url` or where you were.
    private func makeBrowser(at url: URL? = nil) async {
        if let making { await making.value }
        if let browser {
            if let url { browser.move(to: url) }
            return
        }
        let first = url ?? lastPlace
        let work = Task {
            let view = await WebViews.make(features: [YouTubeFeature(handler: self, browsing: true)], dataStore: Self.dataStore) { config in
                // Nothing plays here by itself, not even YouTube's silent previews.
                config.mediaTypesRequiringUserActionForPlayback = .all
            }
            view.navigationDelegate = self
            view.uiDelegate = self
            browser = YouTubePage(view) { [weak self] page in
                if YouTubeLinks.isYouTube(page.url), let url = page.url { self?.lastPlace = url }
            }
            view.load(URLRequest(url: first))
        }
        making = work
        await work.value
        making = nil
    }

    /// The video plays on in the small window, with YouTube behind it: at `url`, or
    /// where you were.
    func shrink(to url: URL? = nil) {
        guard page?.isWatching == true else { return }
        withAnimation(Motion.settle(UIAccessibility.isReduceMotionEnabled)) { videoPlace = .small }
        Task { await makeBrowser(at: url) }
    }

    func expand() {
        guard page?.isWatching == true else { return }
        withAnimation(Motion.settle(UIAccessibility.isReduceMotionEnabled)) { videoPlace = .full }
    }

    /// Stops the video and puts its window away. The list still offers it (`leftVideo`).
    func closeVideo() {
        withAnimation(Motion.quick(UIAccessibility.isReduceMotionEnabled)) { videoPlace = .closed }
        nowPlaying = nil
        guard let webView else { return }
        webView.evaluateJavaScript("window.__limaYT?.pause()") { [weak self] _, _ in
            MainActor.assumeIsolated {
                webView.load(URLRequest(url: YouTubeLinks.home))
                self?.park()
            }
        }
    }

    /// YouTube's tab is on screen again: the page behind a small video is there.
    func shown() {
        if browser == nil, page?.isWatching == true, videoPlace != .full { Task { await makeBrowser() } }
    }

    /// A video chosen in the page beside the player: it plays, full.
    func watch(_ link: URL) {
        guard let id = YouTubeLinks.videoID(link) else { return }
        videoPlace = .full
        if id == YouTubeLinks.videoID(page?.url) { return }
        if YouTubeLinks.query("list", in: link) != nil || YouTubeLinks.query("t", in: link) != nil {
            activateAudio()
            playOnLoad = true
            webView?.load(URLRequest(url: link))
        } else {
            play(Video(id: id, title: ""))
        }
    }

    @objc private func edgeSwiped(_ swipe: UIScreenEdgePanGestureRecognizer) {
        if swipe.state == .recognized, swipe.translation(in: swipe.view).x > 60 { shrink() }
    }

    // MARK: Moving about

    func go(_ place: YouTubeLinks.Place) { move(to: place.url) }

    /// In the page you see; a video on the whole screen goes small, and plays on.
    private func move(to url: URL) {
        if watching { shrink(to: url) }
        else if browsing { Task { await makeBrowser(at: url) } }
        else { page?.move(to: url) }
    }

    /// YouTube's tab tapped again: to the top of the page, and from there Home. From the
    /// top of a video, the small window, with YouTube behind it where you left it.
    func toTop() {
        guard let front, !front.toTop() else { return }
        if watching { shrink(); return }
        guard YouTubeLinks.Place.of(front.url) != .home else { return }
        go(.home)
    }

    /// The video you closed or left, to go back to from elsewhere in YouTube.
    var leftVideo: LastPlayed? {
        guard page?.isWatching != true else { return nil }
        return LastPlayed.read()
    }

    func resume(_ last: LastPlayed) {
        guard let link = last.link, let webView else { return }
        activateAudio()
        playOnLoad = true
        videoPlace = .full
        webView.load(URLRequest(url: link))
    }

    func search(_ text: String) {
        guard let url = YouTubeLinks.search(text) else { return }
        move(to: url)
    }

    var canGoBack: Bool { watching || front?.canGoBack == true }

    func goBack() { if watching { shrink() } else { front?.view.goBack() } }

    /// What the bar says: the video, or where you are in YouTube.
    var place: (title: String, detail: String) {
        YouTubeLinks.name(front?.url, title: front?.title ?? "", playing: nowPlaying.map { ($0.id, $0.title, $0.artist) })
    }

    /// The page's address to share: a video's own, without where you came from.
    var shareLink: URL? {
        guard let url = front?.url, YouTubeLinks.isYouTube(url) else { return nil }
        if let id = YouTubeLinks.videoID(url) { return URL(string: "https://youtu.be/\(id)") }
        return url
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
                MainActor.assumeIsolated { self?.call("window.__limaYT?.background()") }
            },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.call("window.__limaYT?.background()") }
            },
            // Short of memory: the page beside the video goes while it isn't on screen.
            center.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if AppRouter.shared.page != .youtube { self?.browser = nil } }
            },
            // A call or Siri takes the audio; it plays on once they give it back.
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
                MainActor.assumeIsolated {
                    if !began { self?.audioReady = false; self?.activateAudio() }
                    self?.call("window.__limaYT?.hold(\(began))")
                }
            },
            // Headphones taken out or the car gone: a pause, as in every player, so it
            // never goes on out of the phone's speaker.
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
                let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
                guard reason == .oldDeviceUnavailable else { return }
                MainActor.assumeIsolated {
                    guard self?.nowPlaying?.playing == true else { return }
                    Self.log.notice("audio route gone: paused")
                    self?.call("window.__limaYT?.pause()")
                }
            },
        ]
    }

    /// WebKit and YouTube both pause a video when the app leaves the screen; the page
    /// plays on unless you paused it (youtube-player.js), trying a few times, as the
    /// pause can come a moment later.
    private func enteredBackground() {
        if nowPlaying?.playing == true { activateAudio() }
        call("window.__limaYT?.background()")
    }

    /// Set once, before anything plays. Setting the category or activating the
    /// session while a video plays counts as an interruption: iOS sends the page a
    /// pause, and youtube-player.js (rightly) obeys pauses from the system.
    @ObservationIgnored private var audioReady = false
    /// The category only: making it active as Lima opens would stop other apps' audio.
    private func prepareAudio() {
        let session = AVAudioSession.sharedInstance()
        guard session.category != .playback || session.mode != .moviePlayback else { return }
        do { try session.setCategory(.playback, mode: .moviePlayback) }
        catch { Self.log.error("audio category: \(error.localizedDescription, privacy: .public)") }
    }

    private func activateAudio() {
        guard !audioReady else { return }
        let session = AVAudioSession.sharedInstance()
        do {
            prepareAudio()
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
            // Settings' Skip Sponsors off: no segments, and SponsorBlock isn't asked.
            guard AppRouter.shared.settings.skipSponsors, let id = body["id"] as? String, !id.isEmpty else { return ([], nil) }
            let segments = await SponsorBlock.fetch(id)
            return (segments.map { ["segment": $0.segment, "category": $0.category, "UUID": $0.UUID] }, nil)
        case "skipped":
            show(note: "Skipped sponsor")
        case "adSkipped":
            show(note: "Skipped ad")
        case "repeat":
            // Another video started: repeat was for the one before.
            repeating = body["on"] as? Bool ?? false
        case "queueNext":
            // The video ended, or the page's next (Lock Screen, AirPods, a car): Play Next first.
            return (queue.next()?.id, nil)
        case "nowPlaying":
            guard let id = body["id"] as? String else { break }
            if nowPlaying?.id != id { queue.started(id) }
            update(NowPlaying(
                id: id,
                title: body["title"] as? String ?? "",
                artist: body["artist"] as? String ?? "",
                artwork: (body["artwork"] as? String).flatMap(URL.init(string:)),
                duration: body["duration"] as? Double ?? 0,
                position: body["position"] as? Double ?? 0,
                playing: (body["playing"] as? Bool ?? false) && !(body["ad"] as? Bool ?? false),
                wanted: body["wanted"] as? Bool ?? true))
            if !(body["ad"] as? Bool ?? false), let now = nowPlaying, !now.title.isEmpty {
                let known = upNext.first { $0.id == id }
                LastPlayed(video: Video(id: id, title: now.title, channel: known?.channel ?? now.artist, length: known?.length ?? "",
                                        views: known?.views ?? "", thumbnail: now.artwork ?? known?.thumbnail),
                           position: now.position, duration: now.duration).write()
            }
        case "open":
            if let link = (body["href"] as? String).flatMap(URL.init(string:)), YouTubeLinks.isYouTube(link) { watch(link) }
        case "leave":
            if let link = (body["href"] as? String).flatMap(URL.init(string:)), YouTubeLinks.isYouTube(link) { shrink(to: link) }
        case "stopped":
            update(nil)
        case "upNext":
            let items = (body["items"] as? [[String: Any]] ?? []).compactMap(Video.init)
            // A page that lists nothing yet (still loading) doesn't empty the car's list.
            guard !items.isEmpty || upNext.isEmpty else { break }
            upNext = items
            upNextIsWatching = body["watching"] as? Bool ?? false
            Saved(items: items, watching: upNextIsWatching).write()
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
        // A video opened in the page beside the player plays in the player.
        if webView === browser?.view, action.targetFrame?.isMainFrame != false, YouTubeLinks.videoID(url) != nil {
            watch(YouTubeLinks.watchURL(forShorts: url) ?? url)
            return .cancel
        }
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

    /// A video Lima loaded by its link (the car, a cold start): played with its sound,
    /// as YouTube starts one without a tap muted, if at all.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard playOnLoad, webView === self.webView else { return }
        playOnLoad = false
        Task { [weak self] in
            for delay in [0.0, 1.5, 4.0] {
                try? await Task.sleep(for: .seconds(delay))
                self?.call("window.__limaYT?.play()")
            }
        }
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

    /// A video link's menu: Play Next and Play Last besides YouTube's usual.
    func webView(_ webView: WKWebView, contextMenuConfigurationFor elementInfo: WKContextMenuElementInfo) async -> UIContextMenuConfiguration? {
        guard let link = elementInfo.linkURL, YouTubeLinks.isYouTube(link), YouTubeLinks.shortsID(link) == nil,
              YouTubeLinks.videoID(link) != nil, let video = await video(for: link, in: webView) else { return nil }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self, weak webView] _ in
            UIMenu(title: video.title, children: [
                UIAction(title: "Play Next", image: UIImage(systemName: "text.line.first.and.arrowtriangle.forward")) { _ in
                    self?.queueWithToast(video, last: false)
                },
                UIAction(title: "Play Last", image: UIImage(systemName: "text.line.last.and.arrowtriangle.forward")) { _ in
                    self?.queueWithToast(video, last: true)
                },
                UIAction(title: "Open", image: UIImage(systemName: "play.rectangle")) { _ in
                    if webView === self?.browser?.view { self?.watch(link) } else { webView?.load(URLRequest(url: link)) }
                },
                UIAction(title: "Copy Link", image: UIImage(systemName: "doc.on.doc")) { _ in
                    UIPasteboard.general.url = link
                },
            ])
        }
    }

    func webView(_ webView: WKWebView, contextMenuForElement elementInfo: WKContextMenuElementInfo,
                 willCommitWithAnimator animator: any UIContextMenuInteractionCommitAnimating) {
        guard let link = elementInfo.linkURL else { return }
        animator.addCompletion { webView.load(URLRequest(url: link)) }
    }

    /// Queues a video and says so, with Undo.
    func queueWithToast(_ video: Video, last: Bool) {
        let before = queue
        if last { playLast(video) } else { playNext(video) }
        LimaToast.shared.show(last ? "Playing last" : "Playing next", detail: video.title) { [weak self] in
            self?.queue = before
        }
    }
}
