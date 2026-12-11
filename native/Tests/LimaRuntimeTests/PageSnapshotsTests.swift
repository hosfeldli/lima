import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime
@testable import LimaStorage

// Instant restore's page snapshots (G8): encrypted, browser-only, capped.

@Test(.timeLimit(.minutes(1))) func pageSnapshotsAreEncryptedAndOnlyForTheBrowser() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let secret = "<p>snapshot-\(UUID().uuidString)</p>"
    let put = await call(runtime, "snapshots.put", ["key": .string("snap-abc"), "url": .string("https://example.com/a"), "html": .string(secret)])
    #expect(put.ok)
    let got = await call(runtime, "snapshots.get", ["key": .string("snap-abc")])
    #expect(got.result?["html"]?.stringValue == secret)
    #expect(got.result?["url"]?.stringValue == "https://example.com/a")
    // Nothing on disk holds the page.
    for file in FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)?.compactMap({ $0 as? URL }) ?? [] {
        if let data = try? Data(contentsOf: file) { #expect(data.range(of: Data(secret.utf8)) == nil, "\(file.lastPathComponent)") }
    }
    // A connected app can't read or write them.
    for method in ["snapshots.get", "snapshots.put", "snapshots.delete", "snapshots.prune"] {
        #expect(await call(runtime, method, ["key": .string("snap-abc"), "url": .string("u"), "html": .string("x")], origin: .mcp).error != nil)
    }
    // Keys the browser didn't make, and oversized pages, are refused.
    #expect(await call(runtime, "snapshots.get", ["key": .string("page-prefs")]).error != nil)
    let big = String(repeating: "x", count: PageSnapshots.sizeLimit + 1)
    #expect(await call(runtime, "snapshots.put", ["key": .string("snap-big"), "url": .string("u"), "html": .string(big)]).error != nil)
    // Pruning keeps only open tabs' snapshots.
    _ = await call(runtime, "snapshots.put", ["key": .string("snap-gone"), "url": .string("u"), "html": .string("x")])
    #expect(await call(runtime, "snapshots.prune", ["keep": .array([.string("snap-abc")])]).result == .number(1))
    #expect(await call(runtime, "snapshots.get", ["key": .string("snap-gone")]).result == .null)
    _ = await call(runtime, "snapshots.delete", ["key": .string("snap-abc")])
    #expect(try await runtime.store.count(collection: PageSnapshots.collection) == 0)
}

@Test(.timeLimit(.minutes(1))) func pageSnapshotsKeepOnlyTheMostRecent() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let snapshots = PageSnapshots(store: runtime.store)
    for index in 0..<(PageSnapshots.limit + 3) {
        try await snapshots.put("snap-\(index)", .init(url: "https://example.com/\(index)", html: "<p>\(index)</p>", savedAt: Double(index)))
    }
    #expect(try await runtime.store.count(collection: PageSnapshots.collection) == PageSnapshots.limit)
    #expect(try await snapshots.get("snap-\(PageSnapshots.limit + 2)") != nil)
}
