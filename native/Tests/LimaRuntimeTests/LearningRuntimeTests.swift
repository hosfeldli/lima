import Foundation
import Testing
import LimaLearning
@testable import LimaProtocol
@testable import LimaRuntime

private func paths(_ dir: URL) -> RuntimePaths {
    RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path)
}

private func result(_ response: BridgeResponse) -> JSONValue? { response.result }

@Test(.timeLimit(.minutes(1))) func learningIsOptInSurvivesRestartsAndOnlyLimaReachesIt() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let tab: JSONValue = .object(["id": .string("t"), "url": .string("https://www.allrecipes.com/a"), "title": .string("Pasta bake")])
    let filed: [String: JSONValue] = ["kind": .string("filed"), "tabs": .array([tab]), "folder": .string("f1"), "folderName": .string("Cooking")]
    // Off by default: nothing is learned.
    #expect(result(await call(runtime, "learning.record", filed))?["learned"] == .bool(false))
    _ = await call(runtime, "learning.setEnabled", ["enabled": .bool(true)])
    #expect(result(await call(runtime, "learning.record", filed))?["learned"] == .bool(true))
    let placements = result(await call(runtime, "learning.placements", ["tabs": .array([.object(["id": .string("x"), "url": .string("https://www.allrecipes.com/b"), "title": .string("Soup")])]),
                                                                       "folders": .array([.object(["id": .string("f1"), "label": .string("Cooking")])])]))
    #expect(placements?["x"]?["folder"] == .string("f1"))
    // Apps connected over MCP and Shortcuts can't read or change it.
    #expect(await call(runtime, "learning.snapshot", origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "learning.reset", origin: .shortcuts).error?.code == .notAuthorized)
    // Kept, encrypted, across restarts.
    let reopened = try await Runtime.open(paths: paths(dir))
    #expect(reopened.learning.enabled)
    #expect(reopened.learning.weight(.placement, "site:allrecipes.com", "f1") > 0.9)
    // Rollback and reset through the bridge.
    let rolled = result(await call(reopened, "learning.rollback", ["count": .number(1)]))
    #expect(rolled?["totals"]?["associations"] == .number(0))
}

@Test(.timeLimit(.minutes(1))) func relatedNotesIncludeOnesAlikeInMeaningOnceSearchLoadedTheModels() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let car = try await runtime.notes.create(title: "Car maintenance", kind: .classic, markdown: "Oil change, tyres and engine repair before winter.")
    let other = try await runtime.notes.create(title: "Vehicle servicing", kind: .classic, markdown: "Book the automobile in for brakes and an engine check.")
    _ = try await runtime.notes.create(title: "Chocolate cake", kind: .classic, markdown: "Flour, cocoa, sugar and frosting.")
    guard SentenceEncoder.shared.load() else { return } // No English models on this Mac.
    // Notes are embedded just after they're saved; on a busy Mac that takes a moment.
    var related: [JSONValue] = []
    var meaning: [JSONValue] = []
    for _ in 0..<50 {
        related = result(await call(runtime, "notes.related", ["id": .string(car.id)]))?.arrayValue ?? []
        meaning = related.filter { $0["reason"] == .string("similar in meaning") }
        if meaning.contains(where: { $0["noteId"] == .string(other.id) }) { break }
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    #expect(meaning.contains { $0["noteId"] == .string(other.id) }, "\(related)")
    #expect(!meaning.contains { $0["title"] == .string("Chocolate cake") })
}

@Test(.timeLimit(.minutes(1))) func miniLimaAndLinkHabitsAreAskedForOnlyByLimaAndOnlyWhileOn() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let kept: [String: JSONValue] = ["kind": .string("miniMode"), "app": .string("com.tinyspeck.slackmacgap"), "appName": .string("Slack"),
                                     "url": .string("https://docs.example.com/a"), "mode": .string("kept")]
    let glance: [String: JSONValue] = ["kind": .string("routed"), "url": .string("https://www.nytimes.com/a"), "to": .string("glance")]
    // Off: nothing learned, nothing suggested.
    #expect(result(await call(runtime, "learning.record", kept))?["learned"] == .bool(false))
    #expect(result(await call(runtime, "learning.miniMode", ["app": .string("com.tinyspeck.slackmacgap"), "url": .string("https://x.org")])) == .null)
    _ = await call(runtime, "learning.setEnabled", ["enabled": .bool(true)])
    for _ in 0..<2 {
        #expect(result(await call(runtime, "learning.record", kept))?["learned"] == .bool(true))
        #expect(result(await call(runtime, "learning.record", glance))?["learned"] == .bool(true))
    }
    let mode = result(await call(runtime, "learning.miniMode", ["app": .string("com.tinyspeck.slackmacgap"), "url": .string("https://x.org")]))
    #expect(mode?["mode"] == .string("kept") && mode?["because"] == .string("app"))
    #expect(result(await call(runtime, "learning.route", ["url": .string("https://nytimes.com/b")]))?["to"] == .string("glance"))
    #expect(await call(runtime, "learning.route", ["url": .string("https://nytimes.com/b")], origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "learning.miniMode", ["url": .string("https://nytimes.com/b")], origin: .shortcuts).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func searchLessonsAreKeptWithLearningOffAndOnlyLimaReachesThem() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await Runtime.open(paths: paths(dir))
    let teach: [String: JSONValue] = ["kind": .string("first"), "query": .string("tax"), "target": .string("note:n1"),
                                      "title": .string("2026 taxes"), "place": .string("Notes ▸ 2026 taxes"), "source": .string("note")]
    // Learning is off, and an explicit lesson is still kept.
    #expect(runtime.learning.enabled == false)
    let taught = result(await call(runtime, "learning.teach", teach))
    #expect(taught?["lesson"]?["text"] == .string("Taught: “tax” → Notes ▸ 2026 taxes"))
    let id = try #require(taught?["lesson"]?["id"])
    // Apps connected over MCP and Shortcuts can't teach, read or forget lessons.
    for method in ["learning.teach", "learning.lessons", "learning.unteach"] {
        #expect(await call(runtime, method, teach, origin: .mcp).error?.code == .notAuthorized)
        #expect(await call(runtime, method, teach, origin: .shortcuts).error?.code == .notAuthorized)
    }
    // Kept, encrypted, across restarts.
    let reopened = try await Runtime.open(paths: paths(dir))
    #expect(result(await call(reopened, "learning.lessons"))?.arrayValue?.count == 1)
    // A second first place replaces it; Undo puts it back.
    var other = teach
    other["target"] = .string("url:https://www.irs.gov/")
    let second = result(await call(reopened, "learning.teach", other))
    let replaced = try #require(second?["replaced"])
    #expect(replaced.arrayValue?.first?["id"] == id)
    let undone = result(await call(reopened, "learning.unteach", ["id": try #require(second?["lesson"]?["id"]), "restore": replaced]))
    #expect(undone?.arrayValue?.map { $0["target"]?.stringValue } == ["note:n1"])
    // Settings forgets it through learning.forget, and the snapshot says so.
    let snapshot = result(await call(reopened, "learning.forget", ["lesson": id]))
    #expect(snapshot?["lessons"]?.arrayValue?.isEmpty == true && snapshot?["totals"]?["lessons"] == .number(0))
    #expect(await call(reopened, "learning.teach", ["query": .string("x"), "target": .string("url:javascript:1")]).error != nil)
}
