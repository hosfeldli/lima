import Foundation
import Testing
import LimaLearning
@testable import LimaSearch

// MARK: The evaluation harness: hybrid note search
//
// Scores SearchIndex over the synthetic Notebook in
// browser/tests/eval/search-notes.json by nDCG@8, and fails when a score
// drops below its floor in browser/tests/eval/baseline.json ("native").
// LIMA_EVAL_TUNE=1 also sweeps the fusion weights and prints the best.

struct SearchCorpus: Decodable {
    struct Note: Decodable { let id: String; let title: String; let body: String }
    struct Query: Decodable { let q: String; let kind: String; let relevant: [String: Int] }
    let notes: [Note]
    let queries: [Query]
}

struct EvalBaseline: Decodable {
    let tolerance: Double
    let native: [String: Double]
}

/// The repository's browser/tests/eval folder.
func evalFolder(_ file: String = #filePath) -> URL {
    URL(fileURLWithPath: file).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("browser/tests/eval")
}

func loadEval<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(contentsOf: evalFolder().appendingPathComponent(name)))
}

/// nDCG@k of ranked ids against graded relevance.
func ndcg(_ ranked: [String], _ relevant: [String: Int], k: Int = 8) -> Double {
    func dcg(_ grades: [Int]) -> Double {
        grades.enumerated().reduce(0) { $0 + (pow(2, Double($1.element)) - 1) / log2(Double($1.offset) + 2) }
    }
    let ideal = dcg(Array(relevant.values.sorted(by: >).prefix(k)))
    return ideal > 0 ? dcg(ranked.prefix(k).map { relevant[$0] ?? 0 }) / ideal : 1
}

private func index(_ corpus: SearchCorpus, encoder: SentenceEncoder?) -> SearchIndex {
    let index = SearchIndex()
    index.semantic = encoder
    for note in corpus.notes {
        index.upsert(SearchDocument(source: "note", id: note.id, title: note.title, body: note.body, action: SearchAction("openNote", ["id": note.id])))
    }
    if encoder != nil { index.warmSemantic(budget: 10) }
    return index
}

/// Mean nDCG@8 of the queries of each kind, and of all of them.
private func scores(_ index: SearchIndex, _ corpus: SearchCorpus) -> [String: Double] {
    var byKind: [String: [Double]] = [:]
    for query in corpus.queries {
        let ranked = index.query(query.q, limit: 8).map(\.0.id)
        // Noise: results that have nothing to do with the query, out of 8.
        byKind["noise", default: []].append(Double(ranked.prefix(8).filter { query.relevant[$0] == nil }.count) / 8)
        if query.kind == "none" { byKind["noise.none", default: []].append(Double(ranked.count) / 8); continue }
        let score = ndcg(ranked, query.relevant)
        byKind[query.kind, default: []].append(score)
        byKind["all", default: []].append(score)
    }
    return byKind.mapValues { $0.reduce(0, +) / Double($0.count) }
}

@Suite(.serialized) struct SearchEvaluation {
    @Test(.timeLimit(.minutes(2))) func hybridSearchKeepsItsRelevanceScores() throws {
        let corpus = try loadEval("search-notes.json", as: SearchCorpus.self)
        let baseline = try loadEval("baseline.json", as: EvalBaseline.self)
        let floor = { (key: String) in (baseline.native[key] ?? 0) - baseline.tolerance }

        // Words alone (the model not loaded, or not on this Mac).
        let words = scores(index(corpus, encoder: nil), corpus)
        print("Search evaluation, words alone: \(words.sorted { $0.key < $1.key }.map { "\($0.key) \(String(format: "%.3f", $0.value))" }.joined(separator: ", "))")
        for kind in ["words", "inside", "slip"] {
            #expect(words[kind, default: 0] >= floor("search.\(kind).ndcg@8"), "\(kind): \(words[kind, default: 0])")
        }

        let encoder = SentenceEncoder()
        guard encoder.load() else { return } // No English sentence model on this Mac.
        defer { encoder.release() }
        let hybrid = index(corpus, encoder: encoder)
        let both = scores(hybrid, corpus)
        print("Search evaluation, hybrid: \(both.sorted { $0.key < $1.key }.map { "\($0.key) \(String(format: "%.3f", $0.value))" }.joined(separator: ", "))")
        #expect(both["all", default: 0] >= floor("search.hybrid.ndcg@8"), "hybrid: \(both["all", default: 0])")
        #expect(both["meaning", default: 0] >= floor("search.meaning.ndcg@8"), "meaning: \(both["meaning", default: 0])")
        // Queries about nothing in the Notebook find nothing, meaning or not.
        #expect(both["noise.none", default: 0] <= (baseline.native["search.none.noise.max"] ?? 1) + baseline.tolerance, "noise: \(both["noise.none", default: 0])")
        // Meaning never costs the word queries anything.
        for kind in ["words", "inside", "slip"] {
            #expect(both[kind, default: 0] >= words[kind, default: 0] - 0.02, "\(kind): \(both[kind, default: 0]) vs \(words[kind, default: 0])")
        }

        if ProcessInfo.processInfo.environment["LIMA_EVAL_TUNE"] == "1" {
            var rows: [(SearchIndex.Fusion, Double, Double, Double)] = []
            for k in [10.0, 30, 60, 100] {
                for agreement in [1.0, 1.15, 1.3] {
                    for meaningFloor: Float in [0.2, 0.22, 0.25, 0.3, 0.35] {
                        hybrid.fusion = SearchIndex.Fusion(k: k, agreement: agreement, meaningFloor: meaningFloor)
                        let result = scores(hybrid, corpus)
                        rows.append((hybrid.fusion, result["all", default: 0], result["meaning", default: 0], result["noise.none", default: 0]))
                    }
                }
            }
            // Unrelated results cost as much as relevance gains.
            for (fusion, all, meaning, noise) in rows.sorted(by: { $0.1 - $0.3 > $1.1 - $1.3 }).prefix(10) {
                print("  nDCG \(String(format: "%.3f", all)) (meaning \(String(format: "%.3f", meaning)), noise \(String(format: "%.3f", noise)))  k \(fusion.k), agreement \(fusion.agreement), floor \(fusion.meaningFloor)")
            }
            hybrid.fusion = .standard
        }
    }
}
