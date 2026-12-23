import Foundation
import Testing
@testable import LimaLearning

private func taxes(_ kind: SearchLesson.Kind = .first, query: String = "tax", target: String = "note:n1", place: String = "Notes ▸ 2026 taxes") -> SearchLesson {
    SearchLesson(kind: kind, query: query, target: target, title: "2026 taxes", place: place, source: "note")
}

@Test func aTaughtResultWorksWithLearningOffAndReadsInWords() throws {
    let engine = LearningEngine()
    #expect(!engine.enabled)
    let taught = try #require(engine.teach(taxes()))
    #expect(taught.replaced.isEmpty)
    #expect(taught.lesson.words == "tax" && taught.lesson.id > 0)
    #expect(taught.lesson.text == "Taught: “tax” → Notes ▸ 2026 taxes")
    #expect(engine.lessons(words: "TAX").map(\.target) == ["note:n1"])
    // It's not a learned weight: nothing in the models, nothing journalled.
    #expect(engine.current.journal.isEmpty && engine.current.tables.isEmpty)
    let snapshot = engine.snapshot()
    #expect(snapshot.lessons.map(\.text) == ["Taught: “tax” → Notes ▸ 2026 taxes"])
    #expect(snapshot.totals["lessons"] == 1 && snapshot.totals["associations"] == 0)
}

@Test func teachingAgainReplacesTheFirstPlaceAndItsOppositeAndUndoPutsThemBack() throws {
    let engine = LearningEngine()
    let first = try #require(engine.teach(taxes()))
    let not = try #require(engine.teach(taxes(.not, target: "url:https://www.irs.gov/", place: "irs.gov")))
    #expect(not.replaced.isEmpty, "a sink for another result keeps the first place")
    // A new first place for the same words replaces the old one.
    let second = try #require(engine.teach(taxes(target: "note:n2", place: "Notes ▸ Receipts")))
    #expect(second.replaced.map(\.id) == [first.lesson.id])
    #expect(engine.lessons(words: "tax").map(\.target).sorted() == ["note:n2", "url:https://www.irs.gov/"])
    // Undo: forget the new one, put back what it replaced, as it was.
    engine.unteach(id: second.lesson.id)
    engine.restore(second.replaced)
    let back = engine.lessons(words: "tax")
    #expect(back.contains { $0.id == first.lesson.id && $0.target == "note:n1" && $0.at == first.lesson.at })
    // Not This on the taught result replaces the lesson, and the other way round.
    let sunk = try #require(engine.teach(taxes(.not)))
    #expect(sunk.replaced.map(\.id) == [first.lesson.id])
    #expect(engine.lessons(words: "tax").filter { $0.kind == .first }.isEmpty)
}

@Test func lessonsRefuseWhatSearchCouldNotOpenAndKeepTheirLimit() {
    let engine = LearningEngine()
    #expect(engine.teach(taxes(query: "  ·  ")) == nil, "no words")
    #expect(engine.teach(taxes(target: "url:javascript:alert(1)")) == nil)
    #expect(engine.teach(taxes(target: "url:file:///etc/passwd")) == nil)
    #expect(engine.teach(taxes(target: "shell:rm")) == nil)
    #expect(engine.teach(taxes(target: "note:")) == nil)
    let long = String(repeating: "a", count: 400)
    let clipped = engine.teach(SearchLesson(kind: .first, query: long, target: "url:https://example.com/", title: long, place: long, source: "unknown"))
    #expect(clipped?.lesson.query.count == 120 && clipped?.lesson.title.count == 120 && clipped?.lesson.place.count == 160)
    #expect(clipped?.lesson.source == "page")
    for index in 0..<(LearningEngine.lessonLimit + 5) { engine.teach(taxes(query: "q\(index)", target: "note:\(index)")) }
    #expect(engine.lessons.count == LearningEngine.lessonLimit)
    #expect(engine.lessons(words: "q0").isEmpty, "the oldest go first")
}

@Test func lessonsSurviveSavingAndOlderStatesStillOpenButResetForgetsThem() throws {
    let engine = LearningEngine()
    engine.setEnabled(true)
    engine.teach(taxes())
    let data = try JSONEncoder().encode(engine.current)
    let restored = LearningEngine(state: try JSONDecoder().decode(LearningState.self, from: data))
    #expect(restored.lessons == engine.lessons)
    // A state saved before lessons existed has no "lessons" key.
    var old = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    old.removeValue(forKey: "lessons")
    old.removeValue(forKey: "nextLesson")
    let older = try JSONDecoder().decode(LearningState.self, from: JSONSerialization.data(withJSONObject: old))
    #expect(LearningEngine(state: older).lessons.isEmpty)
    // Turning learning off keeps them working; Reset forgets them.
    restored.setEnabled(false)
    #expect(restored.lessons.count == 1)
    restored.reset()
    #expect(restored.lessons.isEmpty && restored.snapshot().lessons.isEmpty)
    // Reset learned ranking (the search model only) leaves what you taught.
    engine.reset(.search)
    #expect(engine.lessons.count == 1)
}
