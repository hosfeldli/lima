import CoreGraphics
import Testing
@testable import Lima

/// A swipe down on the video makes it small; anything else is the page's or YouTube's.
@MainActor
struct SwipeDownTests {
    @Test func onlyATouchOnTheVideoCounts() {
        #expect(SwipeDown.onVideo(10, width: 390))
        #expect(SwipeDown.onVideo(219, width: 390))
        #expect(!SwipeDown.onVideo(240, width: 390), "the page below it scrolls")
    }

    @Test func alongAndUpAreYouTubes() {
        #expect(SwipeDown.isDown(CGPoint(x: 20, y: 300)))
        #expect(!SwipeDown.isDown(CGPoint(x: 300, y: 100)), "moving through the video")
        #expect(!SwipeDown.isDown(CGPoint(x: 0, y: -300)), "full screen")
    }

    @Test func farOrFastGoesThroughAndALittleFallsBack() {
        #expect(SwipeDown.goesThrough(SwipeDown.share(200, height: 700), speed: 0))
        #expect(SwipeDown.goesThrough(0.08, speed: 900), "a flick")
        #expect(!SwipeDown.goesThrough(0.1, speed: 50))
        #expect(!SwipeDown.goesThrough(0.5, speed: -600), "pushed back up")
        #expect(SwipeDown.share(-40, height: 700) == 0)
        #expect(SwipeDown.share(9000, height: 700) == 1)
    }
}
