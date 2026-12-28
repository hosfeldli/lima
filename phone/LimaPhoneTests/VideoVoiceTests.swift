import Foundation
import Testing
@testable import Lima

@MainActor
@Suite("YouTube by voice")
struct VideoVoiceTests {
    typealias Video = YouTubePlayer.Video
    private let bunny = Video(id: "bunny1", title: "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film", channel: "Blender")
    private let sintel = Video(id: "sintel", title: "Sintel - Open Movie", channel: "Blender")
    private let cats = Video(id: "cats01", title: "10 Cats 😹 | Funny", channel: "Pets")

    @Test func aNumberIsHeardHoweverYouSayIt() {
        for (said, number) in ["3": 3, "three": 3, "number three": 3, "the third one": 3, "play the third video": 3, "3rd": 3, "Number 12": 12, "one": 1, "twentieth": 20] {
            #expect(VideoVoice.number(in: said) == number, "\(said)")
        }
        for said in ["ten cats", "three blue one brown", "", "2001 a space odyssey", "number"] { #expect(VideoVoice.number(in: said) == nil, "\(said)") }
    }

    @Test func aVideoIsFoundByRoughlyWhatItsCalled() {
        let all = [bunny, sintel, cats]
        #expect(VideoVoice.matches("the bunny one", in: all) == [bunny])
        #expect(VideoVoice.matches("cat video", in: all) == [cats])
        #expect(VideoVoice.matches("blender", in: all) == [bunny, sintel])
        #expect(VideoVoice.matches("the video", in: all).isEmpty && VideoVoice.matches("dogs", in: all).isEmpty)
    }

    @Test func severalAreOfferedByNumberAndOneIsPlayed() {
        #expect(VideoVoice.answer("bunny", [bunny]) == .one(bunny))
        #expect(VideoVoice.answer("sintel open movie", [bunny, sintel]) == .one(sintel))
        #expect(VideoVoice.answer("blender", [bunny, sintel, cats, bunny]) == .several([bunny, sintel, cats]))
        #expect(VideoVoice.answer("x", []) == nil)
        #expect(VideoVoice.read([bunny, cats]) == "1, Big Buck Bunny 60fps 4K. 2, 10 Cats.")
    }

    @Test func aNumberPastTheListIsRefusedPlainly() throws {
        let voice = VideoVoice()
        #expect(try voice.video(2, in: [bunny, sintel]) == sintel)
        #expect(throws: SiriFailure.other("The list only goes up to 2.")) { try voice.video(3, in: [bunny, sintel]) }
        #expect(throws: SiriFailure.self) { try voice.video(1, in: []) }
    }

    @Test func whatYouTubeAnswersIsOfferedOrSaidPlainly() async throws {
        let many = VideoVoice { _ in [self.bunny, self.sintel, self.cats] }
        #expect(try await many.find("zqx wvut") == .several([bunny, sintel, cats]))
        #expect(many.found?.videos == [bunny, sintel, cats] && many.listShown == 1)
        // The next number is counted in what Siri just read out.
        #expect(try await many.find("the second one") == .one(sintel))
        many.clearFound()
        #expect(many.found == nil)
        await #expect(throws: SiriFailure.other("YouTube didn't answer. Check your connection and try again.")) { try await VideoVoice { _ in nil }.find("zqx wvut") }
        await #expect(throws: SiriFailure.other("I couldn't find zqx wvut on YouTube.")) { try await VideoVoice { _ in [] }.find("zqx wvut") }
    }

    @Test func theCarNumbersWhatSiriFoundFirst() {
        let found = VideoVoice.Found(words: "cats", videos: [cats, sintel])
        let shelves = CarPlaySceneDelegate.shelves(found: found, queue: [sintel], upNext: [bunny, cats], watching: true, limit: 12)
        #expect(shelves.map(\.header) == ["Found for \"cats\"", "Up Next"])
        #expect(shelves.flatMap(\.videos) == [cats, sintel, bunny])
        #expect(CarPlaySceneDelegate.shelves(found: found, queue: [bunny], upNext: [], watching: true, limit: 2).flatMap(\.videos) == [cats, sintel])
    }

    @Test func siriHasNoMoreThanTenShortcuts() {
        #expect(LimaShortcuts.appShortcuts.count == 10)
        #expect(VideoNumber.allCases.map(\.rawValue) == Array(1...20))
    }
}
