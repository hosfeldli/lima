import XCTest

/// Recipe timers between a Mac and the phone, against a local relay. Run by
/// phone/scripts/timer_sync_e2e.py, which starts services/sync-relay/relay.py,
/// pairs a "Mac" there with a code, puts a running timer for step 2 of a recipe
/// it also saved in the phone's Cookbook, and checks what the phone puts back.
/// Without LIMA_RELAY_URL (any other run) it's skipped.
final class TimerSyncFlowTests: XCTestCase {
    @MainActor
    func testATimerFromTheMacShowsOnItsStepAndThePhonesChangesGoBack() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let relay = environment["LIMA_RELAY_URL"], let code = environment["LIMA_SYNC_CODE"],
              let title = environment["LIMA_SYNC_RECIPE_TITLE"] else {
            throw XCTSkip("Run by phone/scripts/timer_sync_e2e.py against a local relay")
        }
        let app = XCUIApplication.fresh()
        app.launchEnvironment["LIMA_RELAY_URL"] = relay
        app.launch()

        // Pair: a wrong code says so, the Mac's code pairs.
        app.openPageList()
        app.buttons["place-mac"].tap()
        app.buttons["pair-mac"].tap()
        let field = app.textFields["sync-code"]
        guard field.waitForExistence(timeout: 10) else {
            shot(app, "0-no-code-field")
            return XCTFail("No code field on the Sync screen:\n\(app.debugDescription)")
        }
        field.tap()
        field.typeText("B3QK2-1F5HB-2XTNK-KBZYZ-00GHQ-8\n")
        XCTAssertTrue(app.staticTexts["sync-failure"].waitForExistence(timeout: 15), "a wrong code must say so")
        shot(app, "1-wrong-code")
        app.buttons["sync-code-clear"].tap()
        field.tap()
        field.typeText(code + "\n")
        XCTAssertTrue(app.descendants(matching: .any)["sync-paired"].waitForExistence(timeout: 15))
        shot(app, "2-paired")

        // The recipe is the Mac's own page; its timers are in Cook along, step by step.
        app.closeSettings()
        app.tabBars.buttons["Cookbook"].tap()
        let recipe = app.cookbookCard(title)
        XCTAssertTrue(recipe.waitForExistence(timeout: 10))
        shot(app, "2b-cookbook")
        recipe.tap()
        let page = app.webViews["recipe-page"]
        let cook = page.buttons.matching(NSPredicate(format: "label IN {'Cook along', 'Back to cooking'}")).firstMatch
        XCTAssertTrue(page.buttons["More servings"].waitForExistence(timeout: 20), "the recipe page didn't draw")
        shot(app, "2c-recipe")
        // Its method, with Cook along, is the book's next page.
        page.reveal(cook)
        XCTAssertTrue(cook.exists, "the method's page")
        cook.tap()
        shot(app, "3-cook-along")
        let step = { (n: Int) in page.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "step \(n) of")).firstMatch }
        XCTAssertTrue(step(1).waitForExistence(timeout: 10))

        // Start step 1's own 5 minutes here.
        let start = page.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Start 5'")).firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 5), "step 1 has no timer:\n\(app.debugDescription)")
        start.tap()
        XCTAssertTrue(page.buttons["Pause"].waitForExistence(timeout: 5))
        shot(app, "3-started-step-1-timer")

        // Step 2 shows the Mac's running 10 minutes; pause it here.
        page.buttons["Next step"].tap()
        XCTAssertTrue(step(2).waitForExistence(timeout: 5))
        let macTimer = page.buttons["Pause"]
        XCTAssertTrue(macTimer.waitForExistence(timeout: 20), "the Mac's timer didn't show on its step")
        shot(app, "4-mac-timer-on-step-2")
        macTimer.tap()
        XCTAssertTrue(page.buttons["Resume"].waitForExistence(timeout: 5))
        shot(app, "5-paused")

        // The Mac answers by starting step 3's: it arrives live.
        page.buttons["Next step"].tap()
        XCTAssertTrue(step(3).waitForExistence(timeout: 5))
        XCTAssertTrue(page.buttons["Pause"].waitForExistence(timeout: 40), "the Mac's new timer didn't arrive while Lima was open")
        shot(app, "6-mac-started-another")
        page.buttons["Leave Cook along"].tap()
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = ProcessInfo.processInfo.environment["LIMA_SHOTS"] {
            try? png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        }
    }
}
