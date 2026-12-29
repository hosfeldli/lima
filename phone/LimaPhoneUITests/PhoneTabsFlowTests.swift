import XCTest

/// The phone's pages as a container on a real, packaged Lima: run by
/// browser/tests/phone_tabs.py (`make phone-tabs-test`), which starts
/// services/sync-relay/relay.py and Lima, pairs Lima there with a code and
/// plays the Mac's half: it checks the iPhone container, opens a page in it,
/// follows this page live and takes it over. This half pairs the phone,
/// opens the plan page, sees the Mac's page arrive, scrolls while the Mac
/// follows, sees the Mac take it over (the bar), and turns "Show iPhone tabs
/// on your Mac" off. Without LIMA_RELAY_URL (any other run) it's skipped.
final class PhoneTabsFlowTests: XCTestCase {
    @MainActor
    func testThePhonesPagesAreAContainerOnTheMacBothWaysAndLive() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let relay = environment["LIMA_RELAY_URL"], let code = environment["LIMA_SYNC_CODE"],
              let plan = environment["LIMA_TABS_PLAN"], let macTitle = environment["LIMA_TABS_MAC_TITLE"] else {
            throw XCTSkip("Run by browser/tests/phone_tabs.py against a local relay and Lima")
        }
        let app = XCUIApplication.fresh()
        app.launchEnvironment["LIMA_RELAY_URL"] = relay
        // No pages left from an earlier run.
        app.launchArguments += ["-browse.pages", "()", "-browse.titles", "()"]
        app.launch()

        // Pair with the Mac's code; the switch is on by default.
        app.openPageList()
        app.buttons["place-mac"].tap()
        app.buttons["pair-mac"].tap()
        let field = app.textFields["sync-code"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(code + "\n")
        XCTAssertTrue(app.descendants(matching: .any)["sync-paired"].waitForExistence(timeout: 15))
        let toggle = app.switches["sync-show-tabs"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "1", "Show iPhone tabs on your Mac is on once paired")
        shot(app, "1-paired")

        // Open the plan page in Search and browse.
        app.closeSettings()
        app.tabBars.buttons["Search"].tap()
        let address = app.textFields["address"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.tap()
        address.typeText(plan + "\n")
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Plan"].firstMatch.waitForExistence(timeout: 20), "the plan page loads (its title in the bar)")
        shot(app, "2-plan")

        // The Mac opens a page in its iPhone container, goes on from it, and opens another from it.
        let pages = app.buttons["show-pages"]
        let arrived = expectation(for: NSPredicate(format: "value CONTAINS '3 open' OR value CONTAINS '4 open'"), evaluatedWith: pages)
        wait(for: [arrived], timeout: 90)
        pages.tap()
        XCTAssertTrue(app.staticTexts[macTitle].firstMatch.waitForExistence(timeout: 10), "the Mac's page is one of the phone's pages")
        shot(app, "3-mac-page-arrived")
        app.buttons["Cancel"].tap()

        // The Mac follows this page while it holds it: scroll until the Mac takes
        // it over (the first click there), and the bar says so.
        let bar = app.descendants(matching: .any)["held-bar"]
        let end = Date().addingTimeInterval(120)
        var up = true
        while !bar.exists && Date() < end {
            if up { web.swipeUp(velocity: .slow) } else { web.swipeDown(velocity: .slow) }
            up.toggle()
            _ = bar.waitForExistence(timeout: 2.5)
        }
        XCTAssertTrue(bar.exists, "the Mac took the page over: the phone's copy is view only, with the bar")
        shot(app, "4-taken-by-mac")

        // Turned off: the Mac's iPhone container goes.
        app.openSettings()
        app.buttons["settings-sync"].firstMatch.tap()
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        // Below the Notebook and Cookbook switches: scrolled into view first.
        for _ in 0..<4 where !toggle.isHittable { app.swipeUp(velocity: .slow) }
        // The switch itself, at the row's trailing edge (the middle is its label);
        // a tap now and then doesn't take, so until it does.
        for _ in 0..<4 where toggle.value as? String != "0" {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            let end = Date().addingTimeInterval(2)
            while Date() < end, toggle.value as? String != "0" { Thread.sleep(forTimeInterval: 0.1) }
        }
        XCTAssertEqual(toggle.value as? String, "0", "Show iPhone tabs on your Mac is off")
        shot(app, "5-off")
        // phone_tabs.py checks the container leaves the Mac; stay open meanwhile.
        if let wait = environment["LIMA_TABS_WAIT_OFF"].flatMap(Double.init) { Thread.sleep(forTimeInterval: wait) }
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
