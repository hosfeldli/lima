import XCTest

/// The Notebook and Search in the real app. For the Face ID step the Simulator
/// needs Face ID enrolled and a matching face sent while the prompt shows
/// (phone/scripts/sim_face_id.sh does both).
final class NotebookFlowTests: XCTestCase {
    @MainActor
    func testWriteANoteLockItOpenItWithFaceIDAndFindItInSearch() throws {
        // Its own title: a Simulator keeps the notes of earlier runs.
        let title = "Dinner party \(Int.random(in: 1000...9999))"
        let app = XCUIApplication.fresh()
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        app.buttons["New Note"].firstMatch.tap()

        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.typeText("# \(title)\n\nBring the **chocolate chip cookies**.\n- [ ] Buy butter\n")
        sleep(1)
        shot(app, "n1-editor")

        app.navigationBars.buttons["More"].tap()
        app.buttons["Lock Note"].tap()
        XCTAssertTrue(app.buttons["Open with Face ID"].waitForExistence(timeout: 5))
        shot(app, "n2-locked")
        app.buttons["Open with Face ID"].tap()
        // Opened, it's the note as it looks.
        let reading = app.webViews["note-view"].staticTexts.containing(NSPredicate(format: "label CONTAINS 'Bring the chocolate chip cookies.'")).firstMatch
        XCTAssertTrue(reading.waitForExistence(timeout: 20), "The locked note didn't open")
        sleep(1)
        shot(app, "n3-opened")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        sleep(1)
        shot(app, "n4-list")

        // Locked notes sit behind one row; one Face ID opens them all.
        let lockedRow = app.buttons["locked-notes"]
        XCTAssertTrue(lockedRow.waitForExistence(timeout: 5), "No locked notes row")
        XCTAssertFalse(app.staticTexts[title].exists, "a locked note's title shows only once opened")
        lockedRow.tap()
        XCTAssertTrue(app.staticTexts[title].firstMatch.waitForExistence(timeout: 20), "The locked notes didn't open")
        shot(app, "n5-locked-open")
        app.staticTexts[title].firstMatch.tap()
        XCTAssertTrue(reading.waitForExistence(timeout: 5), "An open locked note asked again")
        app.buttons["note-mode"].tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "Edit didn't open the editor")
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
        // Its own words, so a note an earlier run left never counts.
        let note = "Call the plumber \(Int.random(in: 100...999))"
        let app = XCUIApplication.fresh()
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        app.buttons["quick-note"].tap()
        let text = app.textViews["quick-note-text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.tap()  // On a real iPhone the sheet may not have the keyboard yet.
        text.typeText(note)
        shot(app, "q1-sheet")
        app.buttons["quick-note-save"].tap()
        let undo = app.buttons["toast-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "No toast with Undo")
        XCTAssertTrue(app.staticTexts[note].waitForExistence(timeout: 5))
        shot(app, "q2-saved")
        undo.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.staticTexts[note])
        waitForExpectations(timeout: 5)

        app.tabBars.buttons["Search"].tap()
        app.tabBars.buttons["Notebook"].press(forDuration: 1.0)
        XCTAssertTrue(text.waitForExistence(timeout: 5), "A long press on the Notebook tab didn't open the quick note")
        shot(app, "q3-long-press")
        app.buttons["Cancel"].tap()
    }

    /// Dictation through the app's seam (`LIMA_DICTATION_SCRIPT` plays a transcript,
    /// as the Simulator has no voice), cleaned into the note with Undo; then the
    /// task it suggests added, its box ticked by a tap, and the alarm it suggests set.
    @MainActor
    func testDictateIntoANoteThenAddTheSuggestedTaskAndAlarm() throws {
        let app = XCUIApplication.fresh()
        // A new sink each run: a suggestion used once doesn't come back for the same words.
        let sink = String((0..<6).map { _ in "abcdefghijklmnopqrstuvwxyz".randomElement()! })
        app.launchEnvironment["LIMA_DICTATION_SCRIPT"] = "um remind me to call the the plumber about the \(sink) sink at 5, no, 6 pm"
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        app.buttons["New Note"].firstMatch.tap()
        let editor = app.textViews["note-text"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()
        editor.typeText("Plumbing\n")

        let dictate = app.buttons["editor-dictate"]
        XCTAssertTrue(dictate.waitForExistence(timeout: 10), "No Dictate button above the keyboard")
        dictate.tap()
        let live = app.staticTexts["dictation-live"]
        XCTAssertTrue(live.waitForExistence(timeout: 5), "No live text while dictating")
        let heard = NSPredicate(format: "label CONTAINS 'plumber'")
        expectation(for: heard, evaluatedWith: live)
        waitForExpectations(timeout: 10)
        shot(app, "d1-listening")
        app.buttons["dictation-done"].tap()

        XCTAssertTrue(app.staticTexts["Dictation cleaned up"].waitForExistence(timeout: 5), "No toast after dictation")
        XCTAssertTrue(app.buttons["toast-undo"].exists, "The cleaned-up toast has no Undo")
        let cleaned = editor.value as? String ?? ""
        XCTAssertTrue(cleaned.contains("Remind me to call the plumber about the \(sink) sink at 6 pm"), "Dictation went in as: \(cleaned)")
        shot(app, "d2-cleaned")

        // A task: the sentence becomes a checklist line.
        let addTask = app.buttons["suggestion-task"]
        XCTAssertTrue(addTask.waitForExistence(timeout: 5), "No task suggested")
        XCTAssertTrue(app.staticTexts["Add as task"].exists)
        shot(app, "d3-suggestions")
        addTask.tap()
        let tasked = NSPredicate(format: "value CONTAINS %@", "- [ ] Call the plumber about the \(sink) sink")
        expectation(for: tasked, evaluatedWith: editor)
        waitForExpectations(timeout: 5)
        XCTAssertTrue(app.staticTexts["Added as a task"].waitForExistence(timeout: 5))

        // Tapping the box ticks it (the line under the title).
        app.buttons["Hide Keyboard"].firstMatch.tap()
        sleep(1)
        let lineHeight = 22.0
        let titleHeight = 40.0
        editor.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 28, dy: 12 + titleHeight + lineHeight / 2 + 4)).tap()
        let ticked = NSPredicate(format: "value CONTAINS %@", "- [x] Call the plumber about the \(sink) sink")
        expectation(for: ticked, evaluatedWith: editor)
        waitForExpectations(timeout: 5)
        shot(app, "d4-ticked")

        // The alarm: AlarmKit asks once; a notification stands in if it's not allowed.
        let setAlarm = app.buttons["suggestion-alarm"]
        if setAlarm.waitForExistence(timeout: 3) {
            setAlarm.tap()
            // The permission prompt, from the system or in the app, the first time.
            sleep(2)
            shot(app, "d5a-asking")
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            for alerts in [springboard.alerts, app.alerts] where alerts.firstMatch.exists {
                let allow = alerts.firstMatch.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Allow'")).firstMatch
                if allow.exists { allow.tap() } else { alerts.firstMatch.buttons.element(boundBy: alerts.firstMatch.buttons.count - 1).tap() }
                sleep(2)
            }
            let set = NSPredicate(format: "label BEGINSWITH 'Alarm set for' OR label BEGINSWITH 'Reminder set for'")
            expectation(for: set, evaluatedWith: app.staticTexts.matching(set).firstMatch)
            waitForExpectations(timeout: 10)
            shot(app, "d5-alarm")
            app.buttons["toast-undo"].tap()
        } else {
            XCTFail("No alarm suggested for 6 pm")
        }
        // Leave nothing behind for the other flows.
        app.navigationBars.buttons["More"].tap()
        app.buttons["Delete Note"].tap()
        app.buttons["Delete Note"].firstMatch.tap()

        // The quick note dictates too.
        app.buttons["quick-note"].tap()
        let quick = app.textViews["quick-note-text"]
        XCTAssertTrue(quick.waitForExistence(timeout: 5))
        app.buttons["quick-note-dictate"].tap()
        XCTAssertTrue(app.buttons["dictation-done"].waitForExistence(timeout: 5))
        sleep(2)
        app.buttons["dictation-done"].tap()
        let quickCleaned = NSPredicate(format: "value CONTAINS %@", "Remind me to call the plumber about the \(sink) sink at 6 pm")
        expectation(for: quickCleaned, evaluatedWith: quick)
        waitForExpectations(timeout: 5)
        shot(app, "d6-quick-note")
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
