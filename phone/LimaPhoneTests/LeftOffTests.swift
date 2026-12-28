import Foundation
import Testing
@testable import Lima

/// Coming back to the video you left, after iOS closed Lima meanwhile.
@MainActor
struct LeftOffTests {
    private typealias LeftOff = YouTubePlayer.LeftOff
    private let file = FileManager.default.temporaryDirectory.appendingPathComponent("left-off-\(UUID().uuidString).json")

    private func left(video: String? = "aqz-KE-bpKQ", onYouTube: Bool = true, at: Date = .now) -> LeftOff {
        LeftOff(video: video, place: YouTubeLinks.search("bread"), onYouTube: onYouTube, at: at)
    }

    @Test func whereYouWereIsKept() {
        let now = left()
        now.write(to: file)
        let read = LeftOff.read(from: file)
        #expect(read?.video == now.video)
        #expect(read?.place == now.place)
        #expect(read?.onYouTube == true)
    }

    @Test func afterHalfADayYouStartAfresh() {
        left().write(to: file)
        #expect(LeftOff.read(now: .now.addingTimeInterval(11 * 3600), from: file) != nil)
        #expect(LeftOff.read(now: .now.addingTimeInterval(13 * 3600), from: file) == nil)
    }

    @Test func limaOpensOnYouTubeIfYouLeftThereElseOnYourStartPage() throws {
        try JSONEncoder().encode(AppSettings(startPage: .notebook)).write(to: file)
        #expect(AppRouter(file: file, leftOnYouTube: true).page == .youtube)
        #expect(AppRouter(file: file).page == .notebook)
    }
}
