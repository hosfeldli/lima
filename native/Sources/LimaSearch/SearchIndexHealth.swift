import Foundation
import SQLite3

/// Self-repair (Lima checks itself at launch): whether the full-text tables
/// still hold exactly the documents the index knows, and rebuilding them
/// from those documents when they don't.
extension SearchIndex {
    public struct Health: Equatable, Sendable {
        /// SQLite's FTS5 integrity check passed for both tables.
        public var intact: Bool
        public var documents: Int
        /// Rows in the word table and the trigram table.
        public var wordRows: Int
        public var gramRows: Int
        public var ok: Bool { intact && wordRows == documents && gramRows == documents }
    }

    public func health() -> Health {
        withDatabase { db, documents in
            func rows(_ table: String) -> Int {
                var stmt: OpaquePointer?
                defer { sqlite3_finalize(stmt) }
                guard sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM \(table)", -1, &stmt, nil) == SQLITE_OK, sqlite3_step(stmt) == SQLITE_ROW else { return -1 }
                return Int(sqlite3_column_int64(stmt, 0))
            }
            let intact = ["docs", "grams"].allSatisfy {
                sqlite3_exec(db, "INSERT INTO \($0)(\($0)) VALUES('integrity-check')", nil, nil, nil) == SQLITE_OK
            }
            return Health(intact: intact, documents: documents.count, wordRows: rows("docs"), gramRows: rows("grams"))
        }
    }

    /// Makes both tables again from the documents the index holds.
    public func rebuildTables() {
        let all: [SearchDocument] = withDatabase { db, documents in
            sqlite3_exec(db, "DELETE FROM docs; DELETE FROM grams;", nil, nil, nil)
            return Array(documents.values)
        }
        // upsert replaces each document's rows (none are left now).
        for document in all { upsert(document) }
    }
}
