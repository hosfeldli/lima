import CarPlay
import UIKit
import os

/// Lima in the car: what you chose with Play Next, then what YouTube lists next
/// (a video's Up next, else the home feed), each with its channel, length and
/// views under its title. Choosing one plays it
/// in the iPhone's YouTube and shows Now Playing, whose Up Next comes back here.
/// Audio only, as CarPlay asks of audio apps; the video stays on the iPhone.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private static let log = Logger(subsystem: "dev.lima.phone", category: "carplay")

    private var interface: CPInterfaceController?
    private var list: CPListTemplate?
    private var watching: Task<Void, Never>?
    private var shown: [Shelf] = []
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
                        _ = YouTubePlayer.shared.queue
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
    static func shelves(queue: [YouTubePlayer.Video], upNext: [YouTubePlayer.Video], watching: Bool, limit: Int) -> [Shelf] {
        let chosen = Array(queue.prefix(limit))
        let ids = Set(chosen.map(\.id))
        let listed = Array(upNext.filter { !ids.contains($0.id) }.prefix(max(0, limit - chosen.count)))
        var out: [Shelf] = []
        if !chosen.isEmpty { out.append(Shelf(header: "Play Next", videos: chosen)) }
        if !listed.isEmpty { out.append(Shelf(header: watching ? "Up Next" : "From YouTube", videos: listed)) }
        return out
    }

    private func refresh() {
        let player = YouTubePlayer.shared
        let shelves = Self.shelves(queue: player.queue.videos, upNext: player.upNext, watching: player.upNextIsWatching,
                                   limit: CPListTemplate.maximumItemCount)
        guard shelves != shown else { return }
        shown = shelves
        list?.updateSections(shelves.map { shelf in
            CPListSection(items: shelf.videos.map(item), header: shelf.header, sectionIndexTitle: nil)
        })
    }

    private func item(_ video: YouTubePlayer.Video) -> CPListItem {
        let item = CPListItem(text: video.title, detailText: video.detail,
                              image: video.thumbnail.flatMap { pictures[$0] } ?? UIImage(systemName: "play.rectangle"))
        item.accessoryType = .none
        item.handler = { [weak self] _, completion in
            MainActor.assumeIsolated {
                Self.log.notice("carplay: play \(video.id, privacy: .public)")
                YouTubePlayer.shared.unqueue(video.id)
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
