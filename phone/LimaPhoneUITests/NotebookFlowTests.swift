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

        app.tabBars.buttons["Search"].tap()
        let search = app.searchFields.firstMatch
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
