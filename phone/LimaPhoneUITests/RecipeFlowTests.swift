import XCTest

/// Drives the real app in the Simulator: a real recipe page, its Recipe button, the
/// Mac's own recipe page (cookbook.js in a web view), Save to Cookbook, Cook along
/// one step at a time with a swipe, and the Cookbook tab as the Mac's book: its
/// contents, a swipe turning the page, a recipe opened from the contents and back.
/// Needs the network.
/// LIMA_SHOTS (a folder) also saves each step's screenshot there, to look at.
final class RecipeFlowTests: XCTestCase {
    static let page = ProcessInfo.processInfo.environment["LIMA_RECIPE_URL"]
        ?? "https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/"

    @MainActor
    func testARecipePageOffersItsRecipeAndSavesItToTheCookbook() throws {
        let app = XCUIApplication.fresh()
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

        // The Cookbook is the Mac's book, open at its contents.
        let book = app.webViews["recipe-page"]
        XCTAssertTrue(app.navigationBars["Cookbook"].waitForExistence(timeout: 10))
        let contents = book.staticTexts.matching(NSPredicate(format: "label BEGINSWITH[c] 'Volume one'")).firstMatch
        XCTAssertTrue(contents.waitForExistence(timeout: 20), "the Cookbook didn't open on the book's contents:\n\(app.debugDescription)")
        shot(app, "7-cookbook-contents")

        // A swipe turns the page: the contents' second page, what's on the stove.
        book.swipeLeft()
        let stove = book.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'on the stove'")).firstMatch
        XCTAssertTrue(stove.waitForExistence(timeout: 5), "a swipe didn't turn the page")
        shot(app, "8-turned")
        book.swipeRight()
        XCTAssertTrue(contents.waitForExistence(timeout: 5), "a swipe back didn't turn back to the contents")
        XCTAssertFalse(app.navigationBars.buttons["Contents"].exists, "the contents have no Contents button")
        book.swipeLeft()

        // A recipe opens from the contents, on its own page in the book.
        let card = book.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Best Chocolate Chip'")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5), "the recipe isn't on the contents' second page")
        card.tap()
        XCTAssertTrue(app.navigationBars.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Best Chocolate Chip'")).firstMatch.waitForExistence(timeout: 10),
                      "the recipe's page didn't open")
        XCTAssertTrue(book.buttons["More servings"].waitForExistence(timeout: 5), "the recipe's first page has its ingredients")
        shot(app, "9-recipe-in-book")
        // Its method is the next page; Cook along keeps you in the Cookbook.
        let cookAgain = book.buttons.matching(NSPredicate(format: "label IN {'Cook along', 'Back to cooking'}")).firstMatch
        book.reveal(cookAgain)
        XCTAssertTrue(cookAgain.isHittable, "turning the page didn't show the method")
        shot(app, "10-method")
        cookAgain.tap()
        let first2 = book.buttons["In the recipe's order"]
        if first2.waitForExistence(timeout: 2) { first2.tap() }
        shot(app, "11-cooking-from-cookbook")
        XCTAssertTrue(book.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'step ' AND label CONTAINS[c] ' of '")).firstMatch.waitForExistence(timeout: 10),
                      "Cook along didn't start from the Cookbook")
        XCTAssertTrue(app.tabBars.buttons["Cookbook"].isSelected, "the Cookbook tab stays in front")
        book.buttons["Leave Cook along"].tap()

        // Contents turns back to the front of the book.
        let back = app.navigationBars.buttons["Contents"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        XCTAssertTrue(contents.waitForExistence(timeout: 5), "Contents didn't go back to the contents")
        XCTAssertTrue(app.navigationBars["Cookbook"].exists)
        shot(app, "12-back-to-contents")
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
    /// floating tab bar (in a found recipe's sheet the method, with Cook along,
    /// is under the ingredients, and a tap under the tab bar lands on a tab). In
    /// the Cookbook's book the method is the recipe's next page: a swipe turns to it.
    func reveal(_ element: XCUIElement, tries: Int = 8) {
        let bar = XCUIApplication.fresh().tabBars.firstMatch
        func clear() -> Bool {
            guard element.isHittable else { return false }
            guard bar.exists else { return true }
            return element.frame.maxY < bar.frame.minY
        }
        if !element.waitForExistence(timeout: 2) || !element.isHittable, XCUIApplication.fresh().navigationBars.buttons["Contents"].exists {
            swipeLeft()
            _ = element.waitForExistence(timeout: 3)
        }
        for _ in 0..<tries where !clear() {
            let from = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            from.press(forDuration: 0.05, thenDragTo: coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)))
        }
    }
}

extension XCUIApplication {
    /// A recipe's card in the Cookbook's book, on the contents' second page (what's
    /// on the stove this week, the four last changed), turned to from the front.
    func cookbookCard(_ title: String) -> XCUIElement {
        let book = webViews["recipe-page"]
        let card = book.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        let front = book.staticTexts.matching(NSPredicate(format: "label BEGINSWITH[c] 'Volume one'")).firstMatch
        if book.waitForExistence(timeout: 10), !card.waitForExistence(timeout: 3), front.exists {
            book.swipeLeft()
        }
        return card
    }
}
