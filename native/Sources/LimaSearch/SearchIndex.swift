import Foundation
import SQLite3

/// What selecting a result does. The browser performs navigation actions
/// itself; everything else goes back through the runtime and the
/// authorization broker.
public struct SearchAction: Codable, Equatable, Sendable {
    public var type: String
    public var payload: [String: String]

    public init(_ type: String, _ payload: [String: String] = [:]) {
        self.type = type
        self.payload = payload
    }
}

public struct SearchDocument: Codable, Equatable, Sendable {
    public var source: String
    public var id: String
    public var title: String
    public var body: String
    public var subtitle: String
    public var timestamp: Double
    public var action: SearchAction

    public init(source: String, id: String, title: String, body: String = "", subtitle: String = "", timestamp: Double = 0, action: SearchAction) {
        self.source = source
        self.id = id
        self.title = title
        self.body = body
        self.subtitle = subtitle
        self.timestamp = timestamp
        self.action = action
    }

    var key: String { "\(source):\(id)" }

    /// The note this is, or that this activity is about.
    var noteID: String? { source == "note" ? id : action.payload["noteId"] }
}

public struct SearchResult: Codable, Equatable, Sendable {
    public var key: String
    public var source: String
    public var title: String
    public var subtitle: String
    public var score: Double
    public var learned: Double? = nil
    public var action: SearchAction

    public init(key: String, source: String, title: String, subtitle: String, score: Double, action: SearchAction) {
        self.key = key
        self.source = source
        self.title = title
        self.subtitle = subtitle
        self.score = score
        self.action = action
    }
}

/// In-memory FTS5 index. Built from decrypted records at startup and kept
/// current by service change notifications, so no plaintext index is ever
/// written to disk (spec v2 §7: indexes encrypted along with source data).
public final class SearchIndex: @unchecked Sendable {
    private let lock = NSLock()
    nonisolated(unsafe) private var db: OpaquePointer?
    private var documents: [String: SearchDocument] = [:]

    public init() {
        sqlite3_open(":memory:", &db)
        sqlite3_exec(db, "CREATE VIRTUAL TABLE docs USING fts5(key UNINDEXED, title, body, tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3')", nil, nil, nil)
        // Trigrams find words inside words ("script" in "JavaScript") and,
        // with a check afterwards, words typed with one slip ("recipie").
        // remove_diacritics for trigrams needs SQLite 3.45; macOS 14 has 3.43.
        if sqlite3_exec(db, "CREATE VIRTUAL TABLE grams USING fts5(key UNINDEXED, text, tokenize = 'trigram remove_diacritics 1')", nil, nil, nil) != SQLITE_OK {
            sqlite3_exec(db, "CREATE VIRTUAL TABLE grams USING fts5(key UNINDEXED, text, tokenize = 'trigram')", nil, nil, nil)
        }
    }

    deinit { sqlite3_close(db) }

    public var count: Int { lock.lock(); defer { lock.unlock() }; return documents.count }

    public func upsert(_ document: SearchDocument) {
        lock.lock(); defer { lock.unlock() }
        removeLocked(document.key)
        documents[document.key] = document
        var stmt: OpaquePointer?
        sqlite3_prepare_v2(db, "INSERT INTO docs (key, title, body) VALUES (?1, ?2, ?3)", -1, &stmt, nil)
        sqlite3_bind_text(stmt, 1, document.key, -1, TRANSIENT)
        sqlite3_bind_text(stmt, 2, document.title, -1, TRANSIENT)
        sqlite3_bind_text(stmt, 3, String(document.body.prefix(20_000)), -1, TRANSIENT)
        sqlite3_step(stmt)
        sqlite3_finalize(stmt)
        var grams: OpaquePointer?
        sqlite3_prepare_v2(db, "INSERT INTO grams (key, text) VALUES (?1, ?2)", -1, &grams, nil)
        sqlite3_bind_text(grams, 1, document.key, -1, TRANSIENT)
        sqlite3_bind_text(grams, 2, document.title + "\n" + String(document.body.prefix(4_000)), -1, TRANSIENT)
        sqlite3_step(grams)
        sqlite3_finalize(grams)
    }

    public func remove(source: String, id: String) {
        lock.lock(); defer { lock.unlock() }
        removeLocked("\(source):\(id)")
    }

    public func removeAll(source: String) {
        lock.lock(); defer { lock.unlock() }
        for key in documents.keys where key.hasPrefix(source + ":") { removeLocked(key) }
    }

    private func removeLocked(_ key: String) {
        guard documents.removeValue(forKey: key) != nil else { return }
        for table in ["docs", "grams"] {
            var stmt: OpaquePointer?
            sqlite3_prepare_v2(db, "DELETE FROM \(table) WHERE key = ?1", -1, &stmt, nil)
            sqlite3_bind_text(stmt, 1, key, -1, TRANSIENT)
            sqlite3_step(stmt)
            sqlite3_finalize(stmt)
        }
    }

    /// Returns (document, relevance) with relevance higher-is-better. With
    /// `notes`, other notes and activity about them are left out before the
    /// limit applies, so hidden notes never crowd out visible results.
    ///
    /// Words and their prefixes rank by BM25 (title 6× body). When that finds
    /// fewer than `limit`, trigrams add documents with the words inside other
    /// words, then documents with a word one slip away; the lists merge by
    /// reciprocal rank fusion, so a document both find comes first, and those
    /// only the fallbacks find score below every BM25 hit.
    public func query(_ text: String, sources: Set<String>? = nil, notes: Set<String>? = nil, limit: Int = 40) -> [(SearchDocument, Double)] {
        let terms = text.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
        guard !terms.isEmpty else { return [] }
        let match = terms.map { "\"\($0)\"*" }.joined(separator: " ")

        lock.lock(); defer { lock.unlock() }
        let visible: (SearchDocument) -> Bool = { document in
            guard sources?.contains(document.source) ?? true else { return false }
            if let notes, let id = document.noteID, !notes.contains(id) { return false }
            return true
        }
        let ranked = rows("SELECT key, bm25(docs, 0.0, 6.0, 1.0) FROM docs WHERE docs MATCH ?1 ORDER BY 2", match, cap: limit * 3, visible: visible)
            .map { ($0.0, -$0.1) }
        guard ranked.count < limit, terms.contains(where: { $0.count >= 3 }) else { return ranked }

        // Inside words: every term of three letters or more, as a substring.
        let long = terms.filter { $0.count >= 3 }
        let inside = rows("SELECT key, rank FROM grams WHERE grams MATCH ?1 ORDER BY rank", long.map { "\"\($0)\"" }.joined(separator: " "),
                          cap: limit * 3, visible: visible).map(\.0)
        // One slip: candidates share trigrams with a long term, then a word in
        // them has to be within one edit of it.
        var slipped: [SearchDocument] = []
        let fuzzy = long.filter { $0.count >= 4 }
        if ranked.count + inside.count < limit, !fuzzy.isEmpty {
            let grams = Set(fuzzy.flatMap { term in Array(term).windows(3).map { "\"\(String($0))\"" } })
            let candidates = rows("SELECT key, rank FROM grams WHERE grams MATCH ?1 ORDER BY rank", grams.joined(separator: " OR "), cap: 400, visible: visible).map(\.0)
            slipped = candidates.filter { document in
                let words = (document.title + " " + document.body.prefix(4_000)).lowercased()
                    .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { $0.count >= 3 }
                return fuzzy.allSatisfy { term in words.contains { word in Self.oneEdit(term, word) || Self.oneEdit(term, String(word.prefix(term.count))) } }
            }
        }
        let fused = Self.fuse([ranked.map(\.0), inside, slipped], k: 60)
        let floor = ranked.map(\.1).min() ?? 1
        let known = Dictionary(ranked.map { ($0.0.key, $0.1) }, uniquingKeysWith: { first, _ in first })
        return fused.prefix(limit * 3).map { document, score in
            // Fallback-only documents rank below every BM25 hit, in fused order.
            (document, known[document.key] ?? min(floor, 1) * 0.5 * score * 60)
        }
    }

    private func rows(_ sql: String, _ match: String, cap: Int, visible: (SearchDocument) -> Bool) -> [(SearchDocument, Double)] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_text(stmt, 1, match, -1, TRANSIENT)
        var out: [(SearchDocument, Double)] = []
        while out.count < cap, sqlite3_step(stmt) == SQLITE_ROW {
            let key = String(cString: sqlite3_column_text(stmt, 0))
            guard let document = documents[key], visible(document) else { continue }
            out.append((document, sqlite3_column_double(stmt, 1)))
        }
        return out
    }

    /// Reciprocal rank fusion of ranked lists: each document scores
    /// Σ 1 / (k + rank). Ties keep the order documents were first seen.
    static func fuse(_ lists: [[SearchDocument]], k: Double) -> [(SearchDocument, Double)] {
        var scores: [String: (SearchDocument, Double, Int)] = [:]
        var order = 0
        for list in lists {
            for (rank, document) in list.enumerated() {
                var entry = scores[document.key] ?? (document, 0, order)
                if scores[document.key] == nil { order += 1 }
                entry.1 += 1 / (k + Double(rank) + 1)
                scores[document.key] = entry
            }
        }
        return scores.values.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.2 < $1.2 }.map { ($0.0, $0.1) }
    }

    /// At most one insertion, deletion, substitution or swap of neighbours apart.
    static func oneEdit(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        let x = Array(a), y = Array(b)
        if abs(x.count - y.count) > 1 { return false }
        var i = 0
        while i < min(x.count, y.count), x[i] == y[i] { i += 1 }
        if x.count == y.count {
            if Array(x[(i + 1)...]) == Array(y[(i + 1)...]) { return true }
            return i + 1 < x.count && x[i] == y[i + 1] && x[i + 1] == y[i] && Array(x[(i + 2)...]) == Array(y[(i + 2)...])
        }
        let (long, short) = x.count > y.count ? (x, y) : (y, x)
        return Array(long[(i + 1)...]) == Array(short[i...])
    }
}

private extension Array {
    func windows(_ size: Int) -> [ArraySlice<Element>] {
        count < size ? [] : (0...(count - size)).map { self[$0..<($0 + size)] }
    }
}

private let TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
