import XCTest

/// The Notebook and Search in the real app. For the Face ID step the Simulator
/// needs Face ID enrolled and a matching face sent while the prompt shows
/// (phone/scripts/sim_face_id.sh does both).
final class NotebookFlowTests: XCTestCase {
    @MainActor
    func testWriteANoteLockItOpenItWithFaceIDAndFindItInSearch() throws {
        let app = XCUIApplication()
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        app.buttons["New Note"].firstMatch.tap()

        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.typeText("# Dinner party\n\nBring the **chocolate chip cookies**.\n- [ ] Buy butter\n")
        sleep(1)
        shot(app, "n1-editor")

        app.navigationBars.buttons["More"].tap()
        app.buttons["Lock Note"].tap()
        XCTAssertTrue(app.buttons["Open with Face ID"].waitForExistence(timeout: 5))
        shot(app, "n2-locked")
        app.buttons["Open with Face ID"].tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "The locked note didn't open")
        sleep(1)
        shot(app, "n3-opened")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        sleep(1)
        shot(app, "n4-list")

        // Locked notes sit behind one row; one Face ID opens them all.
        let lockedRow = app.buttons["locked-notes"]
        XCTAssertTrue(lockedRow.waitForExistence(timeout: 5), "No locked notes row")
        XCTAssertFalse(app.staticTexts["Dinner party"].exists, "a locked note's title shows only once opened")
        lockedRow.tap()
        XCTAssertTrue(app.staticTexts["Dinner party"].firstMatch.waitForExistence(timeout: 20), "The locked notes didn't open")
        shot(app, "n5-locked-open")
        app.staticTexts["Dinner party"].firstMatch.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "An open locked note asked again")
        XCTAssertTrue((editor.value as? String ?? "").contains("chocolate chip cookies"))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        sleep(1)

        app.tabBars.buttons["Search"].tap()
        let search = app.textFields["address"]
        search.tap()
        search.typeText("cookies")
        sleep(2)
        shot(app, "s1-results")
        let teach = app.buttons["Not what you're looking for? Teach Lima"]
        if teach.waitForExistence(timeout: 3) {
            teach.tap()
            sleep(1)
            shot(app, "s2-teach")
        }
    }

    /// A quick note from the Notebook's + and from a long press on its tab, with Undo.
    @MainActor
    func testQuickNoteFromThePlusAndTheTabsLongPress() throws {
        let app = XCUIApplication()
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        app.buttons["quick-note"].tap()
        let text = app.textViews["quick-note-text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.tap()  // On a real iPhone the sheet may not have the keyboard yet.
        text.typeText("Call the plumber")
        shot(app, "q1-sheet")
        app.buttons["quick-note-save"].tap()
        let undo = app.buttons["toast-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "No toast with Undo")
        XCTAssertTrue(app.staticTexts["Call the plumber"].waitForExistence(timeout: 5))
        shot(app, "q2-saved")
        undo.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.staticTexts["Call the plumber"])
        waitForExpectations(timeout: 5)

        app.tabBars.buttons["Search"].tap()
        app.tabBars.buttons["Notebook"].press(forDuration: 1.0)
        XCTAssertTrue(text.waitForExistence(timeout: 5), "A long press on the Notebook tab didn't open the quick note")
        shot(app, "q3-long-press")
        app.buttons["Cancel"].tap()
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
