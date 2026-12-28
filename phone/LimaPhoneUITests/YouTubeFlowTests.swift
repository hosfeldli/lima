import XCTest

/// Lima's bar in YouTube, on the real youtube.com: the list, a place in it and a search.
/// With pictures of the other screens in dark, which share its look.
final class YouTubeFlowTests: XCTestCase {
    @MainActor
    func testTheBarGoesEverywhereInYouTubeAndSearchesIt() throws {
        let app = XCUIApplication.fresh()
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        let bar = app.buttons["youtube-bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "the bar shows at once")
        sleep(6)
        shot(app, "1-home")

        bar.tap()
        let panel = app.otherElements["youtube-panel"], field = app.textFields["youtube-search"]
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["youtube-subscriptions"].exists)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "ready to type")
        sleep(1)
        shot(app, "2-list")
        field.typeText("blender open")
        XCTAssertTrue(app.buttons["youtube-suggestion"].firstMatch.waitForExistence(timeout: 8), "YouTube's suggestions")
        shot(app, "2b-suggestions")
        field.typeText(" movie\n")
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'blender open movie'")).firstMatch.waitForExistence(timeout: 15),
                      "the bar says what was searched")
        sleep(6)
        shot(app, "3-results")

        bar.tap()
        // The list rises with the keyboard.
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        app.buttons["youtube-you"].tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label BEGINSWITH 'You,'")).firstMatch.waitForExistence(timeout: 15))
        sleep(3)
        shot(app, "4-you")

        // Its own bar is gone, and Lima's look holds in a list and the settings.
        app.tabBars.buttons["Notebook"].tap()
        sleep(1)
        shot(app, "5-notebook")
        app.openPageList()
        sleep(1)
        shot(app, "6-pages")
        app.buttons["panel-settings"].tap()
        sleep(1)
        shot(app, "7-settings")
    }

    /// A video: the bar names it, and it goes on in the mini player elsewhere.
    @MainActor
    func testTheBarNamesTheVideoAndTheMiniPlayerFollows() throws {
        let app = XCUIApplication.fresh()
        app.launchArguments = ["-LimaCarDriver", "YES", "-LimaYouTubeOpen", "https://m.youtube.com/watch?v=aqz-KE-bpKQ"]
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS 'Big Buck Bunny'")).firstMatch
            .waitForExistence(timeout: 25), "the bar names the video")
        sleep(5)
        shot(app, "8-video")
        // Down to the small window: YouTube behind it, the video still playing.
        let bar = app.buttons["youtube-bar"], video = app.descendants(matching: .any)["small-video"], toggle = app.buttons["small-video-toggle"]
        app.buttons["youtube-back"].tap()
        XCTAssertTrue(video.waitForExistence(timeout: 5), "the video goes small")
        XCTAssertTrue(barSays(app, "Home", within: 15), "YouTube is behind it")
        sleep(5)
        XCTAssertEqual(toggle.label, "Pause", "it plays on")
        shot(app, "8b-small")
        // Searching keeps it playing.
        bar.tap()
        app.textFields["youtube-search"].typeText("blender open movie\n")
        XCTAssertTrue(barSays(app, "blender open movie", within: 15))
        sleep(5)
        XCTAssertTrue(video.exists)
        XCTAssertEqual(toggle.label, "Pause", "it plays on while you search")
        shot(app, "8c-small-search")
        // A tap makes it full again, the same video; the tab again makes it small.
        video.tap()
        XCTAssertTrue(barSays(app, "Big Buck Bunny", within: 5))
        XCTAssertFalse(video.exists)
        sleep(1)
        shot(app, "8d-full-again")
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(video.waitForExistence(timeout: 5))
        XCTAssertTrue(barSays(app, "blender open movie", within: 5), "the search is still behind it")
        // Another video, chosen behind it, plays full.
        app.buttons["small-video-close"].tap()
        XCTAssertTrue(video.waitForNonExistence(timeout: 5))
        bar.tap()
        XCTAssertTrue(app.buttons["youtube-resume"].waitForExistence(timeout: 5), "the video you closed")
        app.buttons["youtube-resume"].tap()
        XCTAssertTrue(barSays(app, "Big Buck Bunny", within: 20))
        sleep(6)
        app.tabBars.buttons["Search"].tap()
        sleep(1)
        shot(app, "9-mini-player")
    }

    /// A swipe down on the video: small, playing on, over YouTube's Home.
    @MainActor
    func testASwipeDownOnTheVideoGoesHome() throws {
        let app = XCUIApplication.fresh()
        app.launchArguments = ["-LimaCarDriver", "YES", "-LimaYouTubeOpen", "https://m.youtube.com/watch?v=aqz-KE-bpKQ"]
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(barSays(app, "Big Buck Bunny", within: 25))
        XCTAssertTrue(app.buttons["Picture in Picture"].waitForExistence(timeout: 20), "it plays")
        let video = app.descendants(matching: .any)["small-video"], toggle = app.buttons["small-video-toggle"]
        let page = app.webViews.firstMatch
        func swipe(from: CGFloat, to: CGFloat, _ speed: XCUIGestureVelocity) {
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
                .press(forDuration: 0.02, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)), withVelocity: speed, thenHoldForDuration: 0.3)
        }
        // A little way, and held: it goes back.
        swipe(from: 0.1, to: 0.2, .slow)
        sleep(1)
        XCTAssertFalse(video.exists, "a small pull falls back")
        // Below the video the page scrolls.
        swipe(from: 0.8, to: 0.5, .default)
        swipe(from: 0.5, to: 0.7, .default)
        sleep(1)
        XCTAssertFalse(video.exists, "only the video goes small")
        swipe(from: 0.1, to: 0.6, .default)
        XCTAssertTrue(video.waitForExistence(timeout: 5), "the video goes small")
        XCTAssertTrue(barSays(app, "Home", within: 15), "Home is behind it")
        sleep(4)
        XCTAssertEqual(toggle.label, "Pause", "it plays on")
        shot(app, "8g-swiped-home")
        // From a search, a swipe down goes Home too.
        app.buttons["youtube-bar"].tap()
        app.textFields["youtube-search"].typeText("blender open movie\n")
        XCTAssertTrue(barSays(app, "blender open movie", within: 15))
        video.tap()
        XCTAssertTrue(video.waitForNonExistence(timeout: 5))
        sleep(1)
        swipe(from: 0.1, to: 0.6, .default)
        XCTAssertTrue(video.waitForExistence(timeout: 5))
        XCTAssertTrue(barSays(app, "Home", within: 15), "Home, not the search")
    }

    /// A video chosen in the page behind the small window takes its place, full.
    @MainActor
    func testAVideoChosenBehindTheSmallWindowPlaysFull() throws {
        let app = XCUIApplication.fresh()
        app.launchArguments = ["-LimaCarDriver", "YES", "-LimaYouTubeOpen", "https://m.youtube.com/watch?v=aqz-KE-bpKQ"]
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(barSays(app, "Big Buck Bunny", within: 25))
        // From down in the comments: the small window still shows the video.
        sleep(4)
        app.webViews.firstMatch.swipeUp()
        app.buttons["youtube-bar"].tap()
        app.textFields["youtube-search"].typeText("sintel open movie\n")
        let video = app.descendants(matching: .any)["small-video"]
        XCTAssertTrue(video.waitForExistence(timeout: 5))
        XCTAssertTrue(barSays(app, "sintel", within: 15))
        sleep(6)
        shot(app, "8f-small-after-scrolling")
        // Blender's own upload: others by that name may not play in a phone's browser.
        let chosen = app.webViews.links.matching(NSPredicate(format: "label CONTAINS[c] 'Open Movie by Blender'")).firstMatch
        XCTAssertTrue(chosen.waitForExistence(timeout: 10))
        chosen.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        XCTAssertTrue(video.waitForNonExistence(timeout: 8), "it opens full")
        XCTAssertTrue(app.buttons["Make Video Small"].waitForExistence(timeout: 15))
        sleep(6)
        shot(app, "8e-chosen")
        XCTAssertTrue(barSays(app, "Sintel", within: 5))
        // Only there while the video on screen is the one playing.
        XCTAssertTrue(app.buttons["Picture in Picture"].waitForExistence(timeout: 15), "the new video plays")
    }

    @MainActor
    private func barSays(_ app: XCUIApplication, _ words: String, within seconds: TimeInterval) -> Bool {
        app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS[c] %@", words)).firstMatch.waitForExistence(timeout: seconds)
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
