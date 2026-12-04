import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime

/// One shared model: these run one at a time so loading and releasing it can't race.
@Suite(.serialized) struct TabSimilarityTests {
    @Test func tabsAboutOneThingScoreHigherThanUnrelatedOnes() throws {
        guard TabSimilarity.available else { return }
        let texts = ["MacBook Pro. Apple", "Apple AirPods Pro. Amazon", "Best browser? r/MacOS. Reddit",
                     "Why I switched browsers", "Soup. Smitten Kitchen", "Bread recipe. King Arthur Baking"]
        let scores = try #require(TabSimilarity.scores(texts))
        #expect(scores.count == texts.count * (texts.count - 1) / 2)
        func score(_ i: Int, _ j: Int) -> Double { scores[i * texts.count - i * (i + 1) / 2 + (j - i - 1)] }
        #expect(score(0, 1) > score(0, 2))
        #expect(score(2, 3) > score(2, 4))
        #expect(score(4, 5) > score(3, 4))
        #expect(scores.allSatisfy { $0 >= -1.001 && $0 <= 1.001 })
    }

    @Test(.timeLimit(.minutes(1))) func onlyTheBrowserComparesTabs() async throws {
        let (runtime, dir) = try await openRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let params: [String: JSONValue] = ["texts": .array([.string("A page"), .string("Another page")])]
        #expect(await call(runtime, "tabs.similarity", params, origin: .mcp).error != nil)
        let result = await call(runtime, "tabs.similarity", params).result
        #expect(result?["scores"]?.arrayValue?.count == (TabSimilarity.available ? 1 : 0))
        let many = JSONValue.array(Array(repeating: .string("x"), count: TabSimilarity.limit + 1))
        #expect(await call(runtime, "tabs.similarity", ["texts": many]).error != nil)
    }

    @Test func theLanguageModelIsLetGoWhenCleanupIsDone() {
        TabSimilarity.release()
        #expect(!TabSimilarity.isLoaded)
        guard TabSimilarity.scores(["Swift concurrency guide", "Rust async book"]) != nil else { return }
        #expect(TabSimilarity.isLoaded)
        TabSimilarity.release()
        #expect(!TabSimilarity.isLoaded)
    }
}
