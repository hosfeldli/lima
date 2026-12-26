import Foundation
import Testing
@testable import Lima

@Suite("YouTube's bar")
struct YouTubeBarTests {
    @Test func everyPlaceIsKnownByItsOwnAddress() {
        for place in YouTubeLinks.Place.allCases { #expect(YouTubeLinks.Place.of(place.url) == place) }
        #expect(YouTubeLinks.Place.of(URL(string: "https://m.youtube.com/playlist?list=PL1")) == nil)
        #expect(YouTubeLinks.Place.of(URL(string: "https://accounts.google.com/")) == nil)
        #expect(YouTubeLinks.Place.of(nil) == nil)
    }

    @Test func searchingKeepsTheWordsAsTyped() {
        let url = YouTubeLinks.search("  C++ & a cat? ")
        #expect(url?.absoluteString.hasPrefix("https://m.youtube.com/results?search_query=") == true)
        #expect(YouTubeLinks.query("search_query", in: url) == "C++ & a cat?")
        #expect(url?.absoluteString.contains("+") == false)
        #expect(YouTubeLinks.search("   ") == nil)
    }

    @Test func theBarNamesTheVideoElseWhereYouAre() {
        let watch = YouTubeLinks.watch("aqz-KE-bpKQ")
        let playing = (id: "aqz-KE-bpKQ", title: "Big Buck Bunny", channel: "Blender")
        #expect(YouTubeLinks.name(watch, title: "x - YouTube", playing: playing) == ("Big Buck Bunny", "Blender"))
        // Another page, with that video still the last one played.
        #expect(YouTubeLinks.name(YouTubeLinks.home, title: "YouTube", playing: playing) == ("Search YouTube", "Home"))
        #expect(YouTubeLinks.name(watch, title: "Bunny - YouTube", playing: nil) == ("Bunny", "YouTube"))
        #expect(YouTubeLinks.name(YouTubeLinks.search("open movie"), title: "", playing: nil) == ("open movie", "Results in YouTube"))
        #expect(YouTubeLinks.name(nil, title: "", playing: nil).title == "YouTube")
    }

    @MainActor @Test func theLookIsInstalledWithTheOtherScripts() throws {
        #expect(YouTubeFeature.scripts.contains("youtube-look"))
        for name in YouTubeFeature.scripts { #expect(Bundle.main.url(forResource: name, withExtension: "js") != nil) }
    }
}
