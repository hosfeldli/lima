import XCTest

extension XCUIApplication {
    /// Lima as if you hadn't been in it lately: it opens on your start page.
    @MainActor
    static func fresh() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["LIMA_FRESH"] = "1"
        return app
    }
}

/// Coming back after iOS closed Lima: YouTube is where you left it.
final class ComeBackTests: XCTestCase {
    @MainActor
    func testTheVideoIsThereAgainPausedWhereItWas() throws {
        let app = XCUIApplication()
        app.launchEnvironment["LIMA_FRESH"] = "1"
        app.launchArguments = ["-LimaYouTubeOpen", "https://m.youtube.com/watch?v=aqz-KE-bpKQ&t=60s"]
        app.launch()
        app.tabBars.buttons["YouTube"].tap()
        let named = app.buttons.matching(NSPredicate(format: "identifier == 'youtube-bar' AND label CONTAINS 'Big Buck Bunny'")).firstMatch
        XCTAssertTrue(named.waitForExistence(timeout: 25))
        sleep(6)
        for time in 1...2 {
            XCUIDevice.shared.press(.home)
            XCTAssertTrue(app.wait(for: .runningBackground, timeout: 20) || app.state == .runningBackgroundSuspended)
            sleep(3)
            app.terminate()
            app.launchEnvironment = [:]
            app.launchArguments = []
            app.launch()
            XCTAssertTrue(app.tabBars.buttons["YouTube"].isSelected, "back in YouTube, time \(time)")
            XCTAssertTrue(named.waitForExistence(timeout: 25), "on the same video, time \(time)")
            sleep(6)
            shot(app, "back-\(time)")
        }
        // Paused: Search has its mini player, with a play button.
        app.tabBars.buttons["Search"].tap()
        XCTAssertTrue(app.buttons["Play"].firstMatch.waitForExistence(timeout: 5), "paused, not playing by itself")
        shot(app, "paused")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
