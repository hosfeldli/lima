import Foundation
import Testing
@testable import Lima

struct AddressInputTests {
    @Test(arguments: [
        ("lima.dev", "https://lima.dev"),
        ("en.wikipedia.org/wiki/Lime", "https://en.wikipedia.org/wiki/Lime"),
        ("https://example.com/a?b=1", "https://example.com/a?b=1"),
        ("http://example.com", "http://example.com"),
        ("localhost:3000", "http://localhost:3000"),
        ("192.168.1.1/admin", "http://192.168.1.1/admin"),
        ("  apple.com  ", "https://apple.com"),
    ])
    func addressesOpenDirectly(text: String, expected: String) {
        #expect(AddressInput.destination(for: text)?.absoluteString == expected)
    }

    @Test(arguments: ["lime pie recipe", "3.14", "swift", "what is lima.dev", "c++", "zoom://join"])
    func anythingElseSearchesGoogle(text: String) throws {
        let url = try #require(AddressInput.destination(for: text))
        #expect(url.host() == "www.google.com")
        #expect(url.path() == "/search")
    }

    @Test func plusSignsSurviveTheSearch() {
        #expect(AddressInput.search("c++").absoluteString == "https://www.google.com/search?q=c%2B%2B")
    }

    @Test func emptyTextGoesNowhere() {
        #expect(AddressInput.destination(for: "   ") == nil)
    }

    @Test func hostDropsWWW() {
        #expect(AddressInput.displayHost(URL(string: "https://www.theverge.com/tech")) == "theverge.com")
    }
}

struct YouTubeLinksTests {
    @Test(arguments: [
        ("https://www.youtube.com/shorts/abcDEF12345", "abcDEF12345"),
        ("https://m.youtube.com/shorts/abc_DEF-123?feature=share", "abc_DEF-123"),
        ("https://youtube.com/shorts/abcDEF12345/", "abcDEF12345"),
    ])
    func shortsBecomeWatchPages(link: String, id: String) {
        #expect(YouTubeLinks.watchURL(forShorts: URL(string: link))?.absoluteString == "https://m.youtube.com/watch?v=\(id)")
    }

    @Test(arguments: [
        "https://m.youtube.com/watch?v=abcDEF12345",
        "https://m.youtube.com/@channel/shorts",
        "https://example.com/shorts/abcDEF12345",
        "https://m.youtube.com/shorts/",
    ])
    func otherLinksStay(link: String) {
        #expect(YouTubeLinks.watchURL(forShorts: URL(string: link)) == nil)
    }

    @Test func videoIDs() {
        #expect(YouTubeLinks.videoID(URL(string: "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=10")) == "dQw4w9WgXcQ")
        #expect(YouTubeLinks.videoID(URL(string: "https://youtu.be/dQw4w9WgXcQ")) == "dQw4w9WgXcQ")
    }
}

struct SponsorBlockTests {
    @Test func asksByHashPrefixOnly() {
        // SHA-256("dQw4w9WgXcQ") starts with "5f6b".
        let request = SponsorBlock.request(for: "dQw4w9WgXcQ")
        let url = request.url!.absoluteString
        #expect(url.hasPrefix("https://sponsor.ajay.app/api/skipSegments/\(SponsorBlock.hashPrefix("dQw4w9WgXcQ"))?"))
        #expect(SponsorBlock.hashPrefix("dQw4w9WgXcQ") == "5f6b")
        #expect(!url.contains("dQw4w9WgXcQ"))
    }

    @Test func keepsOnlyThisVideosSegments() {
        let json = """
        [{"videoID":"other","segments":[{"segment":[1,2],"category":"sponsor","UUID":"x"}]},
         {"videoID":"mine","segments":[{"segment":[30,60],"category":"sponsor","UUID":"b","actionType":"skip"},
                                      {"segment":[5,10],"category":"sponsor","UUID":"a"},
                                      {"segment":[9,9],"category":"sponsor","UUID":"bad"}]}]
        """
        let segments = SponsorBlock.segments(for: "mine", in: Data(json.utf8))
        #expect(segments.map(\.UUID) == ["a", "b"])
    }
}

struct BlockedCounterTests {
    @Test func matchesHostsAndTheirSubdomains() {
        let hosts: Set<String> = ["doubleclick.net", "ads.example.com"]
        #expect(BlockedCounter.matches("doubleclick.net", in: hosts))
        #expect(BlockedCounter.matches("stats.g.doubleclick.net", in: hosts))
        #expect(BlockedCounter.matches("cdn.ads.example.com", in: hosts))
        #expect(!BlockedCounter.matches("example.com", in: hosts))
        #expect(!BlockedCounter.matches("net", in: hosts))
    }
}
