import XCTest

extension XCUIApplication {
    /// Search's list of open pages, by its link: where pairing and Settings are.
    @MainActor
    func openPageList() {
        open(URL(string: "lima://open/pages")!)
        XCTAssertTrue(buttons["panel-settings"].waitForExistence(timeout: 10), "the page list opens")
    }

    @MainActor
    func openSettings() {
        openPageList()
        buttons["panel-settings"].tap()
        XCTAssertTrue(navigationBars["Settings"].waitForExistence(timeout: 5))
    }

    @MainActor
    func closeSettings() { navigationBars.buttons["Done"].firstMatch.tap() }
}
