import Foundation
import Testing
@testable import LimaLearning

// MARK: The evaluation harness: learned placements
//
// Replays the filing histories in browser/tests/eval/placement-sessions.json
// through the placement model and scores what Cleanup would do with the
// probe tabs: how often a placement is right (precision), how many of the
// tabs a person would file it files (coverage), and how often it files a tab
// that should have been left to the rules. Fails below the floors in
// browser/tests/eval/baseline.json ("native"). LIMA_EVAL_TUNE=1 also sweeps
// the evidence and confidence thresholds.

private struct PlacementCorpus: Decodable {
    struct Session: Decodable {
        let name: String
        let days: Double
        /// [url, title, folder] or [url, title, folder, wrong folder].
        let filed: [[String]]
        let probes: [[String?]]
    }
    let folders: [String: String]
    let sessions: [Session]
}

private struct Baseline: Decodable {
    let tolerance: Double
    let native: [String: Double]
}

private func evalFile(_ name: String, _ file: String = #filePath) -> URL {
    URL(fileURLWithPath: file).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("browser/tests/eval/\(name)")
}

private final class EvalClock: @unchecked Sendable {
    private let lock = NSLock()
    private var time = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { time } }
    func advance(days: Double) { lock.withLock { time = time.addingTimeInterval(days * 86_400) } }
}

private struct PlacementScore {
    var made = 0, right = 0, wanted = 0, wrongWhenNone = 0, none = 0
    var mistakes: [String] = []
    var precision: Double { made > 0 ? Double(right) / Double(made) : 1 }
    var coverage: Double { wanted > 0 ? Double(right) / Double(wanted) : 1 }
    var falseRate: Double { none > 0 ? Double(wrongWhenNone) / Double(none) : 0 }
}

private func score(_ corpus: PlacementCorpus, evidence: Double = LearningEngine.placementEvidence,
                   confidence: Double = LearningEngine.placementConfidence) -> PlacementScore {
    var total = PlacementScore()
    for session in corpus.sessions {
        let clock = EvalClock()
        let engine = LearningEngine(clock: { clock.now })
        engine.setEnabled(true)
        for filing in session.filed {
            engine.fileTab(url: filing[0], title: filing[1], folder: filing[2], folderName: corpus.folders[filing[2]] ?? filing[2],
                           wrong: filing.count > 3 ? filing[3] : nil)
            clock.advance(days: session.days)
        }
        for probe in session.probes {
            let features = Features.tab(url: probe[0] ?? "", title: probe[1] ?? "")
            let placed = engine.predict(.placement, features, allowed: Set(corpus.folders.keys), evidence: evidence, confidence: confidence)
            if let want = probe[2] {
                if let placed, placed.label != want { total.mistakes.append("\(probe[1] ?? "") → \(placed.label), not \(want)") }
                total.wanted += 1
                if let placed { total.made += 1; if placed.label == want { total.right += 1 } }
            } else {
                total.none += 1
                if placed != nil { total.made += 1; total.wrongWhenNone += 1; total.mistakes.append("\(probe[1] ?? "") → \(placed!.label)") }
            }
        }
    }
    return total
}

@Test func learnedPlacementsKeepTheirAccuracy() throws {
    let corpus = try JSONDecoder().decode(PlacementCorpus.self, from: Data(contentsOf: evalFile("placement-sessions.json")))
    let baseline = try JSONDecoder().decode(Baseline.self, from: Data(contentsOf: evalFile("baseline.json")))
    let result = score(corpus)
    print("Placement evaluation: precision \(String(format: "%.3f", result.precision)), coverage \(String(format: "%.3f", result.coverage)), filed when it shouldn't \(String(format: "%.3f", result.falseRate)) (\(result.made) placements); mistakes: \(result.mistakes.joined(separator: "; "))")
    #expect(result.precision >= (baseline.native["placement.precision"] ?? 0) - baseline.tolerance)
    #expect(result.coverage >= (baseline.native["placement.coverage"] ?? 0) - baseline.tolerance)
    // Never destructive and never presumptuous: at most this share of tabs
    // that belong nowhere get filed.
    #expect(result.falseRate <= (baseline.native["placement.falseRate.max"] ?? 1) + baseline.tolerance)

    if ProcessInfo.processInfo.environment["LIMA_EVAL_TUNE"] == "1" {
        var rows: [(Double, Double, PlacementScore)] = []
        for evidence in [0.6, 0.75, 0.9, 1.05, 1.2] {
            for confidence in [0.45, 0.5, 0.55, 0.6, 0.65, 0.7] { rows.append((evidence, confidence, score(corpus, evidence: evidence, confidence: confidence))) }
        }
        // Precision first (a wrong filing costs more than a missed one), then coverage.
        for (evidence, confidence, row) in rows.sorted(by: { ($0.2.precision - $0.2.falseRate, $0.2.coverage) > ($1.2.precision - $1.2.falseRate, $1.2.coverage) }).prefix(8) {
            print("  evidence \(evidence), confidence \(confidence): precision \(String(format: "%.3f", row.precision)), coverage \(String(format: "%.3f", row.coverage)), false \(String(format: "%.3f", row.falseRate))")
        }
    }
}
