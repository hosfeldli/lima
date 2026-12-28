import XCTest

/// Which page Lima opens on, and the widgets' `lima://` links, in the real app.
final class StartPageFlowTests: XCTestCase {
    @MainActor
    func testTheChosenPageOpensOnAColdLaunchAndALinkWinsOverIt() throws {
        let app = XCUIApplication.fresh()
        app.launch()
        XCTAssertFalse(app.tabBars.buttons["Pages"].exists, "pages are in Search")
        app.openSettings()
        let picker = app.buttons["settings-start-page"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.tap()
        app.buttons["Cookbook"].firstMatch.tap()
        // A cold launch opens the Cookbook.
        app.terminate()
        app.launch()
        XCTAssertTrue(app.navigationBars["Cookbook"].waitForExistence(timeout: 10), "Lima didn't open on the Cookbook")

        // The Quick Note widget's link wins: the Notebook, with a quick note.
        app.open(URL(string: "lima://note/new")!)
        let text = app.textViews["quick-note-text"]
        XCTAssertTrue(text.waitForExistence(timeout: 10), "No quick note")
        text.tap()  // On a real iPhone the sheet may not have the keyboard yet.
        text.typeText("Quick note from the widget")
        app.buttons["quick-note-save"].tap()
        XCTAssertTrue(app.navigationBars["Notebook"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Quick note from the widget"].waitForExistence(timeout: 5), "The quick note wasn't kept")

        // Open in Lima's link: the page list, in Search.
        app.openSettings()

        // Back to Search, as before.
        app.buttons["settings-start-page"].firstMatch.tap()
        app.buttons["Search"].firstMatch.tap()
    }
}
