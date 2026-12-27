import Foundation
import Testing
@testable import Lima

/// The watch over a video that was asked for (PlayWatch): when it plays, when to ask
/// or load again, and when to go on to another. The real thing, with YouTube, is
/// phone/scripts/car_matrix.py.
struct PlayWatchTests {
    typealias Page = PlayWatch.Page

    private func steps(_ watch: inout PlayWatch, _ pages: [Page?], loading: Double = 0, failed: Bool = false) -> [PlayWatch.Step] {
        pages.map { watch.see($0, loading: loading, failed: failed, seconds: 1) }
    }

    @Test func aVideoIsPlayingOnlyOnceItsPositionMoves() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(steps(&watch, [Page(id: "a", playing: true), Page(id: "a", playing: true), Page(id: "a", position: 1, playing: true)]) == [.wait, .wait, .done])
    }

    @Test func theVideoBeforePlayingOnIsNotTheOneAskedFor() {
        var watch = PlayWatch(target: "b", before: "a")
        let old = (1...10).map { Page(id: "a", position: Double($0), playing: true) as Page? }
        let seen = steps(&watch, old)
        #expect(!seen.contains(.done))
        #expect(seen.last == .load)
    }

    @Test func aThirdVideoYouWentToCounts() {
        var watch = PlayWatch(target: "b", before: "a")
        #expect(steps(&watch, [Page(id: "c", position: 1, playing: true, chosen: true), Page(id: "c", position: 2, playing: true, chosen: true)]).last == .done)
    }

    @Test func aThirdVideoYouTubePutOnByItselfDoesNot() {
        var watch = PlayWatch(target: "b", before: "a")
        let seen = steps(&watch, (1...5).map { Page(id: "c", position: Double($0), playing: true) as Page? })
        #expect(!seen.contains(.done))
        #expect(seen.contains(.load), "the one asked for, within a few seconds")
    }

    @Test func nextCountsOnceItIsAnotherVideo() {
        var watch = PlayWatch(target: nil, before: "a")
        #expect(!steps(&watch, [Page(id: "a", position: 1, playing: true), Page(id: "a", position: 2, playing: true)]).contains(.done))
        #expect(steps(&watch, [Page(id: "x", position: 0, playing: true), Page(id: "x", position: 1, playing: true)]).last == .done)
    }

    @Test func aVideoThatCannotPlayIsSkippedAfterAMomentNotAtOnce() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(steps(&watch, Array(repeating: Page(id: "a", problem: true), count: 3)) == [.wait, .wait, .skip])
    }

    @Test func aMutedOrPausedVideoIsAskedToPlay() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(steps(&watch, [Page(id: "a")]) == [.nudge])
        #expect(steps(&watch, [Page(id: "a", position: 1, playing: true, muted: true), Page(id: "a", position: 2, playing: true, muted: true)]).last == .nudge)
    }

    @Test func aLoadThatFailedIsTriedAgainSoon() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(steps(&watch, [nil, nil, nil], failed: true) == [.wait, .wait, .load])
    }

    @Test func aSlowConnectionGetsMoreTimeAndAPageStillFillingIsLeftAlone() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(watch.patience == 10)
        #expect(steps(&watch, Array(repeating: nil, count: 10)).last == .load)
        #expect(watch.patience == 18)
        let filling = (1...30).map { Page(id: "a", playing: true, buffered: Double($0) * 0.1) as Page? }
        #expect(!steps(&watch, filling).contains(.load))
    }

    @Test func anAdIsWaitedOut() {
        var watch = PlayWatch(target: "a", before: nil)
        #expect(Set(steps(&watch, Array(repeating: Page(id: "a", playing: true, ad: true), count: 40)).map(\.description)) == ["wait"])
    }

    @Test func aFinishedVideoIsNotPlayedOn() {
        func last(_ position: Double, _ duration: Double) -> Bool {
            YouTubePlayer.LastPlayed(video: .init(id: "a", title: "A"), position: position, duration: duration).finished
        }
        #expect(last(18.8, 19) && last(630, 634))
        #expect(!last(10, 19) && !last(500, 634))
        #expect(!last(5000, 0), "a live video has no end")
    }
}

private extension PlayWatch.Step { var description: String { "\(self)" } }
