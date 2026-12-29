import XCTest

/// The Notebook and the Cookbook between a real packaged Lima on this Mac and the
/// phone, against a local relay. Run by phone/scripts/notebook_sync_e2e.py, which
/// starts the relay and Lima, pairs Lima, writes notes and saves a recipe there,
/// and answers each step of this test through files in LIMA_SYNC_STEPS (this
/// test writes `<step>.phone`, the script `<step>.mac`). Without it (any other
/// run) it's skipped.
final class NotebookSyncFlowTests: XCTestCase {
    private var steps: URL!

    @MainActor
    func testNotesAndRecipesSyncBothWaysWithARealLima() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let relay = environment["LIMA_RELAY_URL"], let code = environment["LIMA_SYNC_CODE"],
              let folder = environment["LIMA_SYNC_STEPS"] else {
            throw XCTSkip("Run by phone/scripts/notebook_sync_e2e.py against a local relay and a packaged Lima")
        }
        steps = URL(fileURLWithPath: folder)
        let app = XCUIApplication.fresh()
        app.launchEnvironment["LIMA_RELAY_URL"] = relay
        app.launch()

        // Pair, and the two switches show, on.
        app.openPageList()
        app.buttons["place-mac"].tap()
        app.buttons["pair-mac"].tap()
        let field = app.textFields["sync-code"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(code + "\n")
        XCTAssertTrue(app.descendants(matching: .any)["sync-paired"].waitForExistence(timeout: 15))
        let notebookSwitch = app.switches["sync-kind-notebook"]
        XCTAssertTrue(notebookSwitch.waitForExistence(timeout: 5) && app.switches["sync-kind-cookbook"].exists)
        XCTAssertEqual(notebookSwitch.value as? String, "1")
        shot(app, "e1-paired-switches")

        // The Mac's notes are here.
        app.closeSettings()
        app.tabBars.buttons["Notebook"].tap()
        let macNote = cell(app, "Mac Note")
        XCTAssertTrue(macNote.waitForExistence(timeout: 30), "the Mac's note didn't arrive:\n\(app.debugDescription)")
        XCTAssertTrue(cell(app, "Mac Doomed").waitForExistence(timeout: 10))
        shot(app, "e2-mac-notes")

        // Edited here: it reaches the Mac.
        macNote.tap()
        let editor = app.textViews.firstMatch
        let reading = app.webViews["note-view"]
        XCTAssertTrue(reading.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Written on the Mac.'")).firstMatch.waitForExistence(timeout: 10))
        app.buttons["note-mode"].tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertTrue((editor.value as? String ?? "").contains("Written on the Mac."))
        append(editor, "Edited on the phone.")
        shot(app, "e3-phone-edit")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        signal("edited")

        // The Mac moved one note to Recently Deleted and started a timer on its recipe.
        try wait("trashed-and-timer")
        XCTAssertTrue(waitUntilGone(cell(app, "Mac Doomed"), timeout: 30), "the note the Mac deleted is still here")
        shot(app, "e4-mac-deleted-one")
        app.tabBars.buttons["Cookbook"].tap()
        let soup = app.cookbookCard("Mac Soup")
        XCTAssertTrue(soup.waitForExistence(timeout: 30), "the Mac's recipe didn't arrive")
        XCTAssertTrue(app.cookbookCard("Phone Bread").exists, "the phone's own recipe stays")
        soup.tap()
        // The Mac's recipe page: Cook along's first step shows the Mac's running timer.
        let page = app.webViews["recipe-page"]
        let cook = page.buttons.matching(NSPredicate(format: "label IN {'Cook along', 'Back to cooking'}")).firstMatch
        XCTAssertTrue(page.buttons["More servings"].waitForExistence(timeout: 20), "the recipe page didn't draw")
        // Its method, with Cook along, is the book's next page.
        page.reveal(cook)
        XCTAssertTrue(cook.exists, "the method's page")
        cook.tap()
        XCTAssertTrue(page.buttons["Pause"].waitForExistence(timeout: 30), "the Mac's timer didn't show on its step")
        shot(app, "e5-mac-recipe-and-timer")
        page.buttons["Leave Cook along"].tap()
        // Delete the phone's recipe: it leaves the Mac's Cookbook too.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.cookbookCard("Phone Bread").tap()
        let delete = app.webViews["recipe-page"].buttons["Delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 20))
        app.webViews["recipe-page"].reveal(delete)
        delete.tap()
        app.buttons["Delete Recipe"].firstMatch.tap()
        XCTAssertTrue(waitUntilGone(app.webViews["recipe-page"].buttons.matching(NSPredicate(format: "label BEGINSWITH 'Phone Bread'")).firstMatch, timeout: 10))
        signal("recipe-deleted")

        // Concurrent edits: the Notebook off here while both change the same note.
        app.openSettings()
        app.buttons["settings-sync"].firstMatch.tap()
        XCTAssertTrue(notebookSwitch.waitForExistence(timeout: 5))
        flip(notebookSwitch)
        XCTAssertEqual(notebookSwitch.value as? String, "0")
        app.closeSettings()
        app.tabBars.buttons["Notebook"].tap()
        cell(app, "Mac Note").tap()
        app.buttons["note-mode"].tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        append(editor, "Phone offline line.")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        signal("offline-edit")
        try wait("concurrent")
        app.openSettings()
        app.buttons["settings-sync"].firstMatch.tap()
        flip(notebookSwitch)
        XCTAssertEqual(notebookSwitch.value as? String, "1")
        shot(app, "e6-notebook-on-again")
        app.closeSettings()
        app.tabBars.buttons["Notebook"].tap()
        cell(app, "Mac Note").tap()
        // The merge shows in the note as it looks, without opening it again.
        for words in ["then changed there", "Phone offline line.", "Edited on the phone."] {
            XCTAssertTrue(reading.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 30), "no “\(words)”")
        }
        shot(app, "e7-merged")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Deleted here: it leaves the Mac's Notebook too.
        let row = cell(app, "Mac Note")
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(waitUntilGone(cell(app, "Mac Note"), timeout: 10))
        shot(app, "e8-phone-deleted")
        signal("note-deleted")
        try wait("checked")
    }

    // MARK: Helpers

    private func cell(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    }

    /// Types `line` as a new paragraph at the end of the note.
    private func append(_ editor: XCUIElement, _ line: String) {
        // Below the text: the cursor goes to its end.
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
        editor.typeText("\n\n\(line)")
        sleep(1)
    }

    /// Flips a switch, tapping again if the first tap landed while the screen was still moving.
    private func flip(_ toggle: XCUIElement) {
        let before = toggle.value as? String
        for _ in 0..<4 {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
            let end = Date().addingTimeInterval(2)
            while Date() < end, toggle.value as? String == before { Thread.sleep(forTimeInterval: 0.1) }
            if toggle.value as? String != before { break }
        }
        sleep(1)
    }

    private func waitUntilGone(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        return XCTWaiter().wait(for: [gone], timeout: timeout) == .completed
    }

    private func signal(_ step: String) {
        try? Data().write(to: steps.appendingPathComponent("\(step).phone"))
    }

    /// Waits for the script's answer to a step (it fails the run if the Mac didn't see it).
    private func wait(_ step: String, timeout: TimeInterval = 90) throws {
        let file = steps.appendingPathComponent("\(step).mac")
        let end = Date().addingTimeInterval(timeout)
        while !FileManager.default.fileExists(atPath: file.path) {
            if Date() > end { return XCTFail("the Mac never answered \(step)") }
            if FileManager.default.fileExists(atPath: steps.appendingPathComponent("failed.mac").path) {
                let why = (try? String(contentsOf: steps.appendingPathComponent("failed.mac"), encoding: .utf8)) ?? ""
                return XCTFail("the Mac side failed: \(why)")
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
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
