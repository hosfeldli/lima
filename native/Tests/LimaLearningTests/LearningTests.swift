import Foundation
import Testing
@testable import LimaLearning

/// A clock the test moves by hand.
final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var time = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { time } }
    func advance(days: Double) { lock.withLock { time = time.addingTimeInterval(days * 86_400) } }
}

private func engine(_ clock: TestClock = TestClock(), enabled: Bool = true) -> LearningEngine {
    let engine = LearningEngine(clock: { clock.now })
    engine.setEnabled(enabled)
    return engine
}

private let folders = ["cooking": "Cooking", "work": "Work", "travel": "Travel"]

@Test func oneCorrectionFilesSimilarTabsInTheSameFolder() {
    let learner = engine()
    // You moved a recipe from Cleanup's group into Cooking.
    learner.fileTab(url: "https://www.allrecipes.com/recipe/123/chicken-pasta", title: "Chicken Pasta Recipe", folder: "cooking", folderName: "Cooking")
    let found = learner.placements([
        (id: "same-site", url: "https://www.allrecipes.com/recipe/9/lemon-cake", title: "Lemon Cake"),
        (id: "same-words", url: "https://www.bbcgoodfood.com/recipes/easy-pasta", title: "Easy pasta recipe | BBC Good Food"),
        (id: "unrelated", url: "https://github.com/apple/swift", title: "apple/swift: The Swift Programming Language"),
        (id: "one-word", url: "https://news.example.com/a", title: "Chicken farmers protest"),
    ], folders: folders)
    #expect(found["same-site"]?.label == "cooking")
    #expect(found["same-site"]?.because == "site:allrecipes.com")
    #expect(found["same-words"]?.label == "cooking")
    #expect(found["unrelated"] == nil, "below the evidence threshold Cleanup uses its rules")
    #expect(found["one-word"] == nil, "one shared word isn't enough")
    // A folder that isn't offered (gone, or live) is never chosen.
    #expect(learner.placements([(id: "x", url: "https://www.allrecipes.com/x", title: "Soup")], folders: ["work": "Work"]).isEmpty)
}

@Test func whileOffNothingIsLearnedOrUsed() {
    let learner = engine(enabled: false)
    #expect(learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking") == nil)
    #expect(learner.chooseResult(query: "git", key: "app:gh") == nil)
    #expect(learner.current.tables.isEmpty)
    learner.setEnabled(true)
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    learner.setEnabled(false)
    #expect(learner.placements([(id: "t", url: "https://www.allrecipes.com/b", title: "Soup")], folders: folders).isEmpty)
    #expect(learner.searchBoost(words: "git", key: "app:gh") == 0)
}

@Test func aCorrectionOutweighsWhatLimaHadLearned() {
    let learner = engine()
    learner.fileTab(url: "https://docs.google.com/document/d/1", title: "Quarterly plan", folder: "work", folderName: "Work")
    #expect(learner.placements([(id: "t", url: "https://docs.google.com/document/d/2", title: "Trip itinerary")], folders: folders)["t"]?.label == "work")
    // Lima filed the itinerary in Work; you moved it to Travel.
    let event = learner.fileTab(url: "https://docs.google.com/document/d/2", title: "Trip itinerary", folder: "travel", folderName: "Travel", wrong: "work")
    #expect(event?.kind == .corrected)
    #expect(event?.summary.contains("instead of Work") == true)
    let next = learner.placements([(id: "t", url: "https://docs.google.com/document/d/3", title: "Trip itinerary for Lisbon")], folders: folders)
    #expect(next["t"]?.label == "travel")
    #expect(learner.snapshot().corrections.count == 1)
}

@Test func undoingACleanupFilingUnlearnsIt() {
    let learner = engine()
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta bake", folder: "cooking", folderName: "Cooking")
    #expect(!learner.placements([(id: "t", url: "https://www.allrecipes.com/b", title: "Pasta salad")], folders: folders).isEmpty)
    learner.unfileTab(url: "https://www.allrecipes.com/b", title: "Pasta salad", folder: "cooking")
    #expect(learner.placements([(id: "t", url: "https://www.allrecipes.com/b", title: "Pasta salad")], folders: folders).isEmpty)
}

@Test func weightsHalveOverAHalfLifeAndOldHabitsFade() {
    let clock = TestClock()
    let learner = engine(clock)
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    #expect(abs(learner.weight(.placement, "site:allrecipes.com", "cooking") - 1) < 0.001)
    clock.advance(days: LearningModel.placement.halfLifeDays)
    #expect(abs(learner.weight(.placement, "site:allrecipes.com", "cooking") - 0.5) < 0.001)
    // Faded below the evidence threshold: back to the rules.
    #expect(learner.placements([(id: "t", url: "https://www.allrecipes.com/b", title: "Soup")], folders: folders).isEmpty)
    // Doing it again builds on what's left.
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    #expect(abs(learner.weight(.placement, "site:allrecipes.com", "cooking") - 1.5) < 0.001)
    clock.advance(days: 3_000)
    #expect(learner.associations(.placement).isEmpty, "faded below the floor, it's forgotten")
}

@Test func rollbackTakesBackTheLastActionsExactly() {
    let learner = engine()
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    let before = learner.current.tables
    let second = learner.fileTab(url: "https://www.allrecipes.com/b", title: "Soup", folder: "work", folderName: "Work", wrong: "cooking")
    learner.chooseCommand(query: "nn", id: "new-note", title: "New Note")
    #expect(learner.rollback(2).map(\.id) == [second!.id + 1, second!.id])
    #expect(learner.current.tables == before)
    #expect(learner.snapshot().totals["corrected"] == 0)
    // One action by its id.
    let chosen = learner.chooseResult(query: "budget", key: "note:b", title: "Budget")
    learner.chooseResult(query: "git", key: "app:gh")
    #expect(learner.rollback(event: chosen!.id)?.summary == "Chose “Budget” for “budget”")
    #expect(learner.weight(.search, "budget", "note:b") == 0)
    #expect(learner.weight(.search, "git", "app:gh") > 0)
}

@Test func forgetAndResetAreFinal() {
    let learner = engine()
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    learner.forget(.placement, context: "site:allrecipes.com", label: "cooking")
    #expect(learner.weight(.placement, "site:allrecipes.com", "cooking") == 0)
    // Rolling back the action can't bring a forgotten item back, nor go below zero.
    learner.rollback(5)
    #expect(learner.weight(.placement, "site:allrecipes.com", "cooking") == 0)
    learner.fileTab(url: "https://github.com/a", title: "Pull requests", folder: "work", folderName: "Work")
    learner.forget(.placement, label: "work")
    #expect(learner.associations(.placement).isEmpty)
    learner.chooseResult(query: "git", key: "app:gh")
    learner.reset()
    #expect(learner.current.tables.isEmpty && learner.current.journal.isEmpty)
    #expect(learner.enabled, "Reset keeps your choice to learn")
    learner.chooseResult(query: "git", key: "app:gh")
    learner.reset(.search)
    #expect(learner.associations(.search).isEmpty)
}

@Test func unclearEvidenceFallsBackToRules() {
    let learner = engine()
    learner.fileTab(url: "https://docs.google.com/a", title: "Report", folder: "work", folderName: "Work")
    learner.fileTab(url: "https://docs.google.com/b", title: "Packing list", folder: "travel", folderName: "Travel")
    // The site points both ways equally: no clear folder.
    #expect(learner.placements([(id: "t", url: "https://docs.google.com/c", title: "Untitled document")], folders: folders).isEmpty)
}

@Test func searchCommandsRevisitsSessionsAndNotesLearnFromChoices() {
    let learner = engine()
    for _ in 0..<3 { learner.chooseResult(query: "GitHub ", key: "note:n", title: "Meeting") }
    #expect(learner.searchBoost(words: "github", key: "note:n") > 8)
    learner.chooseResult(query: "github", key: "local:tab:https://example.com")
    #expect(learner.searchBoosts(words: "github", prefix: "local:").keys.contains("tab:https://example.com"))

    learner.chooseCommand(query: "new n", id: "new-note", title: "New Note")
    #expect(learner.commandBoosts(query: "new n")["new-note"] ?? 0 > 0)
    #expect(learner.commandBoosts(query: "new")["new-note"] ?? 0 > 0, "a shorter start of what you typed counts too")
    #expect(learner.commandBoosts(query: "zzz").isEmpty)

    for _ in 0..<4 { learner.revisited(url: "https://mail.example.com/inbox") }
    let scores = learner.revisitScores(["https://mail.example.com/x", "https://rare.example.org/"])
    #expect(scores["https://mail.example.com/x"] ?? 0 > 0.7)
    #expect(scores["https://rare.example.org/"] == nil)

    learner.restored(urls: ["https://news.ycombinator.com/item?id=1", "https://news.ycombinator.com/item?id=2"])
    #expect(learner.sessionRelevance(hosts: ["news.ycombinator.com", "example.com"]) > 0.3)
    #expect(learner.sessionRelevance(hosts: ["example.com"]) == 0)

    learner.fileNote(title: "Monthly budget", body: "Rent, groceries and savings for the month", folder: "Finance")
    learner.fileNote(title: "Budget review", body: "Groceries went over again", folder: "Finance")
    learner.tagNote(title: "Monthly budget", body: "Rent, groceries and savings", tag: "money")
    learner.tagNote(title: "Budget review", body: "Groceries over budget", tag: "money")
    let suggested = learner.noteSuggestions(title: "Budget for December", body: "Groceries and gifts", folder: nil, tags: [])
    #expect(suggested.folder?.label == "Finance")
    #expect(suggested.tags.map(\.label) == ["money"])
    #expect(learner.noteSuggestions(title: "Budget for December", body: "Groceries", folder: "Finance", tags: ["money"]).folder == nil)
}

@Test func theSnapshotIsSmallAndReadable() throws {
    let learner = engine()
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta bake", folder: "cooking", folderName: "Cooking")
    learner.chooseCommand(query: "nn", id: "new-note", title: "New Note")
    let snapshot = learner.snapshot()
    #expect(snapshot.enabled && snapshot.version == 1)
    #expect(snapshot.models.map(\.id) == LearningModel.allCases.map(\.rawValue))
    let placement = try #require(snapshot.models.first { $0.id == "placement" })
    #expect(placement.labels == 1 && placement.associations == 3)
    #expect(placement.items.contains { $0.from == "allrecipes.com" && $0.to == "Cooking" })
    #expect(snapshot.models.first { $0.id == "command" }?.items.first?.to == "New Note")
    #expect(snapshot.recent.first?.summary == "Chose New Note for “nn”")
    #expect(snapshot.totals["taught"] == 2)
    // It encodes to JSON, the shape docs/architecture/learning.md describes.
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(snapshot)) as? [String: Any]
    #expect(Set(json?.keys.map { $0 } ?? []) == ["version", "enabled", "models", "totals", "recent", "corrections", "lessons"])
}

@Test func theSnapshotSaysWhenEachHabitWasLearnedAndWhatEachActionTaught() throws {
    let learner = engine()
    learner.fileTab(url: "https://github.com/a/b", title: "Pull request", folder: "dev", folderName: "Development")
    learner.fileTab(url: "https://github.com/c/d", title: "Issue", folder: "dev", folderName: "Development")
    let snapshot = learner.snapshot()
    let placement = try #require(snapshot.models.first { $0.id == "placement" })
    let site = try #require(placement.items.first { $0.context == "site:github.com" })
    let first = try #require(site.learnedAt)
    let last = try #require(site.confirmedAt)
    #expect(first <= last && first > 0)
    let newest = try #require(snapshot.recent.first)
    #expect(newest.associations.contains { $0.model == "placement" && $0.context == "site:github.com" && $0.label == "dev" })
    #expect(newest.associations.count <= 12)
    // Forgetting it drops it from the journal too, so nothing claims it.
    learner.forget(.placement, context: "site:github.com", label: "dev")
    #expect(!learner.snapshot().recent.flatMap(\.associations).contains { $0.context == "site:github.com" })
}

@Test func stateSurvivesSavingAndEarlierSelectionsMoveIn() throws {
    let learner = engine()
    learner.fileTab(url: "https://www.allrecipes.com/a", title: "Pasta", folder: "cooking", folderName: "Cooking")
    let data = try JSONEncoder().encode(learner.current)
    let restored = LearningEngine(state: try JSONDecoder().decode(LearningState.self, from: data))
    #expect(restored.current == learner.current)
    let fresh = LearningEngine()
    fresh.seedSearch(["github\u{1F}app:gh": 4, "broken": 3])
    #expect(fresh.current.journal.isEmpty)
    #expect(fresh.searchBoost(words: "github", key: "app:gh") == 0, "counts only once learning is on")
    fresh.setEnabled(true)
    #expect(fresh.searchBoost(words: "github", key: "app:gh") > 0)
}

@Test func featuresAreTheTabsOwnWords() {
    let features = Features.tab(url: "https://www.allrecipes.com/recipe/123/chicken-pasta-bake/", title: "Chicken Pasta Bake | Allrecipes")
    #expect(features.first == Feature("site:allrecipes.com", 1))
    #expect(features.contains(Feature("word:chicken", 0.6)))
    #expect(!features.contains { $0.key == "word:allrecipe" || $0.key == "word:allrecipes" })
    #expect(features.contains(Feature("path:recipe", 0.3)))
    #expect(Features.tab(url: "about:blank", title: "New Tab").isEmpty)
}

@Test(.timeLimit(.minutes(1))) func sentenceModelLoadsOnDemandAndLetsGo() {
    let encoder = SentenceEncoder()
    #expect(!encoder.isReady)
    #expect(encoder.rank("car repairs", among: [(key: "a", text: "Fixing my car")]).isEmpty, "not loaded: words alone")
    guard encoder.load() else { return } // No English sentence model on this Mac.
    let found = encoder.rank("fixing a vehicle", among: [(key: "car", text: "Car maintenance and engine repair"),
                                                         (key: "cake", text: "Chocolate cake recipe with frosting")], floor: -1,
                             // Room to make both vectors even on a slow machine (a search allows 12 ms and finishes later).
                             budget: 5)
    #expect(found.first?.key == "car")
    #expect(encoder.vectorCount == 2)
    encoder.release()
    #expect(!encoder.isReady && encoder.vectorCount == 0)
}

/// Google Sheets, Docs and Slack keep one site (and often one address) for
/// very different things: the page title is what tells them apart.
@Test func pagesOnOneSiteAreToldApartByTheirTitles() {
    let learner = engine()
    let shelves = ["money": "Money", "work": "Work"]
    // Two of each, as you'd file them over a day.
    learner.fileTab(url: "https://docs.google.com/spreadsheets/d/AbCdEf/edit", title: "Household Budget - Google Sheets", folder: "money", folderName: "Money")
    learner.fileTab(url: "https://docs.google.com/spreadsheets/d/AbCdEg/edit", title: "Monthly Budget Tracker - Google Sheets", folder: "money", folderName: "Money")
    learner.fileTab(url: "https://docs.google.com/spreadsheets/d/GhIjKl/edit", title: "Sprint Roadmap - Google Sheets", folder: "work", folderName: "Work")
    learner.fileTab(url: "https://docs.google.com/spreadsheets/d/GhIjKm/edit", title: "Team Roadmap - Google Sheets", folder: "work", folderName: "Work")
    learner.fileTab(url: "https://app.slack.com/client/T1/C1", title: "Sprint standup (Channel) - Acme - Slack", folder: "work", folderName: "Work")
    let placed = learner.placements([
        (id: "budget", url: "https://docs.google.com/spreadsheets/d/MnOpQr/edit", title: "Budget 2027 - Google Sheets"),
        (id: "roadmap", url: "https://docs.google.com/spreadsheets/d/StUvWx/edit", title: "Roadmap Q3 - Google Sheets"),
        // The same address as a Slack tab filed in Work, but a different title.
        (id: "same-address", url: "https://app.slack.com/client/T1/C1", title: "Household budget (DM) - Slack"),
    ], folders: shelves)
    #expect(placed["budget"]?.label == "money")
    #expect(placed["roadmap"]?.label == "work")
    #expect(placed["same-address"]?.label != "work")
    // The title's words are features, the site's own name in it isn't.
    let keys = Features.tab(url: "https://docs.google.com/spreadsheets/d/AbCdEf/edit", title: "Household Budget - Google Sheets").map(\.key)
    #expect(keys.contains("word:budget") && keys.contains("word:household") && !keys.contains("word:google"))
}

// MARK: Mini Lima's Quick or Kept, and where links open

@Test func miniLimaLearnsToKeepPagesFromAnAppOnlyAfterTwoChoices() throws {
    let learner = engine()
    let slack = "com.tinyspeck.slackmacgap"
    learner.chooseMiniMode(app: slack, appName: "Slack", url: "https://docs.example.com/a", mode: "kept")
    #expect(learner.miniMode(app: slack, url: "https://other.example.org/") == nil, "one choice isn't a habit")
    learner.chooseMiniMode(app: slack, appName: "Slack", url: "https://docs.example.com/b", mode: "kept")
    let kept = try #require(learner.miniMode(app: slack, url: "https://other.example.org/"))
    #expect(kept.label == "kept" && kept.confidence >= LearningEngine.miniModeConfidence)
    // Another app and another site: nothing learned about them.
    #expect(learner.miniMode(app: "com.apple.mail", url: "https://news.example.net/") == nil)
    // Putting pages away counts for far less than choosing (a quarter).
    learner.chooseMiniMode(app: "com.apple.mail", appName: "Mail", url: "https://news.example.net/1", mode: "quick", amount: 0.25)
    learner.chooseMiniMode(app: "com.apple.mail", appName: "Mail", url: "https://news.example.net/2", mode: "quick", amount: 0.25)
    #expect(learner.miniMode(app: "com.apple.mail", url: "https://news.example.net/3") == nil)
    // Choosing Quick on a page Lima kept is a correction that wins.
    learner.chooseMiniMode(app: slack, appName: "Slack", url: "https://docs.example.com/c", mode: "quick", corrected: true)
    #expect(learner.miniMode(app: slack, url: "https://other.example.org/")?.label != "kept")
    let snapshot = learner.snapshot()
    let mini = try #require(snapshot.models.first { $0.id == "miniMode" })
    #expect(mini.items.contains { $0.from == "Slack" && $0.to == "Kept" })
    #expect(snapshot.corrections.first?.model == "miniMode")
}

@Test func linksLearnWhereYouReadThemAndOffNothingIsLearned() throws {
    let learner = engine()
    learner.routed(url: "https://www.nytimes.com/a", to: "glance")
    #expect(learner.route(url: "https://nytimes.com/b") == nil)
    learner.routed(url: "https://www.nytimes.com/c", to: "glance")
    let glance = try #require(learner.route(url: "https://nytimes.com/b"))
    #expect(glance.label == "glance")
    #expect(learner.routed(url: "https://example.com", to: "somewhere") == nil, "only Glance, Mini Lima or a tab")
    // Making a Glance a full tab moves the habit.
    learner.routed(url: "https://nytimes.com/d", to: "tab", from: "glance")
    learner.routed(url: "https://nytimes.com/e", to: "tab", from: "glance")
    #expect(learner.route(url: "https://nytimes.com/f")?.label != "glance")
    let routing = try #require(learner.snapshot().models.first { $0.id == "routing" })
    #expect(routing.items.contains { $0.from == "nytimes.com" && $0.to == "a full tab" })
    let off = engine(enabled: false)
    #expect(off.routed(url: "https://nytimes.com/a", to: "glance") == nil)
    #expect(off.chooseMiniMode(app: "x", appName: "X", url: "https://a.com", mode: "kept") == nil)
    #expect(off.route(url: "https://nytimes.com/a") == nil && off.miniMode(app: "x", url: "https://a.com") == nil)
}
