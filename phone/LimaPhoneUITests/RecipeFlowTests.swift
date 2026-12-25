import XCTest

/// Drives the real app in the Simulator: a real recipe page, its Recipe button, the
/// Mac's own recipe page (cookbook.js in a web view), Save to Cookbook, Cook along
/// one step at a time with a swipe, and the Cookbook. Needs the network.
/// LIMA_SHOTS (a folder) also saves each step's screenshot there, to look at.
final class RecipeFlowTests: XCTestCase {
    static let page = ProcessInfo.processInfo.environment["LIMA_RECIPE_URL"]
        ?? "https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/"

    @MainActor
    func testARecipePageOffersItsRecipeAndSavesItToTheCookbook() throws {
        let app = XCUIApplication()
        app.launch()

        let search = app.textFields["address"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText(Self.page + "\n")

        let recipe = app.buttons["Recipe"]
        XCTAssertTrue(recipe.waitForExistence(timeout: 40), "Lima found no recipe on \(Self.page)")
        shot(app, "1-page-with-recipe-button")
        recipe.tap()
        let page = app.webViews["recipe-page"]
        // On a real iPhone the first tap may only put the address field's keyboard away.
        if !page.waitForExistence(timeout: 5), recipe.exists { recipe.tap() }

        // The Mac's recipe page: its method's Cook along (or Back to cooking, when a
        // run from an earlier test is still going) and its servings.
        XCTAssertTrue(page.waitForExistence(timeout: 15))
        let cook = page.buttons.matching(NSPredicate(format: "label IN {'Cook along', 'Back to cooking'}")).firstMatch
        XCTAssertTrue(cook.waitForExistence(timeout: 20), "the Mac's recipe page didn't draw:\n\(app.debugDescription)")
        let save = app.buttons["Save to Cookbook"]
        let saved = app.descendants(matching: .any)["In your Cookbook"].firstMatch
        XCTAssertTrue(save.exists || saved.exists)
        shot(app, "2-recipe-sheet")
        let more = page.buttons["More servings"]
        XCTAssertTrue(more.exists)
        more.tap()
        more.tap()
        XCTAssertTrue(page.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Scaled from'")).firstMatch.waitForExistence(timeout: 5),
                      "the servings didn't change")
        shot(app, "3-scaled")
        if save.exists { save.tap() }
        XCTAssertTrue(saved.waitForExistence(timeout: 10))

        // Cook along: the step you're on, large; a swipe goes to the next.
        page.reveal(cook)
        cook.tap()
        let first = page.buttons["In the recipe's order"]
        if first.waitForExistence(timeout: 2) { first.tap() }
        // Cook along starts at the first step not done yet (as on the Mac), so read where it is.
        let position = page.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'step ' AND label CONTAINS[c] ' of '")).firstMatch
        XCTAssertTrue(position.waitForExistence(timeout: 10),
                      "Cook along didn't start: \(page.staticTexts.allElementsBoundByIndex.prefix(12).map(\.label))")
        let at = Self.stepNumber(position.label)
        let step = { (n: Int) in page.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "step \(n) of")).firstMatch }
        XCTAssertFalse(app.navigationBars.firstMatch.isHittable, "the navigation bar steps aside while cooking")
        shot(app, "4-cooking")
        page.swipeLeft()
        XCTAssertTrue(step(at + 1).waitForExistence(timeout: 5), "a swipe didn't go to the next step")
        shot(app, "5-cooking-next")
        page.swipeRight()
        XCTAssertTrue(step(at).waitForExistence(timeout: 5), "a swipe back didn't go to the step before")
        page.buttons["Next step"].tap()
        XCTAssertTrue(step(at + 1).waitForExistence(timeout: 5))
        let timer = page.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Start ' OR label == 'Resume'")).firstMatch
        if timer.exists {
            timer.tap()
            XCTAssertTrue(page.buttons["Pause"].waitForExistence(timeout: 5), "the step's timer didn't start")
            shot(app, "6-cooking-timer")
            page.buttons["Pause"].tap()
        }
        page.buttons["Leave Cook along"].tap()
        XCTAssertTrue(cook.waitForExistence(timeout: 5))
        app.buttons["Close"].firstMatch.tap()

        app.tabBars.buttons["Cookbook"].tap()
        sleep(1)
        shot(app, "7-cookbook")

        // From the Cookbook it's the same page, and Cook along keeps you in the Cookbook.
        let row = app.cells.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Best Chocolate Chip'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        let again = app.webViews["recipe-page"]
        let cookAgain = again.buttons.matching(NSPredicate(format: "label IN {'Cook along', 'Back to cooking'}")).firstMatch
        XCTAssertTrue(cookAgain.waitForExistence(timeout: 20), "the recipe page didn't draw from the Cookbook")
        shot(app, "8-from-cookbook")
        again.reveal(cookAgain)
        cookAgain.tap()
        let first2 = again.buttons["In the recipe's order"]
        if first2.waitForExistence(timeout: 2) { first2.tap() }
        shot(app, "9-cooking-from-cookbook")
        XCTAssertTrue(again.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'step ' AND label CONTAINS[c] ' of '")).firstMatch.waitForExistence(timeout: 10),
                      "Cook along didn't start from the Cookbook")
        XCTAssertTrue(app.tabBars.buttons["Cookbook"].isSelected, "the Cookbook tab stays in front")
        again.buttons["Leave Cook along"].tap()
    }

    /// "Cook along · step 3 of 9" → 3.
    static func stepNumber(_ label: String) -> Int {
        let words = label.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
        guard let at = words.firstIndex(of: "step"), at + 1 < words.count else { return 1 }
        return Int(words[at + 1]) ?? 1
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

extension XCUIElement {
    /// Scrolls the recipe page until `element` is on screen and clear of the
    /// floating tab bar (the method, with Cook along, is under the ingredients
    /// on a phone, and a tap under the tab bar lands on a tab).
    func reveal(_ element: XCUIElement, tries: Int = 8) {
        let bar = XCUIApplication().tabBars.firstMatch
        func clear() -> Bool {
            guard element.isHittable else { return false }
            guard bar.exists else { return true }
            return element.frame.maxY < bar.frame.minY
        }
        for _ in 0..<tries where !clear() {
            let from = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            from.press(forDuration: 0.05, thenDragTo: coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)))
        }
    }
}
