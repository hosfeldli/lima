import AppIntents
import Foundation
import LimaRelay
import Testing
@testable import Lima

/// What Siri does and says while you cook (CookVoice): the same run, ticks and timers
/// as the recipe page, amounts at your servings, and nothing read while locked.
@MainActor
struct CookVoiceTests {
    private static let cookies: JSON = [
        "id": "cookies-1", "title": "Best Chocolate Chip Cookies", "chapter": "", "note": "", "state": ["servings": 8],
        "recipe": ["title": "Best Chocolate Chip Cookies", "servings": 4, "source": ["url": "https://example.com/cookies"],
                   "ingredients": [
                       ["text": "1 tbsp butter", "name": "butter", "quantity": 1, "unit": "tbsp", "kind": "volume"],
                       ["text": "2 tbsp peanut butter", "name": "peanut butter", "quantity": 2, "unit": "tbsp", "kind": "volume"],
                       ["text": "3 eggs", "name": "eggs", "quantity": 3, "unit": "", "kind": "count"],
                       ["text": "10 g butter", "name": "butter", "quantity": 10, "unit": "g", "kind": "weight"],
                       ["text": "salt", "name": "salt"],
                   ],
                   "steps": [["text": "Cream 2 tbsp butter with the sugar"], ["text": "Bake for 12 minutes."], ["text": "Serve."]]],
    ]

    @MainActor private struct Fixture {
        let store: CookbookStore
        let timers: CookTimers
        let voice: CookVoice
        var done: [Int] { store.record("cookies-1")!["state"]["done"].items.compactMap(\.int) }
        var step: Int? { timers.activeRuns.first?["step"].int }
    }

    private func fixture(unlocked: Bool = true) throws -> Fixture {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("lima-siri-\(UUID().uuidString)", isDirectory: true)
        let seed = CookbookStore(root: folder.appendingPathComponent("Cookbook"))
        try seed.put(Self.cookies)
        let store = CookbookStore(root: folder.appendingPathComponent("Cookbook"))
        let timers = CookTimers(file: folder.appendingPathComponent("timers.json"),
                                sync: PhoneSync(root: folder.appendingPathComponent("Sync"), transport: MemoryRelay()),
                                cookbook: { ["cookies-1", "soup-1"].contains($0) })
        return Fixture(store: store, timers: timers, voice: CookVoice(store: store, timers: timers, unlocked: { unlocked }))
    }

    @Test func aRecipeIsCookedFromStartToFinishByVoice() async throws {
        let f = try fixture()
        #expect(try await f.voice.start("cookies-1") == "Cooking Best Chocolate Chip Cookies. Step 1 of 3. Cream 2 tablespoons butter with the sugar.")
        #expect(try await f.voice.repeatStep().hasPrefix("Step 1 of 3."))
        #expect(try await f.voice.next() == "Step 2 of 3. Bake for 12 minutes.")
        #expect(f.done == [0] && f.step == 1)
        #expect(try await f.voice.next() == "Last step. Serve.")
        #expect(try await f.voice.next() == "That was the last step. Best Chocolate Chip Cookies is done.")
        #expect(f.done.isEmpty && f.timers.activeRuns.isEmpty)
        #expect(f.store.record("cookies-1")?["cookedAt"].number != nil)
        await #expect(throws: SiriFailure.notCooking) { try await f.voice.next() }
    }

    @Test func goingBackUnticksTheStepAndStopsAtTheFirst() async throws {
        let f = try fixture()
        _ = try await f.voice.start("cookies-1")
        _ = try await f.voice.next()
        #expect(try await f.voice.back().hasPrefix("Step 1 of 3."))
        #expect(f.done.isEmpty && f.step == 0)
        #expect(try await f.voice.back().hasPrefix("You're on the first step."))
    }

    @Test func startingAgainGoesOnWhereYouWere() async throws {
        let f = try fixture()
        _ = try await f.voice.start("cookies-1")
        _ = try await f.voice.next()
        #expect(try await f.voice.start("cookies-1").contains("Step 2 of 3."))
        #expect(try await f.voice.stop() == "Stopped cooking Best Chocolate Chip Cookies.")
        // Stopped with a step ticked: the first one not done.
        #expect(try await f.voice.start("cookies-1").contains("Step 2 of 3."))
    }

    @Test func amountsAreAtYourServingsAndAddUpLinesOfTheSameThing() async throws {
        let f = try fixture()
        _ = try await f.voice.start("cookies-1")
        // 8 servings of a recipe for 4: doubled.
        #expect(try await f.voice.amount(of: "egg") == "6 eggs.")
        let butter = try await f.voice.amount(of: "butter")
        #expect(butter.hasSuffix(", and another 20 grams.") && butter.contains("of butter") && !butter.contains("peanut"), "\(butter)")
        #expect(try await f.voice.amount(of: "peanut butter").contains("peanut butter"))
        #expect(try await f.voice.amount(of: "salt") == "The recipe doesn't say how much: salt.")
        await #expect(throws: SiriFailure.unknownIngredient("Best Chocolate Chip Cookies")) { try await f.voice.amount(of: "saffron") }
    }

    @Test func theStepsOwnTimerStartsPausesGrowsAndStops() async throws {
        let f = try fixture()
        await #expect(throws: SiriFailure.notCooking) { try await f.voice.timer(.start) }
        _ = try await f.voice.start("cookies-1")
        await #expect(throws: SiriFailure.noTimer) { try await f.voice.timer(.start) }
        #expect(throws: SiriFailure.noTimers) { try f.voice.timeLeft() }
        _ = try await f.voice.next()
        #expect(try await f.voice.timer(.start) == "Timer started: 12 minutes.")
        // The timer the page and the Macs know, by the same id and name.
        #expect(f.timers.visible.map(\.sid) == [CookTimers.syncID("cookies-1", 1, 0)])
        #expect(f.timers.visible.first?.label == "Step 2, 12 minutes")
        #expect(try await f.voice.timer(.start) == "It's already going. 12 minutes left.")
        #expect(try await f.voice.timer(.pause) == "The timer is paused with 12 minutes left.")
        #expect(try f.voice.timeLeft() == "The timer is paused with 12 minutes left.")
        #expect(try await f.voice.timer(.addFive) == "The timer has 17 minutes left.")
        #expect(try await f.voice.timer(.start).hasPrefix("Going again. 17 minutes"))
        #expect(try await f.voice.timer(.stop) == "The timer is stopped.")
        await #expect(throws: SiriFailure.noTimers) { try await f.voice.timer(.stop) }
    }

    @Test func severalTimersAreSaidByStepSoonestFirst() async throws {
        let f = try fixture()
        f.timers.start(label: "Step 3, 20 minutes", recipe: "cookies-1", recipeTitle: "Cookies", step: 2, index: 0, seconds: 1200)
        f.timers.start(label: "Step 2, 12 minutes", recipe: "cookies-1", recipeTitle: "Cookies", step: 1, index: 0, seconds: 720)
        #expect(try f.voice.timeLeft() == "The step 2 timer has 12 minutes left. The step 3 timer has 20 minutes left.")
        // Not cooking: the one that ends first.
        #expect(try await f.voice.timer(.pause).hasPrefix("The step 2 timer is paused"))
    }

    @Test func theRecipeYouAreCookingComesFirstAndOldFinishedTimersAreLeftOut() async throws {
        let f = try fixture()
        f.timers.start(label: "Step 1, 20 minutes", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 1200)
        _ = try await f.voice.start("cookies-1")
        _ = try await f.voice.next()
        _ = try await f.voice.timer(.start)
        #expect(try f.voice.timeLeft() == "The step 2 timer for Best Chocolate Chip Cookies has 12 minutes left. The step 1 timer for Soup has 20 minutes left.")
        // Soup's ran out two hours ago and was never put away.
        var old = f.timers.visible.first { $0.cookbook == "soup-1" }!
        old.endsAt = CookTimers.Timer.ms(Date()) - 7_200_000
        old.rev += 1
        await f.timers.adopt([["timers": try JSON(encoding: [f.timers.visible.first { $0.cookbook == "cookies-1" }!, old]), "runs": .array(f.timers.runs)]])
        #expect(try f.voice.timeLeft() == "The timer has 12 minutes left.")
    }

    @Test func stopMeansATimerThatJustRangThenTheStepsOwn() async throws {
        let f = try fixture()
        _ = try await f.voice.start("cookies-1")
        _ = try await f.voice.next()
        for (minutes, stopped) in [(2.0, "soup-1"), (30.0, "cookies-1")] {
            _ = try await f.voice.timer(.start)
            f.timers.start(label: "Step 1, 20 minutes", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 1200)
            var soup = f.timers.visible.first { $0.cookbook == "soup-1" }!
            soup.endsAt = CookTimers.Timer.ms(Date()) - minutes * 60_000
            soup.rev += 1
            let others = f.timers.all.filter { $0.cookbook != "soup-1" }
            await f.timers.adopt([["timers": try JSON(encoding: others + [soup]), "runs": .array(f.timers.runs)]])
            _ = try await f.voice.timer(.stop)
            #expect(!f.timers.visible.contains { $0.cookbook == stopped }, "\(minutes) minutes after it ended")
        }
    }

    @Test func nothingIsReadOrLostWhileThePhoneIsLocked() async throws {
        let f = try fixture(unlocked: false)
        await #expect(throws: SiriFailure.locked) { try await f.voice.start("cookies-1") }
        await #expect(throws: SiriFailure.locked) { try await f.voice.next() }
        #expect(throws: SiriFailure.locked) { try f.voice.addToShopping("cookies-1") }
        // The store wasn't read as empty meanwhile.
        #expect(f.store.record("cookies-1") != nil)
    }

    @Test func aRecipeGoesOnTheShoppingListOnce() async throws {
        let f = try fixture()
        #expect(try await f.voice.sayShopping() == "Your shopping list is empty.")
        #expect(try f.voice.addToShopping("cookies-1") == "Added the ingredients for Best Chocolate Chip Cookies to your shopping list.")
        #expect(try f.voice.addToShopping("cookies-1").contains("already"))
        #expect(f.store.shopping.recipes == ["cookies-1"])
        let lines = try await f.voice.shopping()
        #expect(lines.contains { $0.contains("eggs") })
        f.store.setShopping { $0.checked = lines }
        #expect(try await f.voice.sayShopping() == "Everything on your shopping list is ticked off.")
    }

    @Test func aRunOfADeletedRecipeOrFromYesterdayIsNotWhatYouAreCooking() async throws {
        let f = try fixture()
        f.timers.setRun(recipe: "soup-1", step: 0, steps: 2, title: "Soup")
        await #expect(throws: SiriFailure.notCooking) { try await f.voice.next() }
        let old: JSON = ["cookbook": "cookies-1", "stopped": false, "steps": 3, "step": 1, "title": "Cookies", "by": "a Mac",
                         "startedAt": 1, "rev": .number(LocalFiles.now() - 13 * 3_600_000)]
        await f.timers.adopt([["timers": [], "runs": [old]]])
        #expect(f.timers.activeRuns.contains { $0["cookbook"] == "cookies-1" })
        await #expect(throws: SiriFailure.notCooking) { try await f.voice.next() }
        // A recipe on a page, not saved.
        f.timers.setRun(recipe: "page-1", step: 0, steps: 2, title: "From a page")
        await #expect(throws: SiriFailure.recipeGone) { try await f.voice.next() }
    }

    @Test func theWorkedOutRecipeIsKeptForTheNextLaunchUntilItChanges() async throws {
        let f = try fixture()
        _ = try await f.voice.start("cookies-1")
        _ = try await f.voice.next()
        let file = f.store.root.appendingPathComponent("cooking.json")
        let first = try #require(LocalFiles.read(file))
        let again = CookVoice(store: f.store, timers: f.timers)
        #expect(try await again.repeatStep() == "Step 2 of 3. Bake for 12 minutes.")
        #expect(try await again.amount(of: "eggs") == "6 eggs.")
        #expect(LocalFiles.read(file) == first)
        f.store.update("cookies-1") { $0["state"]["servings"] = 4 }
        #expect(try await again.amount(of: "eggs") == "3 eggs.")
    }

    @Test func aSlowAnswerIsSaidRatherThanWaitedFor() async {
        await #expect(throws: SiriFailure.slow) {
            try await CookVoice.within(seconds: 0.1) { try await Task.sleep(for: .seconds(5)) }
        }
    }

    @Test(arguments: [(45.0, "45 seconds"), (61, "1 minute 1 second"), (250, "4 minutes 10 seconds"), (740, "12 minutes"), (3600, "1 hour"), (3900, "1 hour 5 minutes")])
    func timeIsSaidInWords(seconds: Double, said: String) {
        #expect(CookVoice.duration(seconds) == said)
    }

    @Test func recipesAnswerToWhatYouWouldCallThem() {
        #expect(RecipeEntity.shortNames("Best Chocolate Chip Cookies") == ["Chocolate Chip Cookies"])
        #expect(RecipeEntity.shortNames("The World's Best Lasagna (Easy!)") == ["Lasagna"])
        #expect(RecipeEntity.shortNames("Dal") == [])
        let records: [JSON] = [["id": "a", "title": "Tomato Soup"], ["id": "b", "title": "Creamy Tomato Soup"], ["id": "c", "title": "Crème Brûlée"]]
        #expect(RecipeQuery.titled("tomato soup", in: records).map { $0["id"] } == ["a"])
        #expect(RecipeQuery.titled("soup", in: records).count == 2)
        #expect(RecipeQuery.titled("creme brulee", in: records).map { $0["id"] } == ["c"])
    }

    @Test func siriHasTenShortcutsAtMost() {
        #expect(LimaShortcuts.appShortcuts.count == 10)
    }

    // MARK: Notes

    private func notebook() -> NotebookStore {
        NotebookStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("lima-siri-\(UUID().uuidString)", isDirectory: true))
    }

    @Test func aNoteIsMadeAndGoesOnAsItWasWritten() throws {
        let store = notebook()
        let note = try NoteVoice.create("  call the plumber ", in: store)
        #expect(note.markdown == "Call the plumber" && note.title == "Call the plumber")
        #expect(try NoteVoice.append("about the sink", to: note.id, in: store).markdown == "Call the plumber\nAbout the sink")
        let list = try store.create(markdown: "Shopping\n- [x] milk\n- [x] eggs\n\n")
        #expect(try NoteVoice.append("bread", to: list.id, in: store).markdown == "Shopping\n- [x] milk\n- [x] eggs\n- [ ] Bread")
        let bullets = try store.create(markdown: "Ideas\n* one")
        #expect(try NoteVoice.append("two", to: bullets.id, in: store).markdown == "Ideas\n* one\n* Two")
        #expect(NoteVoice.spoken("# Shopping\n- [x] **milk**\n> quoted") == "Shopping\nmilk\nquoted")
        #expect(throws: SiriFailure.self) { try NoteVoice.create("  ", in: store) }
    }

    @Test func aLockedOrDeletedNoteIsNeitherReadNorChanged() throws {
        let store = notebook()
        var locked = try store.create(markdown: "Secret")
        locked.secured = true
        store.restore(locked)
        #expect(throws: SiriFailure.self) { try NoteVoice.text(of: locked.id, in: store) }
        #expect(throws: SiriFailure.self) { try NoteVoice.append("more", to: locked.id, in: store) }
        let gone = try store.create(markdown: "Old")
        store.trash(gone.id)
        #expect(throws: SiriFailure.self) { try NoteVoice.append("more", to: gone.id, in: store) }
        #expect(store.note(gone.id)?.markdown == "Old")
    }
}
