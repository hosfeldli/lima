import XCTest

/// A private page in Search and browse, in the real app: opened from the page
/// menu, marked Private, listed apart in the pages, closed with Close All, and
/// gone after a relaunch.
final class PrivatePagesFlowTests: XCTestCase {
    @MainActor
    func testAPrivatePageIsMarkedListedApartAndClosed() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-browse.pages", "()", "-browse.titles", "()"]
        app.launch()
        app.tabBars.buttons["Search"].tap()

        let more = app.buttons["browse-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        app.buttons["New Private Page"].tap()
        let marker = app.descendants(matching: .any)["private-marker"]
        XCTAssertTrue(marker.waitForExistence(timeout: 5), "a private page is marked Private")
        XCTAssertTrue(app.descendants(matching: .any)["private-intro"].waitForExistence(timeout: 5))
        shot(app, "1-private-page")

        app.buttons["Cancel"].tap()
        let pages = app.buttons["show-pages"]
        XCTAssertTrue(pages.waitForExistence(timeout: 5))
        XCTAssertEqual(pages.value as? String, "1 open", "the count is the private pages'")
        pages.tap()
        XCTAssertTrue(app.descendants(matching: .any)["private-section"].waitForExistence(timeout: 5), "private pages are listed apart")
        shot(app, "2-pages")
        app.buttons["close-private"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["private-section"].waitForExistence(timeout: 2))
        app.buttons["Done"].tap()
        XCTAssertFalse(marker.waitForExistence(timeout: 2), "back to an ordinary page")

        // Left open, a private page is gone after a relaunch.
        more.tap()
        app.buttons["New Private Page"].tap()
        XCTAssertTrue(marker.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        app.tabBars.buttons["Search"].tap()
        XCTAssertTrue(app.buttons["browse-more"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any)["private-marker"].exists, "a relaunch starts without private pages")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
