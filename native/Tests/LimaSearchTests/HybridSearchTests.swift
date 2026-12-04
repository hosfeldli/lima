import Foundation
import Testing
import LimaLearning
@testable import LimaSearch

// MARK: Hybrid search and on-device learning

private func note(_ id: String, _ title: String, _ body: String = "") -> SearchDocument {
    SearchDocument(source: "note", id: id, title: title, body: body, action: SearchAction("openNote", ["id": id]))
}

@Test(.timeLimit(.minutes(1))) func meaningFindsNotesWordsMissAndNeverOutranksAWordMatch() {
    let index = SearchIndex()
    let encoder = SentenceEncoder()
    index.semantic = encoder
    index.upsert(note("car", "Car maintenance checklist", "oil change, tyre pressure and engine repair"))
    index.upsert(note("cake", "Chocolate cake", "flour, cocoa and frosting"))
    index.upsert(note("vehicle", "Vehicle", "registration renewal"))
    // Not loaded yet: words alone, as before.
    #expect(index.query("automobile repairs").isEmpty)
    guard encoder.load() else { return } // No English sentence model on this Mac.
    index.warmSemantic(budget: 5)
    let found = index.query("automobile repairs")
    #expect(found.first?.0.id == "car", "found by meaning, though no word matches: \(found.map(\.0.id))")
    #expect(!found.contains { $0.0.id == "cake" })
    // A word match stays above anything found only by meaning.
    #expect(index.query("vehicle").first?.0.id == "vehicle")
    encoder.release()
}

@Test(.timeLimit(.minutes(1))) func resultsSayWhetherTheyMatchedYourWordsOrOnlyTheirMeaning() async {
    let service = SearchService()
    let encoder = SentenceEncoder()
    service.index.semantic = encoder
    service.index.upsert(note("car", "Car maintenance checklist", "oil change, tyre pressure and engine repair"))
    service.index.upsert(note("recipe", "Grandma's recipe", "a pie with apples"))
    // Words, word starts and one slip are all "your words".
    #expect(service.index.queryMatches("maint").first?.2 == .words)
    #expect(service.index.queryMatches("recipie").first?.2 == .words)
    #expect(await service.search("checklist").results.first { $0.key == "note:car" }?.matched == .words)
    guard encoder.load() else { encoder.release(); return } // No English sentence model on this Mac.
    service.index.warmSemantic(budget: 5)
    let found = service.index.queryMatches("automobile repairs")
    #expect(found.first?.0.id == "car" && found.first?.2 == .meaning, "found only by meaning: \(found.map { ($0.0.id, $0.2) })")
    #expect(await service.search("automobile repairs").results.first { $0.key == "note:car" }?.matched == .meaning)
    encoder.release()
}

@Test(.timeLimit(.minutes(1))) func hybridSearchStaysUnderFiftyMilliseconds() {
    let index = SearchIndex()
    let encoder = SentenceEncoder()
    index.semantic = encoder
    let topics = ["garden", "budget", "travel", "recipe", "meeting", "workout", "reading", "project"]
    for number in 0..<1_000 {
        index.upsert(note("n\(number)", "\(topics[number % topics.count].capitalized) notes \(number)",
                          "Things to remember about \(topics[(number * 7) % topics.count]) and \(topics[(number * 3) % topics.count]) this week"))
    }
    guard encoder.load() else { return }
    index.warmSemantic(budget: 30)
    var times: [Double] = []
    for query in ["plants and flowers", "money spent", "holiday plans", "dinner ideas", "garden", "exercise routine"] {
        let start = Date()
        _ = index.query(query)
        times.append(Date().timeIntervalSince(start) * 1000)
    }
    times.sort()
    #expect(times[times.count / 2] < 50, "median \(times[times.count / 2]) ms")
    encoder.release()
}

@Test func searchLearnsOnlyWhileLearningIsOn() async {
    let learning = LearningEngine()
    let service = SearchService()
    await service.setLearning(learning)
    service.index.upsert(SearchDocument(source: "app", id: "gh", title: "GitHub Desktop", action: SearchAction("openApp")))
    service.index.upsert(SearchDocument(source: "note", id: "n", title: "Meeting", body: "talked about github workflow", action: SearchAction("openNote")))
    for _ in 0..<5 { _ = await service.recordSelection("note:n", query: "GitHub", title: "Meeting") }
    #expect(await service.search("github").results.first?.key == "app:gh", "off: nothing learned")
    learning.setEnabled(true)
    for _ in 0..<5 { _ = await service.recordSelection("note:n", query: "GitHub", title: "Meeting") }
    #expect(await service.search("github").results.first?.key == "note:n")
    learning.setEnabled(false)
    #expect(await service.search("github").results.first?.key == "app:gh", "turned off: what it learned isn't used")
}
