import Foundation
import Testing
import WebKit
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
        for name in YouTubeFeature.scripts + YouTubeFeature.browsingScripts { #expect(Bundle.main.url(forResource: name, withExtension: "js") != nil) }
    }

    @Test func suggestionsAreReadAndNeverRepeatWhatYouTyped() throws {
        let answer = Data(#"["blender op",["Blender Op","blender open movie","blender opacity"],[],{}]"#.utf8)
        #expect(YouTubeSuggestions.read(answer, typed: "blender op") == ["blender open movie", "blender opacity"])
        #expect(YouTubeSuggestions.read(Data("<html>".utf8), typed: "x").isEmpty)
        #expect(YouTubeLinks.query("q", in: YouTubeSuggestions.url(for: "C++ & cats")) == "C++ & cats")
        #expect(YouTubeSuggestions.url(for: " ") == nil)
    }

    @MainActor @Test func theOpenTabTappedAgainStaysAndSaysSo() {
        let router = AppRouter(file: FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).json"))
        router.tapped(.youtube)
        #expect(router.page == .youtube && router.tapsAgain == 0)
        router.tapped(.youtube)
        #expect(router.page == .youtube && router.tapsAgain == 1)
        router.open(.page(.pages))
        #expect(router.page == .search && router.showingPages)
    }
}

/// Hears messages as YouTubePlayer does.
@MainActor private final class Heard: NSObject, WKScriptMessageHandlerWithReply {
    var numbers: [Int] = []
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        if let number = message.body as? Int { numbers.append(number) }
        replyHandler(nil, nil)
    }
}

@Suite("YouTube's messages")
@MainActor struct YouTubeMessageTests {
    @Test func messagesAreHeardInTheOrderThePageSentThem() async throws {
        let heard = Heard(), config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(WeakReplyHandler(heard), contentWorld: .page, name: "heard")
        let view = WKWebView(frame: .zero, configuration: config)
        _ = try await view.callAsyncJavaScript("await Promise.all([...Array(500).keys()].map(n => window.webkit.messageHandlers.heard.postMessage(n))); return 1",
                                               contentWorld: .page)
        #expect(heard.numbers == Array(0..<500))
    }
}
