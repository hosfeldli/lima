import XCTest

/// The pages in the real app: the overview, closing with Undo, a swipe that closes
/// a card, search, reopening, and swiping along the address bar.
final class TabOverviewFlowTests: XCTestCase {
    @MainActor
    func testPagesCloseComeBackAndSwipe() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-browse.pages", "(\"https://example.com/\", \"https://example.org/\", \"https://example.net/\")",
                                "-browse.titles", "(\"First\", \"Second\", \"Third\")", "-browse.selected", "0"]
        app.launch()
        app.tabBars.buttons["Search"].tap()
        let pages = app.buttons["show-pages"]
        XCTAssertTrue(pages.waitForExistence(timeout: 15))
        XCTAssertEqual(pages.value as? String, "3 open")
        sleep(3)
        shot(app, "1-page")

        pages.tap()
        XCTAssertTrue(app.staticTexts["3 Pages"].waitForExistence(timeout: 5))
        sleep(1)
        shot(app, "2-overview")

        // Close with the cross, then Undo.
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["2 Pages"].waitForExistence(timeout: 5))
        shot(app, "3-closed")
        app.buttons["toast-undo"].tap()
        XCTAssertTrue(app.staticTexts["3 Pages"].waitForExistence(timeout: 5), "Undo brings the page back")

        // A card swiped away.
        let card = app.staticTexts["Second"].firstMatch
        XCTAssertTrue(card.exists)
        card.swipeLeft(velocity: .fast)
        XCTAssertTrue(app.staticTexts["2 Pages"].waitForExistence(timeout: 5), "a swipe closes a card")
        app.buttons["recently-closed"].tap()
        XCTAssertTrue(app.navigationBars["Recently Closed"].waitForExistence(timeout: 5))
        shot(app, "4-recently-closed")
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'Second'")).firstMatch.tap()
        XCTAssertTrue(pages.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["3 Pages"].waitForNonExistence(timeout: 5))
        XCTAssertEqual(pages.value as? String, "3 open")

        // It came back last and in front: a swipe right along the address goes to the one before.
        sleep(3)
        let address = app.staticTexts["example.org"].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.swipeRight(velocity: .fast)
        XCTAssertTrue(app.staticTexts["example.net"].firstMatch.waitForExistence(timeout: 5), "a swipe goes to the page beside")

        pages.tap()
        let search = app.textFields["search-pages"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("nothing here")
        XCTAssertTrue(app.staticTexts["No Results for “nothing here”"].waitForExistence(timeout: 5))
        shot(app, "5-search")
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.textFields["search-pages"].waitForNonExistence(timeout: 5))
        shot(app, "6-back")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
