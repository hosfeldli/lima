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

    /// The evaluation harness: over the synthetic sessions in
    /// browser/tests/eval, the model must score tabs a person would group
    /// above tabs they wouldn't (ROC AUC over every pair), at least as well
    /// as its floor in baseline.json. With LIMA_EVAL_RECORD=1 it also writes
    /// its scores into cleanup-model-scores.json, so the Node harness
    /// (browser/tests/learning-eval.mjs) scores Cleanup as it runs with the model.
    @Test(.timeLimit(.minutes(2))) func cleanupSessionsKeepTheirModelAUC() throws {
        guard TabSimilarity.available else { return }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("browser/tests/eval")
        let file = url.appendingPathComponent("cleanup-model-scores.json")
        guard var recorded = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any],
              var sessions = recorded["sessions"] as? [[String: Any]] else { Issue.record("cleanup-model-scores.json is unreadable"); return }
        let baseline = try JSONSerialization.jsonObject(with: Data(contentsOf: url.appendingPathComponent("baseline.json"))) as? [String: Any]
        let floor = ((baseline?["native"] as? [String: Double])?["cleanup.model.auc"] ?? 0) - ((baseline?["tolerance"] as? Double) ?? 0)
        var together: [Double] = [], apart: [Double] = []
        for (index, session) in sessions.enumerated() {
            let texts = session["texts"] as? [String] ?? [], groups = session["groups"] as? [String] ?? []
            let scores = try #require(TabSimilarity.scores(texts))
            var position = 0
            for i in 0..<texts.count {
                for j in (i + 1)..<max(i + 1, texts.count) {
                    if groups[i] != "-" && groups[i] == groups[j] { together.append(scores[position]) } else { apart.append(scores[position]) }
                    position += 1
                }
            }
            sessions[index]["scores"] = scores
        }
        // AUC: the chance a pair that belongs together outscores one that doesn't.
        var wins = 0.0
        for high in together { for low in apart { wins += high > low ? 1 : high == low ? 0.5 : 0 } }
        let auc = wins / Double(max(1, together.count * apart.count))
        print("Cleanup evaluation: the model's AUC over \(together.count) related and \(apart.count) unrelated pairs is \(String(format: "%.3f", auc))")
        #expect(auc >= floor, "AUC \(auc)")
        if ProcessInfo.processInfo.environment["LIMA_EVAL_RECORD"] == "1" {
            recorded["sessions"] = sessions
            let data = try JSONSerialization.data(withJSONObject: recorded, options: [.sortedKeys])
            try data.write(to: file)
        }
    }
}
