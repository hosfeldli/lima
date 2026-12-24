import XCTest

/// Drives the real app in the Simulator: a real recipe page, its Recipe button,
/// Save to Cookbook, cooking mode and the Cookbook. Needs the network.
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

        let save = app.buttons["Save to Cookbook"]
        let saved = app.descendants(matching: .any)["In your Cookbook"].firstMatch
        // "Back to Cooking" when a timer from an earlier run is still going (timers are kept).
        let cook = app.buttons.matching(NSPredicate(format: "label IN {'Start Cooking', 'Back to Cooking'}")).firstMatch
        XCTAssertTrue(cook.waitForExistence(timeout: 15))
        XCTAssertTrue(save.exists || saved.exists)
        shot(app, "2-recipe-sheet")
        app.buttons["More servings"].tap()
        app.buttons["More servings"].tap()
        sleep(1)
        shot(app, "3-scaled")
        if save.exists { save.tap() }
        XCTAssertTrue(saved.waitForExistence(timeout: 10))

        cook.tap()
        XCTAssertTrue(app.staticTexts["Step 1 of"].exists || app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Step 1 of'")).firstMatch.waitForExistence(timeout: 5))
        shot(app, "4-cooking-step-1")
        app.buttons["Next"].tap()
        sleep(1)
        shot(app, "5-cooking-step-2")
        let timer = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Start a'")).firstMatch
        if timer.exists {
            timer.tap()
            sleep(2)
            shot(app, "6-cooking-timer")
        }
        app.buttons["Done"].firstMatch.tap()
        app.buttons["Close"].firstMatch.tap()

        app.tabBars.buttons["Cookbook"].tap()
        sleep(1)
        shot(app, "7-cookbook")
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
