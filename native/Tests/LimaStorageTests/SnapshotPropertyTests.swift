import Foundation
import Testing
@testable import LimaStorage

private struct Seeded: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// Random edits between snapshots, full or incremental at random: every
/// snapshot rebuilt later holds exactly the records and attachments the
/// store held when it was taken, and verifies.
@Test(.timeLimit(.minutes(1))) func everySnapshotInARandomHistoryRebuildsExactlyThatMoment() async throws {
    for seed in [UInt64(1), 7, 42] {
        var random = Seeded(state: seed)
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let key = FileKeyProvider(url: dir.appendingPathComponent("key"))
        let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: key)
        let snapshots = dir.appendingPathComponent("snapshots")
        var live: [String: String] = [:]
        var pictures: [String: Data] = [:]
        var taken: [(URL, [String: String], [String: Data])] = []
        var previous: URL?
        for day in 0..<8 {
            for _ in 0..<Int.random(in: 1...25, using: &random) {
                let id = "n\(Int.random(in: 0..<30, using: &random))"
                switch Int.random(in: 0..<10, using: &random) {
                case 0..<6:
                    let value = "v\(Int.random(in: 0..<1000, using: &random))"
                    try await store.put(value, collection: "notes", id: id); live[id] = value
                case 6..<8:
                    try await store.delete(collection: "notes", id: id); live[id] = nil
                default:
                    let picture = Data(repeating: UInt8.random(in: 0...3, using: &random), count: 64)
                    try await store.putAttachment(picture, id: "p\(id)"); pictures["p\(id)"] = picture
                }
            }
            let folder = snapshots.appendingPathComponent("lima-\(day)")
            if let base = previous, Bool.random(using: &random) {
                try await store.incrementalSnapshot(to: folder, base: base)
            } else {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try await store.snapshot(to: folder.appendingPathComponent("lima.db"))
                try FileManager.default.copyItem(at: await store.attachmentDirectory, to: folder.appendingPathComponent("blobs"))
            }
            taken.append((folder, live, pictures))
            previous = folder
        }
        for (index, (folder, records, attachments)) in taken.enumerated() {
            let rebuilt = dir.appendingPathComponent("rebuilt-\(index)")
            try SnapshotChain.materialize(folder, into: rebuilt)
            let check = try store.verify(database: rebuilt.appendingPathComponent("lima.db"), attachments: rebuilt.appendingPathComponent("blobs"))
            #expect(check.ok && check.records == records.count, "seed \(seed), snapshot \(index): \(check)")
            let reopened = try EncryptedStore(directory: rebuilt, keyProvider: key)
            let ids = Set(try await reopened.info(collection: "notes").map(\.id))
            #expect(ids == Set(records.keys), "seed \(seed), snapshot \(index)")
            for (id, value) in records { #expect(try await reopened.get(String.self, collection: "notes", id: id) == value) }
            for (id, picture) in attachments { #expect(try await reopened.attachment(id: id) == picture) }
        }
    }
}
