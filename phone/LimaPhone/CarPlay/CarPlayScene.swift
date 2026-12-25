import CarPlay
import UIKit
import os

/// Lima in the car: one list of what YouTube lists next (a video's Up next, else
/// the home feed), each with its title, length and views. Choosing one plays it
/// in the iPhone's YouTube and shows Now Playing, whose Up Next comes back here.
/// Audio only, as CarPlay asks of audio apps; the video stays on the iPhone.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private static let log = Logger(subsystem: "dev.lima.phone", category: "carplay")

    private var interface: CPInterfaceController?
    private var list: CPListTemplate?
    private var watching: Task<Void, Never>?
    private var shown: [YouTubePlayer.Video] = []
    private var shownWatching = false
    private var pictures: [URL: UIImage] = [:]

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didConnect interfaceController: CPInterfaceController) {
        interface = interfaceController
        let player = YouTubePlayer.shared
        let list = CPListTemplate(title: "Up Next", sections: [])
        list.emptyViewTitleVariants = ["Nothing Up Next"]
        list.emptyViewSubtitleVariants = ["Videos show here once YouTube in Lima lists them."]
        self.list = list
        interfaceController.setRootTemplate(list, animated: false, completion: nil)

        let nowPlaying = CPNowPlayingTemplate.shared
        nowPlaying.isUpNextButtonEnabled = true
        nowPlaying.upNextTitle = "Up Next"
        nowPlaying.add(self)

        Task { await player.start() }
        refresh()
        watchList()
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        watching?.cancel()
        watching = nil
        CPNowPlayingTemplate.shared.remove(self)
        interface = nil
        list = nil
        shown = []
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
                    } onChange: { done.resume() }
                }
                guard !Task.isCancelled else { return }
                self?.refresh()
            }
        }
    }

    private func refresh() {
        let player = YouTubePlayer.shared
        let videos = Array(player.upNext.prefix(CPListTemplate.maximumItemCount))
        guard videos != shown || player.upNextIsWatching != shownWatching else { return }
        shown = videos
        shownWatching = player.upNextIsWatching
        let items = videos.map(item)
        list?.updateSections(items.isEmpty ? [] : [CPListSection(items: items, header: player.upNextIsWatching ? "Up Next" : "From YouTube", sectionIndexTitle: nil)])
    }

    private func item(_ video: YouTubePlayer.Video) -> CPListItem {
        let item = CPListItem(text: video.title, detailText: video.detail,
                              image: video.thumbnail.flatMap { pictures[$0] } ?? UIImage(systemName: "play.rectangle"))
        item.accessoryType = .none
        item.handler = { [weak self] _, completion in
            MainActor.assumeIsolated {
                Self.log.notice("carplay: play \(video.id, privacy: .public)")
                YouTubePlayer.shared.play(video)
                self?.showNowPlaying()
            }
            completion()
        }
        if let url = video.thumbnail, pictures[url] == nil {
            Task { [weak self, weak item] in
                guard let picture = await Self.picture(url) else { return }
                self?.pictures[url] = picture
                item?.setImage(picture)
            }
        }
        return item
    }

    private func showNowPlaying() {
        guard let interface, interface.topTemplate !== CPNowPlayingTemplate.shared else { return }
        interface.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }

    /// A video's thumbnail from YouTube's image server, cropped to CarPlay's list size.
    private static func picture(_ url: URL) async -> UIImage? {
        guard url.host() == "i.ytimg.com",
              let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let image = UIImage(data: data) else { return nil }
        let side = CPListItem.maximumImageSize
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
        MainActor.assumeIsolated { interface?.popToRootTemplate(animated: true, completion: nil) }
    }
}
