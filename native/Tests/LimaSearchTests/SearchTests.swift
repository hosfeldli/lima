import Foundation
import Testing
@testable import LimaSearch

@Test func intentRoutingHonorsPrefixesAndShapes() {
    #expect(SearchIntent.parse("web: latest macOS updates").mode == .web)
    #expect(SearchIntent.parse("What is the capital of Norway?").mode == .everything)
    #expect(SearchIntent.parse("github.com/hosfeldli").looksLikeURL)
    #expect(!SearchIntent.parse("github").looksLikeURL)
    #expect(SearchIntent.parse("? explain monads").query == "? explain monads")
}

@Test func rankingPrefersTitlePrefixAndLearnsSelections() async {
    let service = SearchService()
    service.index.upsert(SearchDocument(source: "app", id: "gh", title: "GitHub Desktop", action: SearchAction("openApp")))
    service.index.upsert(SearchDocument(source: "note", id: "n", title: "Meeting", body: "talked about github workflow", action: SearchAction("openNote")))
    var response = await service.search("github")
    #expect(response.results.first?.key == "app:gh")
    for _ in 0..<5 { _ = await service.recordSelection("note:n", query: "GitHub") }
    response = await service.search("github")
    #expect(response.results.first?.key == "note:n")
    #expect(response.results.first?.subtitle == "talked about github workflow")
    #expect((await service.search("workflow")).results.first?.learned == nil)
    #expect(!(await service.search("github", source: "note")).results.contains { $0.key == "app:gh" })
    _ = await service.recordSelection("local:tab:https://example.com", query: "GitHub")
    #expect((await service.search("github")).learning?["tab:https://example.com"] ?? 0 > 0)
    #expect((await service.search("workflow")).learning == nil)
    // Never sends to web/AI by itself: those rows are offered, not executed.
    #expect(response.results.contains { $0.action.type == "webSearch" })
}

@Test func hiddenNotesAndTheirActivityNeverCrowdOutVisibleResults() {
    let index = SearchIndex()
    for number in 0..<20 {
        index.upsert(SearchDocument(source: "note", id: "hidden\(number)", title: "Zebra", action: SearchAction("openNote", ["id": "hidden\(number)"])))
        index.upsert(SearchDocument(source: "context", id: "event\(number)", title: "Zebra", action: SearchAction("openContext", ["noteId": "hidden\(number)"])))
    }
    index.upsert(SearchDocument(source: "note", id: "kept", title: "A longer title that mentions a zebra last", action: SearchAction("openNote", ["id": "kept"])))
    #expect(index.query("zebra", notes: ["kept"], limit: 1).map(\.0.id) == ["kept"])
}

private func note(_ id: String, _ title: String, _ body: String = "") -> SearchDocument {
    SearchDocument(source: "note", id: id, title: title, body: body, action: SearchAction("openNote", ["id": id]))
}

@Test func wordsInsideWordsAndOneSlipStillFindNotes() {
    let index = SearchIndex()
    index.upsert(note("js", "Learning JavaScript", "closures and promises"))
    index.upsert(note("pie", "Grandma's apple pie recipe", "butter, flour, apples"))
    index.upsert(note("other", "Groceries", "milk and eggs"))
    // BM25 only matches word prefixes; "script" is inside "JavaScript".
    #expect(index.query("script").map(\.0.id) == ["js"])
    // One slip in a word: transposed, doubled or missing letters.
    #expect(index.query("recipie").map(\.0.id) == ["pie"])
    #expect(index.query("grandam").map(\.0.id) == ["pie"])
    #expect(index.query("javascirpt").map(\.0.id) == ["js"])
    // Nothing close: nothing found, rather than noise.
    #expect(index.query("zzzzzz").isEmpty)
    #expect(index.query("quantum").isEmpty)
    // Removed documents leave the trigram index too.
    index.remove(source: "note", id: "js")
    #expect(index.query("script").isEmpty)
}

@Test func exactMatchesRankAboveFallbacks() {
    let index = SearchIndex()
    index.upsert(note("inside", "Typescript handbook"))
    index.upsert(note("exact", "Script for the talk"))
    let found = index.query("script", limit: 1)
    #expect(found.map(\.0.id) == ["exact"], "a word match fills the list; trigrams only add when there are few")
    let few = index.query("script", limit: 5)
    #expect(few.first?.0.id == "exact")
    #expect(few.map(\.0.id).contains("inside"))
    #expect((few.first?.1 ?? 0) > (few.last?.1 ?? 0))
}

@Test func rankFusionRewardsAgreement() {
    let a = note("a", "A"), b = note("b", "B"), c = note("c", "C"), d = note("d", "D")
    #expect(SearchIndex.fuse([[a, b, c], [b, d, a]], k: 60).map(\.0.id) == ["b", "a", "d", "c"])
    #expect(SearchIndex.oneEdit("recipie", "recipe"))
    #expect(SearchIndex.oneEdit("lmia", "lima"))
    #expect(!SearchIndex.oneEdit("lima", "limes"))
}

@Test func fallbackSearchStaysFastWithAThousandNotes() {
    let index = SearchIndex()
    for number in 0..<1_000 {
        index.upsert(note("n\(number)", "Note \(number) about project \(number % 37)", String(repeating: "meeting notes and decisions \(number) ", count: 40)))
    }
    let started = Date()
    for query in ["decisoins", "projetc", "ecisio", "meeting", "zzzzqq"] { _ = index.query(query, limit: 18) }
    #expect(Date().timeIntervalSince(started) < 1.0, "five queries took \(Date().timeIntervalSince(started)) s")
}
