import XCTest

/// A note as it looks: every element drawn, a box ticked on the page, Edit and a tap
/// on the text opening the editor there, View going back, and a link to another note.
final class NoteReadingFlowTests: XCTestCase {
    @MainActor
    func testANoteShowsAsItLooksAndOpensToWrite() throws {
        let id = Int.random(in: 1000...9999)
        let app = XCUIApplication.fresh()
        app.launchEnvironment["LIMA_NOTES"] = [Self.everything(id), "Weekly plan \(id)\n\nGoals for the week"].joined(separator: "\u{1E}")
        app.launch()
        app.tabBars.buttons["Notebook"].tap()
        let row = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Trip to Lisbon \(id)")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()

        let page = app.webViews["note-view"]
        XCTAssertTrue(page.staticTexts["Trip to Lisbon \(id)"].waitForExistence(timeout: 10), "The note didn't show")
        XCTAssertFalse(app.textViews["note-text"].exists, "A note with text opens as it looks")
        XCTAssertFalse(page.staticTexts.containing(NSPredicate(format: "label CONTAINS '**' OR label CONTAINS '##'")).firstMatch.exists, "Marks show")
        sleep(1)
        shot("r1-light")

        // A box ticks on the page, in the note's Markdown.
        let box = page.switches["Book the hotel"].exists ? page.switches["Book the hotel"] : page.descendants(matching: .any)["Book the hotel"].firstMatch
        XCTAssertTrue(box.exists, page.debugDescription)
        box.tap()
        sleep(1)
        shot("r2-ticked")
        for part in 3...6 {
            page.swipeUp(velocity: .slow)
            sleep(1)
            shot("r\(part)-further")
        }
        for _ in 0..<8 { page.swipeDown(velocity: .fast) }
        defer { XCUIDevice.shared.appearance = .light }
        XCUIDevice.shared.appearance = .dark
        sleep(4)
        shot("r7-dark")
        XCUIDevice.shared.appearance = .light

        // Edit: the Markdown as written, its marks shown only on the cursor's line.
        app.buttons["note-mode"].tap()
        let editor = app.textViews["note-text"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "Edit didn't open the editor")
        let text = editor.value as? String ?? ""
        XCTAssertEqual(text, Self.everything(id).replacingOccurrences(of: "- [ ] Book the hotel", with: "- [x] Book the hotel"))
        sleep(1)
        shot("r8-editing")
        XCTAssertEqual(app.buttons["note-mode"].label, "View")
        app.buttons["note-mode"].tap()
        let heading = page.staticTexts["Code and numbers"]
        XCTAssertTrue(heading.waitForExistence(timeout: 5), "View didn't show the note")
        sleep(1)
        shot("r12-viewed")
        XCTAssertTrue(app.windows.firstMatch.frame.contains(heading.frame), "View went elsewhere: \(heading.frame)")

        // A tap on its words opens the editor there.
        for _ in 0..<4 { page.swipeDown(velocity: .fast) }
        let words = page.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Spring is best'")).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        words.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "A tap on the text didn't open the editor")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        editor.typeText("QQ")
        let line = (editor.value as? String ?? "").components(separatedBy: "\n").first { $0.contains("QQ") }
        XCTAssertTrue(line?.hasPrefix("> ") == true, "The cursor went to: \(line ?? "nowhere")")
        shot("r9-tapped")
        app.buttons["note-mode"].tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(words.frame), "View went elsewhere: \(words.frame)")

        // A link to another note opens it, and Back comes back.
        let link = page.links["Weekly plan \(id)"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 5), page.debugDescription)
        link.tap()
        // Its words are in this note's embed too: the other note is the one without this heading.
        XCTAssertTrue(app.navigationBars["Weekly plan \(id)"].waitForExistence(timeout: 10), "The linked note didn't open")
        XCTAssertTrue(waitUntil { page.exists && page.staticTexts["Goals for the week"].exists && !page.staticTexts["Before we go"].exists }, "The linked note is blank")
        sleep(1)
        shot("r10-linked")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(page.staticTexts["Trip to Lisbon \(id)"].waitForExistence(timeout: 10), "Back didn't show the note")
        sleep(1)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(link.frame), "Back went elsewhere: \(link.frame)")
        shot("r11-back")

        // Leave nothing behind for the other flows.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        for title in ["Trip to Lisbon \(id)", "Weekly plan \(id)"] {
            let row = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            row.swipeLeft()
            app.buttons["Delete"].firstMatch.tap()
        }
    }

    @MainActor
    private func waitUntil(_ condition: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(10)
        while Date() < end { if condition() { return true }; usleep(200_000) }
        return false
    }

    @MainActor
    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = ProcessInfo.processInfo.environment["LIMA_SHOTS"] {
            try? png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        }
    }

    private static func everything(_ id: Int) -> String {
        #"""
        Trip to Lisbon \#(id)
        A week with **bold**, *italic*, ***both***, ~~struck~~, `code`, a [web link](https://example.com) and [[Weekly plan \#(id)]].

        ## Before we go

        > Spring is best for the coast.

        - [ ] Book the hotel
        - [x] Renew the passport
          - [ ] Two photos

        - Oranges
          - Green ones
        1. Fly out
        2. Check in

        | Item | Nights | Price | Total |
        | --- | ---: | ---: | ---: |
        | Hotel | 3 | 120 | =B2*C2 |
        | Flat | 4 | 90 | =B3*C3 |

        ---

        ### Code and numbers

        ```js
        // Say hello
        const city = "Lisbon";
        console.log(`Hello ${city}`, 42);
        ```

        Budget {{budget := 1200}} for {{guests := 4 in 1..12}} is {{each = budget / guests as $}} each.

        Energy is $E = mc^2$.

        $$
        \int_0^1 x^2\,dx = \frac{1}{3}
        $$

        ![Dot|20%](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC)

        ![Harbour at dusk](lima-attachment:7d3f2a10-1b2c-4d5e-8f90-123456789abc)

        ![[Weekly plan \#(id)]]

        ::embed https://www.youtube.com/watch?v=aqz-KE-bpKQ

        :::columns
        Left side
        :::column
        Right side
        :::end

        ```chart
        {"title":"Spending","values":[{"label":"Food","value":300},{"label":"Rooms","value":720}]}
        ```

        ```calculator
        {"title":"Flour","inputs":[{"id":"servings","label":"Servings","value":4}],"rows":[{"label":"Flour","value":"250 * servings / 4","unit":"g"}]}
        ```

        ```checklist
        {"title":"Before leaving","items":["Lock the door","Water plants"]}
        ```

        ```quiz
        {"title":"Capital of Portugal","options":["Porto","Lisbon"],"correct":1}
        ```

        ```details
        {"title":"More","text":"Hidden until opened."}
        ```

        ```map
        {"title":"Stops","markers":[{"label":"Lisbon","latitude":38.72,"longitude":-9.14},{"label":"New York","latitude":40.7,"longitude":-74}]}
        ```

        ```timeline
        {"title":"Trip","items":[{"date":"Mar 14","title":"Fly out","done":true},{"date":"Mar 15","title":"Alfama"}]}
        ```

        ```diagram
        {"title":"Plan","flow":"Plan -> Book -> Go"}
        ```

        ```recipe
        {"title":"Pancakes","servings":4,"ingredients":["200 g flour","2 eggs"],"steps":["Mix","Fry"]}
        ```

        ```lima
        {"source":"tabs"}
        ```
        """#
    }
}
