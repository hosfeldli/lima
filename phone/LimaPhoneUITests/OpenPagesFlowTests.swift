import XCTest

/// The page list in the real app: pages that belong together, closing with Undo, a
/// swipe that closes one, reopening, and holding the button and sliding to a page.
final class OpenPagesFlowTests: XCTestCase {
    @MainActor
    func testPagesCloseComeBackAndSlide() throws {
        let app = XCUIApplication.fresh()
        app.launchArguments += ["-browse.pages", "(\"https://example.com/\", \"https://example.org/\", \"https://example.net/\")",
                                "-browse.titles", "(\"First\", \"Second\", \"Third\")", "-browse.selected", "0",
                                "-browse.groups", "(\"11111111-1111-1111-1111-111111111111\", \"11111111-1111-1111-1111-111111111111\", \"22222222-2222-2222-2222-222222222222\")"]
        let tabs = ["Flights to Rome", "Hotel", "Museum hours", "Train times"].enumerated().map { index, title in
            // The hotel's never loads: its page's own title would take the Mac's place.
            "{\"key\":\"m\(index)\",\"url\":\"https://\(title == "Hotel" ? "hotel.invalid" : "example.com")/mac\(index)\",\"title\":\"\(title)\",\"selected\":\(title == "Museum hours"),\"used\":\(100 - index)}"
        }
        app.launchEnvironment["LIMA_MACS"] = "[{\"device\":\"mac1\",\"name\":\"Test MacBook\",\"connected\":true,\"tabs\":[\(tabs.joined(separator: ","))]}]"
        app.launch()
        let pages = app.buttons["show-pages"]
        XCTAssertTrue(pages.waitForExistence(timeout: 15))
        XCTAssertEqual(pages.value as? String, "3 open")
        // Left alone a while first: the first tap after that must still count.
        sleep(8)
        shot(app, "1-page")

        pages.tap()
        let panel = app.descendants(matching: .any)["pages-panel"]
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["2 pages from example.com"].exists, "pages opened from one another are together")
        sleep(1)
        shot(app, "2-pages")
        // One place at a time: the Mac's tabs are behind its name, all of them, the one in front first.
        XCTAssertFalse(app.staticTexts["Flights to Rome"].exists, "the Mac's tabs aren't among the iPhone's")
        let mac = app.buttons["place-mac"], phone = app.buttons["place-phone"]
        XCTAssertEqual(phone.label, "This iPhone, 3 open")
        XCTAssertEqual(mac.label, "Test MacBook, 4 open")
        mac.tap()
        XCTAssertTrue(app.staticTexts["Train times"].waitForExistence(timeout: 5))
        XCTAssertLessThan(app.staticTexts["Museum hours"].frame.minY, app.staticTexts["Flights to Rome"].frame.minY, "the tab in front is first")
        XCTAssertFalse(app.staticTexts["2 pages from example.com"].exists)
        sleep(1)
        shot(app, "2b-mac-tabs")
        phone.tap()
        XCTAssertTrue(app.staticTexts["2 pages from example.com"].waitForExistence(timeout: 5))

        // A page swiped aside closes, opens nothing, and comes back with Undo.
        let second = app.staticTexts["Second"].firstMatch
        XCTAssertTrue(second.exists)
        // A short one opens nothing, and closes nothing.
        let row = second.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        row.press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: -30, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
        sleep(1)
        XCTAssertTrue(panel.exists && second.exists, "a short swipe opens and closes nothing")
        let start = row.withOffset(CGVector(dx: 180, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: -40, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
        // (The toast names the page too, so its group's label is what goes.)
        let together = app.staticTexts["2 pages from example.com"]
        XCTAssertTrue(together.waitForNonExistence(timeout: 4), "a swipe closes a page")
        XCTAssertTrue(panel.exists, "the swipe opened no page")
        shot(app, "3-closed")
        app.buttons["toast-undo"].tap()
        XCTAssertTrue(together.waitForExistence(timeout: 5), "Undo brings the page back")

        // Closing the group together, then one of them again from Recently Closed.
        app.buttons["Close All"].firstMatch.tap()
        XCTAssertTrue(together.waitForNonExistence(timeout: 5))
        XCTAssertTrue(panel.exists, "the list stays when the page in front closes")
        app.buttons["recently-closed"].tap()
        XCTAssertTrue(app.navigationBars["Recently Closed"].waitForExistence(timeout: 5))
        shot(app, "4-recently-closed")
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'Second'")).firstMatch.tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertEqual(pages.value as? String, "2 open")

        // Hold the button, slide up to the other page and let go, all in one touch.
        sleep(3)
        pages.tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        sleep(1)
        let other = app.staticTexts["example.net"].firstMatch.frame
        shot(app, "5-two-pages")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertTrue(pages.waitForExistence(timeout: 5))
        let there = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: other.midX, dy: other.midY))
        pages.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.6, thenDragTo: there, withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5), "letting go on a page goes there")
        XCTAssertTrue(app.staticTexts["example.net"].firstMatch.waitForExistence(timeout: 5))
        shot(app, "6-slid")

        // A swipe along the bar goes to the page beside it.
        let bar = app.staticTexts["example.net"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        bar.withOffset(CGVector(dx: 90, dy: 0)).press(forDuration: 0.05, thenDragTo: bar.withOffset(CGVector(dx: -130, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(app.staticTexts["example.org"].firstMatch.waitForExistence(timeout: 5), "a swipe goes to the page beside")

        // The same bar finds an open page by typing, beside the web.
        sleep(1)
        app.staticTexts["example.org"].firstMatch.tap()
        let field = app.textFields["address"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(panel.exists, "the open pages show before you type")
        sleep(1)
        shot(app, "7-ready-to-type")
        field.typeText("example net")
        XCTAssertTrue(app.staticTexts["On this iPhone"].waitForExistence(timeout: 5) || app.staticTexts["ON THIS IPHONE"].exists)
        XCTAssertTrue(app.staticTexts["Search the web for “example net”"].exists)
        shot(app, "8-typed")
        app.staticTexts["example.net"].firstMatch.tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["example.net"].firstMatch.waitForExistence(timeout: 5), "choosing it goes there")

        // A Mac's tab opens here as a page of its own.
        let count = pages.value as? String
        pages.tap()
        XCTAssertTrue(mac.waitForExistence(timeout: 5))
        mac.tap()
        XCTAssertTrue(app.staticTexts["Hotel"].waitForExistence(timeout: 5))
        app.staticTexts["Hotel"].tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
        XCTAssertNotEqual(pages.value as? String, count)
        XCTAssertTrue(app.buttons["Hotel"].waitForExistence(timeout: 5), "the bar names it as the Mac did")
        shot(app, "9-mac-tab-here")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
