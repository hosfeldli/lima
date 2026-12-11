import Foundation
import LimaProtocol
import LimaStorage

/// Instant restore (roadmap G8): a still picture of a page, made of its own
/// HTML with styles and images inlined, kept when its tab unloads so the tab
/// shows it at once when you come back while the page loads again. Opt-in
/// (Settings → Browsing), never from private windows or sensitive
/// containers (the browser decides), encrypted like the rest of your data,
/// at most 2 MB each and the 80 most recent. The browser sends only keys it
/// made for a tab (`snap-…`); nothing else can read them.
struct PageSnapshots: Sendable {
    static let collection = "page-snapshots"
    static let limit = 80
    static let sizeLimit = 2_000_000

    struct Snapshot: Codable, Sendable, Equatable {
        var url: String
        var html: String
        var savedAt: Double
    }

    let store: EncryptedStore

    static func check(_ key: String) throws {
        guard key.hasPrefix("snap-"), (6...80).contains(key.utf8.count),
              key.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" }) else {
            throw BridgeError(.badRequest, "That snapshot key isn't valid.")
        }
    }

    /// Saves one; past the limit, the oldest go.
    func put(_ key: String, _ snapshot: Snapshot) async throws {
        try Self.check(key)
        guard snapshot.html.utf8.count <= Self.sizeLimit else { throw BridgeError(.badRequest, "That snapshot is too large.") }
        try await store.put(snapshot, collection: Self.collection, id: key)
        guard try await store.count(collection: Self.collection) > Self.limit else { return }
        let oldest = try await store.info(collection: Self.collection).filter { $0.id != key }.sorted { $0.updatedAt < $1.updatedAt }
        for info in oldest.prefix(oldest.count + 1 - Self.limit) { try await store.delete(collection: Self.collection, id: info.id) }
    }

    func get(_ key: String) async throws -> Snapshot? {
        try Self.check(key)
        return try await store.get(Snapshot.self, collection: Self.collection, id: key)
    }

    func delete(_ key: String) async throws {
        try Self.check(key)
        try await store.delete(collection: Self.collection, id: key)
    }

    /// Keeps only `keep` (the tabs still open); returns how many went.
    func prune(keep: Set<String>) async throws -> Int {
        var removed = 0
        for info in try await store.info(collection: Self.collection) where !keep.contains(info.id) {
            try await store.delete(collection: Self.collection, id: info.id)
            removed += 1
        }
        return removed
    }
}

extension Runtime {
    func registerPageSnapshots() {
        let snapshots = PageSnapshots(store: store)
        @Sendable func browserOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only the browser keeps page snapshots.") }
        }
        register("snapshots.put") { params, context in
            try browserOnly(context)
            try await snapshots.put(try params.string("key"), .init(url: try params.string("url"), html: try params.string("html"),
                                                                    savedAt: Date().timeIntervalSince1970 * 1000))
            return .null
        }
        register("snapshots.get") { params, context in
            try browserOnly(context)
            guard let snapshot = try await snapshots.get(try params.string("key")) else { return .null }
            return .object(["url": .string(snapshot.url), "html": .string(snapshot.html), "savedAt": .number(snapshot.savedAt)])
        }
        register("snapshots.delete") { params, context in
            try browserOnly(context)
            try await snapshots.delete(try params.string("key"))
            return .null
        }
        register("snapshots.prune") { params, context in
            try browserOnly(context)
            let keep = Set((params?["keep"]?.arrayValue ?? []).compactMap(\.stringValue))
            return .number(Double(try await snapshots.prune(keep: keep)))
        }
    }
}
