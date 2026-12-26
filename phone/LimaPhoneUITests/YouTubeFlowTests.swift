import XCTest

/// Lima's bar in YouTube, on the real youtube.com: the list, a place in it and a search.
/// With pictures of the other screens in dark, which share its look.
final class YouTubeFlowTests: XCTestCase {
    @MainActor
    func testTheBarGoesEverywhereInYouTubeAndSearchesIt() throws {
        let app = XCUIApplication()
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
        let app = XCUIApplication()
        app.launchArguments = ["-LimaYouTubeOpen", "https://m.youtube.com/watch?v=aqz-KE-bpKQ"]
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS 'Big Buck Bunny'")).firstMatch
            .waitForExistence(timeout: 25), "the bar names the video")
        sleep(5)
        shot(app, "8-video")
        // Home, and back to the video from the list; the tab tapped again goes Home.
        let bar = app.buttons["youtube-bar"]
        app.tabBars.buttons["YouTube"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS 'Home'")).firstMatch.waitForExistence(timeout: 8), "the tab again goes Home")
        bar.tap()
        XCTAssertTrue(app.buttons["youtube-resume"].waitForExistence(timeout: 5), "the video you left")
        sleep(1)
        shot(app, "8b-back-to-video")
        app.buttons["youtube-resume"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS 'Big Buck Bunny'")).firstMatch.waitForExistence(timeout: 20))
        sleep(5)
        app.tabBars.buttons["Search"].tap()
        sleep(1)
        shot(app, "9-mini-player")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
