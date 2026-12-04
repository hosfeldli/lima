import Foundation
import LimaLearning

/// Parsed intent for one input (spec v2 §3.2). Prefixes are optional; the
/// router never sends a query to the web or a model unless the user picks
/// that row or uses an explicit prefix.
public struct SearchIntent: Codable, Equatable, Sendable {
    public enum Mode: String, Codable, Sendable { case everything, web, tools }
    public var mode: Mode
    public var query: String
    public var looksLikeURL: Bool

    public static func parse(_ raw: String, mode explicit: Mode? = nil) -> SearchIntent {
        var text = raw.trimmingCharacters(in: .whitespaces)
        var mode = explicit ?? .everything
        let prefixes: [(String, Mode)] = [("web:", .web), (">", .tools)]
        if explicit == nil {
            for (prefix, prefixMode) in prefixes where text.lowercased().hasPrefix(prefix) {
                mode = prefixMode
                text = String(text.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                break
            }
        }
        let lower = text.lowercased()
        let url = !text.contains(" ") && (lower.hasPrefix("http://") || lower.hasPrefix("https://")
            || lower.range(of: #"^[a-z0-9-]+(\.[a-z0-9-]+)+(/\S*)?$"#, options: .regularExpression) != nil)
        return SearchIntent(mode: mode, query: text, looksLikeURL: url)
    }
}

public struct SearchResponse: Codable, Equatable, Sendable {
    public var intent: SearchIntent
    public var results: [SearchResult]
    public var elapsedMs: Double
    public var learning: [String: Double]? = nil
}

/// Federated search over the in-memory index plus synthesized action rows.
/// Ranking combines text relevance, source weight, recency and learned
/// selection counts (spec v1 §3.3).
public actor SearchService {
    public nonisolated let index: SearchIndex
    private var selections: [String: Int]
    private let sourceWeights: [String: Double] = [
        "tool": 1.6, "app": 1.5, "note": 1.3, "conversation": 1.0, "report": 1.1, "context": 0.7, "tab": 1.4
    ]
    private var excludedSources: Set<String> = []
    /// On-device learning (Settings → Privacy). When set, what you choose
    /// is learned there, with decay, and counts only while it's on; the
    /// plain selection counts below are for a SearchService on its own.
    private var learning: LearningEngine?

    public init(index: SearchIndex = SearchIndex(), selections: [String: Int] = [:]) {
        self.index = index
        self.selections = selections
    }

    public func setExcludedSources(_ sources: Set<String>) { excludedSources = sources }
    public func setLearning(_ engine: LearningEngine?) { learning = engine }

    private func learnedBoost(_ words: String, _ key: String) -> Double {
        if let learning { return learning.searchBoost(words: words, key: key) }
        return log1p(Double(selections["\(words)\u{1F}\(key)"] ?? 0)) * 6
    }

    public func search(_ raw: String, mode: SearchIntent.Mode? = nil, limit: Int = 30, source: String? = nil, notes: Set<String>? = nil) -> SearchResponse {
        let start = Date()
        let intent = SearchIntent.parse(raw, mode: mode)
        var results: [SearchResult] = []
        let now = Date().timeIntervalSince1970 * 1000
        let words = Self.learningQuery(intent.query)

        if intent.mode == .everything || intent.mode == .tools {
            let sources: Set<String>? = intent.mode == .tools ? ["tool"] : source.map { [$0] }
            for (document, relevance, match) in index.queryMatches(intent.query, sources: sources, notes: notes, limit: limit) where !excludedSources.contains(document.source) {
                let ageDays = document.timestamp > 0 ? max(0, (now - document.timestamp) / 86_400_000) : 30
                let recency = 1 / (1 + ageDays / 14)
                let learned = learnedBoost(words, document.key)
                let score = relevance * (sourceWeights[document.source] ?? 1) + recency * 2 + learned
                let subtitle = document.source == "note" ? Self.excerpt(document.body, matching: intent.query) ?? document.subtitle : document.subtitle
                var result = SearchResult(key: document.key, source: document.source, title: document.title,
                                          subtitle: subtitle, score: score, action: document.action)
                if learned > 0 { result.learned = learned }
                result.matched = match
                results.append(result)
            }
            // Exact title prefix beats fuzzy body hits (e.g. typing an app name).
            let lower = intent.query.lowercased()
            for index in results.indices where results[index].title.lowercased().hasPrefix(lower) { results[index].score += 8 }
            results.sort { $0.score > $1.score }
            results = Array(results.prefix(limit))
        }

        guard !intent.query.isEmpty else { return SearchResponse(intent: intent, results: results, elapsedMs: 0) }

        // Synthesized rows. Their position reflects intent, but they never run
        // until chosen.
        if intent.looksLikeURL {
            let url = intent.query.contains("://") ? intent.query : "https://\(intent.query)"
            results.insert(SearchResult(key: "navigate:\(url)", source: "web", title: "Open \(intent.query)", subtitle: url, score: 100, action: SearchAction("navigate", ["url": url])), at: 0)
        }
        let web = SearchResult(key: "websearch", source: "web", title: "Search the web for “\(intent.query)”", subtitle: "Default search engine",
                               score: 0, action: SearchAction("webSearch", ["query": intent.query]))
        switch intent.mode {
        case .web: results.insert(web, at: 0)
        case .everything:
            results.append(web)
        case .tools: break
        }
        let localLearning: [String: Double]
        if let learning {
            localLearning = learning.searchBoosts(words: words, prefix: "local:")
        } else {
            let prefix = "\(words)\u{1F}local:"
            localLearning = Dictionary(uniqueKeysWithValues: selections.compactMap { key, value -> (String, Double)? in
                guard key.hasPrefix(prefix) else { return nil }
                return (String(key.dropFirst(prefix.count)), log1p(Double(value)) * 6)
            })
        }
        return SearchResponse(intent: intent, results: results, elapsedMs: Date().timeIntervalSince(start) * 1000,
                              learning: localLearning.isEmpty ? nil : localLearning)
    }

    /// Count selections for the same query words. Old, unqualified counts
    /// stay readable during migration but cannot influence unrelated queries.
    public func recordSelection(_ key: String, query: String, title: String = "") -> [String: Int] {
        let words = Self.learningQuery(SearchIntent.parse(query).query)
        if let learning {
            learning.chooseResult(query: words, key: key, title: title)
            return selections
        }
        guard !words.isEmpty, key.count <= 512 else { return selections }
        let bucket = "\(words)\u{1F}\(key)"
        if selections[bucket] == nil, selections.count >= 10_000 {
            if let first = selections.min(by: { $0.value < $1.value })?.key {
                selections.removeValue(forKey: first)
            }
        }
        selections[bucket] = min(selections[bucket, default: 0], 999) + 1
        return selections
    }

    private static func learningQuery(_ text: String) -> String {
        String(text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: " ").prefix(256))
    }

    private static func excerpt(_ body: String, matching query: String) -> String? {
        let text = body.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let words = query.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        let match = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive])
            ?? words.lazy.compactMap { text.range(of: $0, options: [.caseInsensitive, .diacriticInsensitive]) }.first
        guard let match else { return nil }
        let start = text.index(match.lowerBound, offsetBy: -35, limitedBy: text.startIndex) ?? text.startIndex
        let end = text.index(start, offsetBy: 140, limitedBy: text.endIndex) ?? text.endIndex
        return (start == text.startIndex ? "" : "…") + String(text[start..<end]) + (end == text.endIndex ? "" : "…")
    }

    public func resetLearning() { selections = [:] }
}
