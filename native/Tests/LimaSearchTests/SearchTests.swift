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
