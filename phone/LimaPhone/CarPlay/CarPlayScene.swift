import CarPlay
import UIKit
import os

/// Lima in the car, in two tabs:
/// - Up Next: what you chose with Play Next, then what YouTube lists next (a video's
///   Up next, else the home feed), each with its channel, length and views.
/// - Home: YouTube's own (YouTubeFeeds), opening with a strip of thumbnails, then
///   the videos as rows.
/// Connecting plays on: what was playing, else the last video from where it was.
/// Choosing one plays it in the iPhone's YouTube and shows Now Playing, with Lima's
/// speed and repeat buttons; its Up Next comes back to the first tab.
/// Audio only, as CarPlay asks of audio apps; the video stays on the iPhone.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private static let log = Logger(subsystem: "dev.lima.phone", category: "carplay")

    private var interface: CPInterfaceController?
    private var tabs: CPTabBarTemplate?
    private var list: CPListTemplate?
    private var feedLists: [YouTubeFeeds.Feed: CPListTemplate] = [:]
    private var watching: Task<Void, Never>?
    private var shown: [Shelf] = []
    private var shownFeeds: [YouTubeFeeds.Feed: [YouTubePlayer.Video]] = [:]
    private var pictures: [URL: UIImage] = [:]

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didConnect interfaceController: CPInterfaceController) {
        interface = interfaceController
        let player = YouTubePlayer.shared
        let list = CPListTemplate(title: "Up Next", sections: [])
        list.emptyViewTitleVariants = ["Nothing Up Next"]
        list.emptyViewSubtitleVariants = ["Videos show here once YouTube in Lima lists them."]
        list.tabTitle = "Up Next"
        list.tabImage = UIImage(systemName: "list.bullet")
        self.list = list

        let home = CPListTemplate(title: "Home", sections: [])
        home.emptyViewTitleVariants = ["Loading Home"]
        home.emptyViewSubtitleVariants = ["YouTube's Home shows here in a moment."]
        home.tabTitle = "Home"
        home.tabImage = UIImage(systemName: "house")
        feedLists = [.home: home]

        let tabs = CPTabBarTemplate(templates: [list, home])
        tabs.delegate = self
        self.tabs = tabs

        let nowPlaying = CPNowPlayingTemplate.shared
        nowPlaying.isUpNextButtonEnabled = true
        nowPlaying.upNextTitle = "Up Next"
        nowPlaying.add(self)

        // Plays on as you get in, as a car's radio does, and shows what's playing
        // (unless Settings' Play When CarPlay Connects is off).
        player.carConnected()
        interfaceController.setRootTemplate(tabs, animated: false) { [weak self] _, _ in
            MainActor.assumeIsolated {
                // Now Playing goes on top of the tabs, so only once they're there.
                self?.rooted = true
                if self?.showWhenRooted == true { self?.showNowPlaying() }
            }
        }
        if AppRouter.shared.settings.playInCar {
            Task { [weak self] in
                if await player.playForCar() { self?.showNowPlaying() }
            }
        }
        YouTubeFeeds.shared.refresh()
        refresh()
        watchList()
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        watching?.cancel()
        watching = nil
        CPNowPlayingTemplate.shared.remove(self)
        YouTubePlayer.shared.carGone()
        VideoVoice.shared.carShowsHome = false
        interface = nil
        rooted = false
        showWhenRooted = false
        pushing = false
        shownButtons = nil
        tabs = nil
        list = nil
        feedLists = [:]
        shown = []
        shownFeeds = [:]
    }

    /// Redraws the list each time the player's changes (Observation, no polling).
    private func watchList() {
        watching?.cancel()
        watching = Task { [weak self] in
            while !Task.isCancelled {
                await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                    withObservationTracking {
                        _ = YouTubePlayer.shared.upNext
                        _ = YouTubePlayer.shared.upNextIsWatching
                        _ = YouTubePlayer.shared.queue
                        _ = YouTubePlayer.shared.repeating
                        _ = YouTubePlayer.shared.rate
                        _ = YouTubeFeeds.shared.videos
                        _ = YouTubeFeeds.shared.read
                        _ = VideoVoice.shared.found
                        _ = VideoVoice.shared.started
                        _ = VideoVoice.shared.listShown
                    } onChange: { done.resume() }
                }
                guard !Task.isCancelled else { return }
                self?.refresh()
            }
        }
    }

    /// One section of the car's list: its header and videos.
    struct Shelf: Equatable {
        var header: String
        var videos: [YouTubePlayer.Video]
    }

    /// Play Next above Up Next (or "From YouTube", the home feed), together at most `limit` videos.
    /// What Siri just found goes first, so its numbers are the ones Siri read out.
    static func shelves(found: VideoVoice.Found? = nil, queue: [YouTubePlayer.Video], upNext: [YouTubePlayer.Video], watching: Bool, limit: Int) -> [Shelf] {
        if let found, !found.videos.isEmpty {
            let first = Array(found.videos.prefix(limit)), ids = Set(first.map(\.id))
            return [Shelf(header: "Found for \"\(found.words)\"", videos: first)]
                + shelves(queue: queue.filter { !ids.contains($0.id) }, upNext: upNext.filter { !ids.contains($0.id) }, watching: watching, limit: limit - first.count)
        }
        let chosen = Array(queue.prefix(limit))
        let ids = Set(chosen.map(\.id))
        let listed = Array(upNext.filter { !ids.contains($0.id) }.prefix(max(0, limit - chosen.count)))
        var out: [Shelf] = []
        if !chosen.isEmpty { out.append(Shelf(header: "Play Next", videos: chosen)) }
        if !listed.isEmpty { out.append(Shelf(header: watching ? "Up Next" : "From YouTube", videos: listed)) }
        return out
    }

    /// The rows of the Up Next tab now; a row's place is its number, for Siri too.
    static func upNextRows() -> [Shelf] {
        let player = YouTubePlayer.shared
        return shelves(found: VideoVoice.shared.found, queue: player.queue.videos, upNext: player.upNext, watching: player.upNextIsWatching,
                       limit: CPListTemplate.maximumItemCount)
    }

    static func homeRows() -> [YouTubePlayer.Video] {
        Array((YouTubeFeeds.shared.videos[.home] ?? []).prefix(CPListTemplate.maximumItemCount - 1))
    }

    private var started = VideoVoice.shared.started
    private var listShown = VideoVoice.shared.listShown

    /// The screen goes where Siri does: a list it reads, then the video it plays.
    private func followSiri() {
        let voice = VideoVoice.shared
        if voice.listShown != listShown {
            listShown = voice.listShown
            if voice.found != nil { showUpNext() } else { showList() }
        }
        if voice.started != started {
            started = voice.started
            showNowPlaying()
        }
    }

    private func showList() {
        guard let interface, interface.templates.count > 1 else { return }
        interface.popToRootTemplate(animated: true, completion: nil)
    }

    private func showUpNext() {
        showList()
        VideoVoice.shared.carShowsHome = false
        if let list { tabs?.select(list) }
    }

    private func refresh() {
        updateButtons()
        for (feed, template) in feedLists { refresh(feed, in: template) }
        let shelves = Self.upNextRows()
        if shelves != shown {
            shown = shelves
            var number = 0
            list?.updateSections(shelves.map { shelf in
                CPListSection(items: shelf.videos.map { number += 1; return item($0, number: number) }, header: shelf.header, sectionIndexTitle: nil)
            })
        }
        followSiri()
    }

    /// Home: a strip of the first videos' thumbnails, then every video as a row.
    private func refresh(_ feed: YouTubeFeeds.Feed, in template: CPListTemplate) {
        let feeds = YouTubeFeeds.shared
        let videos = Self.homeRows()
        if videos.isEmpty, feeds.read.contains(feed) {
            template.emptyViewTitleVariants = ["Nothing on Home"]
            template.emptyViewSubtitleVariants = ["Open YouTube in Lima on your iPhone, then look again."]
        }
        guard shownFeeds[feed] != videos else { return }
        shownFeeds[feed] = videos
        guard !videos.isEmpty else { template.updateSections([]); return }
        let strip = Self.strip(Array(videos.prefix(Self.stripCount)), title: "Top of Home")
        template.updateSections([
            CPListSection(items: [strip(self)]),
            CPListSection(items: videos.enumerated().map { item($0.element, number: $0.offset + 1) }, header: "From YouTube", sectionIndexTitle: nil),
        ])
    }

    /// How many thumbnails a strip shows: as many as CarPlay allows, at most 8.
    static var stripCount: Int { min(8, Int(CPMaximumNumberOfGridImages)) }

    /// A row of thumbnails; tapping one plays its video.
    private static func strip(_ videos: [YouTubePlayer.Video], title: String) -> (CarPlaySceneDelegate) -> CPListImageRowItem {
        { scene in
            let placeholder = UIImage(systemName: "play.rectangle") ?? UIImage()
            let row = CPListImageRowItem(text: title, images: videos.map { $0.thumbnail.flatMap { scene.pictures[$0] } ?? placeholder })
            row.listImageRowHandler = { [weak scene] _, index, completion in
                MainActor.assumeIsolated {
                    if videos.indices.contains(index) { scene?.choose(videos[index]) }
                }
                completion()
            }
            row.handler = { _, completion in completion() }
            Task { [weak scene, weak row] in
                var images: [UIImage] = []
                for video in videos {
                    if let url = video.thumbnail, let cached = scene?.pictures[url] { images.append(cached); continue }
                    var picture: UIImage?
                    if let url = video.thumbnail { picture = await Self.picture(url, size: CPListImageRowItem.maximumImageSize) }
                    if let url = video.thumbnail, let picture { scene?.pictures[url] = picture }
                    images.append(picture ?? placeholder)
                }
                row?.update(images)
            }
            return row
        }
    }

    private var shownButtons: String?

    /// Now Playing's own buttons: the speed, and repeating this video.
    private func updateButtons() {
        let player = YouTubePlayer.shared
        let state = "\(player.rate) \(player.repeating)"
        guard state != shownButtons else { return }
        shownButtons = state
        // An image of the speed itself: CarPlay's own speed button reads the rate from
        // Now Playing, which WebKit doesn't fill in, so it showed "0×".
        let speed = CPNowPlayingImageButton(image: Self.speedImage(YouTubePlayer.rateText(player.rate))) { _ in
            MainActor.assumeIsolated { YouTubePlayer.shared.nextRate() }
        }
        let repeatImage = UIImage(systemName: player.repeating ? "repeat.1.circle.fill" : "repeat") ?? UIImage()
        let again = CPNowPlayingImageButton(image: repeatImage) { _ in
            MainActor.assumeIsolated { YouTubePlayer.shared.toggleRepeat() }
        }
        CPNowPlayingTemplate.shared.updateNowPlayingButtons([speed, again])
    }

    /// "1.5×" drawn as a template image, so CarPlay tints it like its other buttons.
    private static func speedImage(_ text: String) -> UIImage {
        let side = CPNowPlayingButtonMaximumImageSize
        // As large as fits: "1.25×" needs a smaller size than "2×".
        var font = UIFont.systemFont(ofSize: side.height * 0.5, weight: .semibold)
        let width = (text as NSString).size(withAttributes: [.font: font]).width
        if width > side.width * 0.92 { font = font.withSize(font.pointSize * side.width * 0.92 / width) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        return UIGraphicsImageRenderer(size: side, format: format).image { _ in
            let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.black]
            let size = (text as NSString).size(withAttributes: attributes)
            (text as NSString).draw(at: CGPoint(x: (side.width - size.width) / 2, y: (side.height - size.height) / 2),
                                    withAttributes: attributes)
        }.withRenderingMode(.alwaysTemplate)
    }

    private func choose(_ video: YouTubePlayer.Video) {
        Self.log.notice("carplay: play \(video.id, privacy: .public)")
        VideoVoice.shared.clearFound()
        YouTubePlayer.shared.unqueue(video.id)
        YouTubePlayer.shared.play(video)
        showNowPlaying()
    }

    /// A row, with the number Siri knows it by.
    private func item(_ video: YouTubePlayer.Video, number: Int) -> CPListItem {
        let item = CPListItem(text: "\(number). \(video.title)", detailText: video.detail,
                              image: video.thumbnail.flatMap { pictures[$0] } ?? UIImage(systemName: "play.rectangle"))
        item.accessoryType = .none
        item.handler = { [weak self] _, completion in
            MainActor.assumeIsolated { self?.choose(video) }
            completion()
        }
        if let url = video.thumbnail, pictures[url] == nil {
            Task { [weak self, weak item] in
                guard let picture = await Self.picture(url, size: CPListItem.maximumImageSize) else { return }
                self?.pictures[url] = picture
                item?.setImage(picture)
            }
        }
        return item
    }

    /// The tabs are on the car's screen.
    private var rooted = false
    private var showWhenRooted = false
    private var pushing = false

    /// Once, however fast you choose: CarPlay ends an app that shows the same screen twice.
    private func showNowPlaying() {
        guard rooted else { showWhenRooted = true; return }
        guard let interface, !pushing, !interface.templates.contains(where: { $0 === CPNowPlayingTemplate.shared }) else { return }
        pushing = true
        interface.pushTemplate(CPNowPlayingTemplate.shared, animated: true) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.pushing = false }
        }
    }

    /// A video's thumbnail from YouTube's image server, cropped to `side` (a list row's
    /// picture, or one in a strip).
    private static func picture(_ url: URL, size side: CGSize) async -> UIImage? {
        guard url.host() == "i.ytimg.com",
              let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let image = UIImage(data: data) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        return UIGraphicsImageRenderer(size: side, format: format).image { _ in
            let scale = max(side.width / image.size.width, side.height / image.size.height)
            let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
            UIBezierPath(roundedRect: CGRect(origin: .zero, size: side), cornerRadius: 4).addClip()
            image.draw(in: CGRect(x: (side.width - size.width) / 2, y: (side.height - size.height) / 2, width: size.width, height: size.height))
        }
    }
}

extension CarPlaySceneDelegate: CPNowPlayingTemplateObserver {
    nonisolated func nowPlayingTemplateUpNextButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
        MainActor.assumeIsolated {
            showUpNext()
        }
    }
}

extension CarPlaySceneDelegate: CPTabBarTemplateDelegate {
    /// Home is read again when you open it after a while.
    nonisolated func tabBarTemplate(_ tabBarTemplate: CPTabBarTemplate, didSelect selectedTemplate: CPTemplate) {
        MainActor.assumeIsolated {
            VideoVoice.shared.carShowsHome = selectedTemplate === feedLists[.home]
            YouTubeFeeds.shared.refresh()
        }
    }
}
