import Foundation
import Testing
@testable import Lima

/// CarPlay's Up Next list: the videos youtube-player.js sends, as the car shows them
/// ("<channel> · 8:01 · 15M views" under each title).
@MainActor
struct CarPlayUpNextTests {
    @Test func aListedVideoShowsItsChannelLengthAndViewsUnderItsTitle() throws {
        let video = try #require(YouTubePlayer.Video([
            "id": "wpnb9mJ83SU", "title": "Treasure in a Bottle", "channel": "Nintendo UK",
            "length": "8:01", "views": "15M views", "thumbnail": "https://i.ytimg.com/vi/wpnb9mJ83SU/mqdefault.jpg",
        ]))
        #expect(video.title == "Treasure in a Bottle")
        #expect(video.detail == "Nintendo UK · 8:01 · 15M views")
        #expect(video.thumbnail?.host() == "i.ytimg.com")
    }

    @Test func aLiveVideoWithoutALengthOrChannelShowsOnlyItsViewers() throws {
        let video = try #require(YouTubePlayer.Video(["id": "abcdefghijk", "title": "Live", "views": "1.2K watching"]))
        #expect(video.detail == "1.2K watching")
    }

    @Test func aFilmYouTubeSellsIsToldFromAVideo() {
        #expect(YouTubePlayer.Video(id: "a", title: "The Ten Commandments", channel: "Drama • 1956", length: "3:51:38").isFilm)
        #expect(!YouTubePlayer.Video(id: "b", title: "Trailer", channel: "HBO Max", length: "2:22").isFilm)
        #expect(!YouTubePlayer.Video(id: "c", title: "A mix", channel: "Songs • 1998", views: "3M views").isFilm)
    }

    @Test func anEntryWithoutAnIDOrTitleIsLeftOut() {
        #expect(YouTubePlayer.Video(["title": "No ID"]) == nil)
        #expect(YouTubePlayer.Video(["id": "abcdefghijk", "title": ""]) == nil)
    }

    @Test func choosingAVideoOpensItsWatchPage() {
        #expect(YouTubeLinks.watch("wpnb9mJ83SU")?.absoluteString == "https://m.youtube.com/watch?v=wpnb9mJ83SU")
    }
}
