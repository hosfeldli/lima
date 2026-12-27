import AppIntentsTesting
import XCTest

/// Runs Lima's Siri actions from outside the app, as the system does (AppIntentsTesting):
/// with Lima closed, in the background and on screen, and checks what the recipe page
/// shows. phone/scripts/siri_actions.py puts the recipe in the Cookbook first.
@available(iOS 27, *)
final class SiriFlowTests: XCTestCase {
    private let lima = IntentDefinitions(bundleIdentifier: "dev.lima.phone")
    private var id: String { ProcessInfo.processInfo.environment["LIMA_SIRI_RECIPE"] ?? "" }
    private let title = "Siri Test Cookies"

    override func setUp() async throws {
        try XCTSkipUnless(!id.isEmpty, "run by phone/scripts/siri_actions.py")
        continueAfterFailure = false
    }

    @MainActor
    private func say(_ intent: AnyAppIntent) async throws -> String {
        let start = Date()
        let result = try await intent.run()
        let said: String = try result.value
        print("SIRI \(String(format: "%.1f", Date().timeIntervalSince(start)))s \(intent.identifier): \(said)")
        return said
    }

    private func move(_ name: String) -> AnyAppIntent { lima.intents["CookMoveIntent"].makeIntent(move: lima.enums["CookMove"].makeCase(name)) }
    private func timer(_ name: String) -> AnyAppIntent { lima.intents["RecipeTimerIntent"].makeIntent(action: lima.enums["TimerChoice"].makeCase(name)) }

    @MainActor
    func testCookingByVoiceWithLimaOnScreenInTheBackgroundAndClosed() async throws {
        let app = XCUIApplication()
        app.launch()
        app.terminate()

        // Found by what you'd call it, with Lima closed.
        let recipes = try await lima.entities["RecipeEntity"].entities(matching: "siri test")
        XCTAssertEqual(recipes.map(\.identifier.instanceIdentifier), [id])
        let recipe = try XCTUnwrap(recipes.first)

        // Cook: Lima opens on the recipe in Cook along.
        let started = try await say(lima.intents["CookRecipeIntent"].makeIntent(recipe: recipe))
        XCTAssertEqual(started, "Cooking \(title). Step 1 of 3. Mix 2 tablespoons butter with the sugar.")
        let page = app.webViews["recipe-page"]
        let step = { (text: String) in page.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch }
        XCTAssertTrue(step("step 1 of 3").waitForExistence(timeout: 25), app.debugDescription)
        shot(app, "1-cooking")

        // On screen: the page follows.
        let second = try await say(lima.intents["NextStepIntent"].makeIntent())
        XCTAssertEqual(second, "Step 2 of 3. Bake for 12 minutes.")
        XCTAssertTrue(step("step 2 of 3").waitForExistence(timeout: 10))
        let back = try await say(move("back"))
        XCTAssertTrue(back.hasPrefix("Step 1 of 3."))
        XCTAssertTrue(step("step 1 of 3").waitForExistence(timeout: 10))
        _ = try await say(lima.intents["NextStepIntent"].makeIntent())
        XCTAssertTrue(step("step 2 of 3").waitForExistence(timeout: 10))

        // How much, by name and only of this recipe.
        let butter = try await lima.entities["IngredientEntity"].entities(matching: "eggs")
        let amount = try await say(lima.intents["HowMuchIntent"].makeIntent(ingredient: try XCTUnwrap(butter.first)))
        XCTAssertEqual(amount, "3 eggs.")

        // In the background: a timer, its time, and a step.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        let ringing = try await say(timer("start"))
        XCTAssertTrue(ringing.hasPrefix("Timer started: 12 minutes."), ringing)
        let left = try await say(lima.intents["TimeLeftIntent"].makeIntent())
        XCTAssertTrue(left.hasPrefix("The ") && left.contains("has 12 minutes left") || left.contains("has 11 minutes"), left)

        // Closed: the run and the timer are where they were.
        app.terminate()
        let again = try await say(move("again"))
        XCTAssertTrue(again.hasPrefix("Step 2 of 3. Bake for 12 minutes. Its timer has"), again)
        let stopped = try await say(timer("stop"))
        XCTAssertTrue(stopped.hasSuffix("is stopped."), stopped)
        let last = try await say(lima.intents["NextStepIntent"].makeIntent())
        XCTAssertEqual(last, "Last step. Serve.")

        // Lima opened by hand shows it.
        app.launch()
        let state = try await say(move("stop"))
        XCTAssertEqual(state, "Stopped cooking \(title).")
        do {
            _ = try await lima.intents["NextStepIntent"].makeIntent().run()
            XCTFail("a step with nothing cooking")
        } catch { print("SIRI refused: \(error)") }
    }

    @MainActor
    func testNotesShoppingAndSettings() async throws {
        let app = XCUIApplication()
        app.launch()
        app.terminate()

        // A note made and added to with Lima closed.
        let words = "Siri test note \(Int(Date().timeIntervalSince1970))"
        let made = try await lima.intents["NewNoteIntent"].makeIntent(text: words).run()
        let note: AnyAppEntity = try made.value
        _ = try await lima.intents["AddToNoteIntent"].makeIntent(text: "and a second line", note: note).run()
        let read = try await say(lima.intents["ReadNoteIntent"].makeIntent(note: note))
        XCTAssertEqual(read, "\(words)\nAnd a second line")
        try await lima.intents["OpenNoteIntent"].makeIntent(target: note).run()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
        let shown = app.textViews.containing(NSPredicate(format: "value CONTAINS %@", words)).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 15) || app.staticTexts[words].exists, app.debugDescription)
        shot(app, "2-note")

        let recipes = try await lima.entities["RecipeEntity"].entities(identifiers: [id])
        let recipe = try XCTUnwrap(recipes.first)
        let added = try await say(lima.intents["AddToShoppingListIntent"].makeIntent(recipe: recipe))
        XCTAssertTrue(added.contains("shopping list"))
        let list: [String] = try await lima.intents["ReadShoppingListIntent"].makeIntent().run().value
        XCTAssertTrue(list.contains { $0.contains("eggs") }, "\(list)")

        // Settings says what to say.
        app.activate()
        app.openSettings()
        app.buttons["settings-siri"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["\"Next step in Lima\""].waitForExistence(timeout: 10), app.debugDescription)
        shot(app, "3-settings")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["LIMA_SHOTS"] else { return }
        try? app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("siri-\(name).png"))
    }
}
