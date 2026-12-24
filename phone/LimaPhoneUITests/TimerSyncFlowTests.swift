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
        let app = XCUIApplication()
        app.launchEnvironment["LIMA_RELAY_URL"] = relay
        app.launch()

        // Pair: a wrong code says so, the Mac's code pairs.
        app.tabBars.buttons["Pages"].tap()
        app.buttons["Pair with Your Mac"].tap()
        let field = app.textFields["sync-code"]
        guard field.waitForExistence(timeout: 10) else {
            shot(app, "0-no-code-field")
            return XCTFail("No code field on the Sync screen:\n\(app.debugDescription)")
        }
        field.tap()
        field.typeText("B3QK2-1F5HB-2XTNK-KBZYZ-00GHQ-8\n")
        XCTAssertTrue(app.staticTexts["sync-failure"].waitForExistence(timeout: 15), "a wrong code must say so")
        shot(app, "1-wrong-code")
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40) + code + "\n")
        XCTAssertTrue(app.descendants(matching: .any)["sync-paired"].waitForExistence(timeout: 15))
        shot(app, "2-paired")
        app.buttons["Done"].firstMatch.tap()

        // The Mac's running timer shows on step 2 of the recipe.
        app.tabBars.buttons["Cookbook"].tap()
        let recipe = app.staticTexts[title].firstMatch
        XCTAssertTrue(recipe.waitForExistence(timeout: 10))
        recipe.tap()
        let macTimer = app.buttons["Pause the 10 min timer"]
        XCTAssertTrue(macTimer.waitForExistence(timeout: 20), "the Mac's timer didn't show on its step")
        shot(app, "3-mac-timer-on-step-2")

        // Pause it here, start step 1's: both go back to the relay.
        macTimer.tap()
        XCTAssertTrue(app.buttons["Resume the 10 min timer"].waitForExistence(timeout: 5))
        let start = app.buttons["Start a 5 min timer"]
        XCTAssertTrue(start.exists)
        start.tap()
        XCTAssertTrue(app.buttons["Pause the 5 min timer"].waitForExistence(timeout: 5))
        shot(app, "4-paused-and-started")

        // The Mac answers by starting step 3's: it arrives live.
        XCTAssertTrue(app.buttons["Pause the 15 min timer"].waitForExistence(timeout: 40), "the Mac's new timer didn't arrive while Lima was open")
        shot(app, "5-mac-started-another")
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
