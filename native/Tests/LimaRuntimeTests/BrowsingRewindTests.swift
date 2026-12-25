import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime
@testable import LimaStorage

private func reopen(_ dir: URL) async throws -> Runtime {
    try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
}

/// A small, valid WebP header followed by `size` bytes of picture.
private func picture(_ marker: UInt8, size: Int = 2_000) -> String {
    var bytes = Data("RIFF".utf8) + Data([0, 0, 0, 0]) + Data("WEBPVP8 ".utf8)
    bytes.append(Data(repeating: marker, count: size))
    return "data:image/webp;base64,\(bytes.base64EncodedString())"
}

private func entry(_ id: String, url: String, at: Double, reason: String = "closed", thumbnail: String? = nil, group: String? = nil) -> JSONValue {
    var object: [String: JSONValue] = ["id": .string(id), "url": .string(url), "title": .string("Page \(id)"), "at": .number(at), "reason": .string(reason)]
    if let thumbnail { object["thumbnail"] = .string(thumbnail) }
    if let group { object["groupId"] = .string(group) }
    return .object(object)
}

private var now: Double { Date().timeIntervalSince1970 * 1000 }

private func thumbnailFiles(_ dir: URL) -> [URL] {
    (try? FileManager.default.contentsOfDirectory(at: dir.appendingPathComponent("rewind-thumbnails"), includingPropertiesForKeys: nil))?
        .filter { $0.pathExtension == "thumb" } ?? []
}

@Test(.timeLimit(.minutes(1))) func rewindThumbnailsAreSealedFilesThatSurviveARestart() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let shot = picture(7)
    _ = await call(runtime, "browsing.record", ["entries": .array([entry("closed-1", url: "https://example.com/a", at: now, thumbnail: shot)])])
    // The record no longer carries the picture; its own sealed file does.
    let listed = await call(runtime, "browsing.list").result?.arrayValue ?? []
    #expect(listed.count == 1 && listed[0]["thumbnail"] == nil)
    let files = thumbnailFiles(dir)
    #expect(files.map(\.lastPathComponent) == ["closed-1.thumb"])
    let raw = try Data(contentsOf: files[0])
    #expect(raw.range(of: Data("WEBP".utf8)) == nil, "the file is sealed")

    let restarted = try await reopen(dir)
    let media = await call(restarted, "browsing.media", ["items": .array([.object(["key": .string("k"), "id": .string("closed-1")])])])
    #expect(media.result?["k"]?["thumbnail"]?.stringValue == shot)
}

@Test(.timeLimit(.minutes(1))) func historyPagesShareTheirLatestPicture() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = "https://example.com/visited"
    _ = await call(runtime, "browsing.thumbnails.put", ["url": .string(url), "data": .string(picture(1))])
    _ = await call(runtime, "browsing.thumbnails.put", ["url": .string(url), "data": .string(picture(2))])
    #expect(thumbnailFiles(dir).count == 1)
    // A closed copy without its own picture uses the page's.
    _ = await call(runtime, "browsing.record", ["entries": .array([entry("closed-2", url: url, at: now)])])
    let media = await call(runtime, "browsing.media", ["items": .array([
        .object(["key": .string("visit"), "url": .string(url)]), .object(["key": .string("closed"), "id": .string("closed-2")]),
    ])])
    #expect(media.result?["visit"]?["thumbnail"]?.stringValue == picture(2))
    #expect(media.result?["closed"]?["thumbnail"]?.stringValue == picture(2))
    // Only pictures: no other files, schemes or private addresses.
    #expect(await call(runtime, "browsing.thumbnails.put", ["url": .string(url), "data": .string("data:image/png;base64,AAAA")]).error != nil)
    #expect(await call(runtime, "browsing.thumbnails.put", ["url": .string("file:///etc/hosts"), "data": .string(picture(3))]).error != nil)
    #expect(await call(runtime, "browsing.thumbnails.put", ["url": .string(url), "data": .string(picture(3))], origin: .mcp).error != nil)
}

@Test(.timeLimit(.minutes(1))) func clearingHistoryRemovesRecordsAndPictures() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let hour = 3_600_000.0
    _ = await call(runtime, "browsing.record", ["entries": .array([
        entry("old", url: "https://keep.example/old", at: now - 5 * hour, thumbnail: picture(1)),
        entry("recent", url: "https://keep.example/new", at: now - 0.5 * hour, thumbnail: picture(2)),
        entry("site", url: "https://docs.site.test/page", at: now - 5 * hour, thumbnail: picture(3)),
    ])])
    _ = await call(runtime, "browsing.thumbnails.put", ["url": .string("https://site.test/"), "data": .string(picture(4)), "at": .number(now - 5 * hour)])
    #expect(thumbnailFiles(dir).count == 4)

    _ = await call(runtime, "browsing.clearHistory", ["since": .number(now - hour)])
    #expect(Set((await call(runtime, "browsing.list").result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }) == ["old", "site"])
    _ = await call(runtime, "browsing.clearHistory", ["host": .string("site.test")])
    #expect((await call(runtime, "browsing.list").result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue } == ["old"])
    #expect(thumbnailFiles(dir).map(\.lastPathComponent) == ["old.thumb"])
    _ = await call(runtime, "browsing.clearHistory")
    #expect(await call(runtime, "browsing.list").result?.arrayValue?.isEmpty == true)
    #expect(thumbnailFiles(dir).isEmpty)
}

@Test(.timeLimit(.minutes(1))) func picturesStayWithinTheirBudgetOldestFirst() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "browsing.record", ["entries": .array((0..<5).map { index in
        entry("e\(index)", url: "https://example.com/\(index)", at: now - Double(10 - index) * 60_000, thumbnail: picture(UInt8(index), size: 10_000))
    })])
    let usage = await call(runtime, "browsing.thumbnails.configure", ["budget": .number(25_000)]).result
    #expect((usage?["bytes"]?.doubleValue ?? .infinity) <= 25_000)
    // The newest two stay; the records themselves are kept.
    #expect(Set(thumbnailFiles(dir).map(\.lastPathComponent)) == ["e3.thumb", "e4.thumb"])
    #expect(await call(runtime, "browsing.list").result?.arrayValue?.count == 5)
    // Off keeps none.
    _ = await call(runtime, "browsing.thumbnails.configure", ["budget": .number(0)])
    #expect(thumbnailFiles(dir).isEmpty)
    let restarted = try await reopen(dir)
    #expect(await call(restarted, "browsing.thumbnails.usage").result?["budget"]?.doubleValue == 0)
}

@Test(.timeLimit(.minutes(1))) func inlinePicturesFromEarlierVersionsMoveToTheirFiles() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let jpeg = "data:image/jpeg;base64," + (Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data(repeating: 3, count: 500)).base64EncodedString()
    do {
        let runtime = try await reopen(dir)
        // Every runtime warms its timeline in the background; let this one's
        // finish first, so only the next one moves the picture.
        _ = await call(runtime, "browsing.list")
        let legacy = BrowsingEntry(id: "legacy", url: "https://example.com/l", title: "Legacy", thumbnail: jpeg, at: now, reason: "closed")
        try await runtime.store.put(legacy, collection: BrowsingTimeline.collection, id: "legacy")
    }
    let runtime = try await reopen(dir)
    let media = await call(runtime, "browsing.media", ["items": .array([.object(["key": .string("k"), "id": .string("legacy")])])])
    #expect(media.result?["k"]?["thumbnail"]?.stringValue == jpeg)
    #expect(try await runtime.store.get(BrowsingEntry.self, collection: BrowsingTimeline.collection, id: "legacy")?.thumbnail == nil)
}

@Test(.timeLimit(.minutes(1))) func timelinePagesThroughTenThousandRecords() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let start = now
    for batch in stride(from: 0, to: 10_050, by: 200) {
        _ = await call(runtime, "browsing.record", ["entries": .array((batch..<min(batch + 200, 10_050)).map { index in
            entry("t\(index)", url: "https://example.com/\(index)", at: start - Double(index) * 1000)
        })])
    }
    var rows: [JSONValue] = []
    var before: Double?
    while true {
        var params: [String: JSONValue] = ["limit": .number(4000)]
        if let before { params["before"] = .number(before) }
        let page = await call(runtime, "browsing.timeline", params).result
        rows += page?["rows"]?.arrayValue ?? []
        guard page?["more"]?.boolValue == true else { break }
        before = rows.last?.arrayValue?[3].doubleValue
    }
    // The oldest 50 went, keeping 10,000.
    #expect(rows.count == 10_000)
    #expect(rows.first?.arrayValue?[0].stringValue == "t0")
    #expect(rows.last?.arrayValue?[0].stringValue == "t9999")
}

@Test(.timeLimit(.minutes(1))) func retentionIsYourChoiceAndSurvivesARestart() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let day = 86_400_000.0
    _ = await call(runtime, "browsing.record", ["entries": .array([
        entry("fresh", url: "https://example.com/fresh", at: now - day),
        entry("week-old", url: "https://example.com/week", at: now - 10 * day),
        entry("old", url: "https://example.com/old", at: now - 60 * day),
    ])])
    // Thirty days to start: the 60-day-old page is already gone.
    var ids = (await call(runtime, "browsing.list").result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
    #expect(Set(ids) == ["fresh", "week-old"])
    #expect(await call(runtime, "browsing.configure", ["retentionDays": .number(12)]).error != nil, "only the offered choices")
    let set = await call(runtime, "browsing.configure", ["retentionDays": .number(7)]).result
    #expect(set?["retentionDays"]?.doubleValue == 7)
    ids = (await call(runtime, "browsing.list").result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
    #expect(ids == ["fresh"])
    let restarted = try await reopen(dir)
    _ = await call(restarted, "browsing.record", ["entries": .array([entry("nine", url: "https://example.com/nine", at: now - 9 * day)])])
    ids = (await call(restarted, "browsing.list").result?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
    #expect(ids == ["fresh"], "seven days still applies after a restart")
}

@Test(.timeLimit(.minutes(1))) func savedSessionsOutlastRetentionUntilForgotten() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let day = 86_400_000.0
    let shot = picture(9)
    _ = await call(runtime, "browsing.record", ["entries": .array([entry("closed", url: "https://example.com/a", at: now - day, thumbnail: shot)])])
    let saved = await call(runtime, "browsing.saveSession", ["name": .string("  Trip planning "), "pages": .array([
        .object(["url": .string("https://example.com/a"), "title": .string("A"), "at": .number(now - 40 * day), "from": .string("closed")]),
        .object(["url": .string("https://example.com/b"), "title": .string("B"), "at": .number(now - 40 * day), "folder": .string("Trips")]),
        .object(["url": .string("javascript:alert(1)")]),
    ])]).result
    let group = try #require(saved?["groupId"]?.stringValue)
    #expect(await call(runtime, "browsing.saveSession", ["name": .string(" "), "pages": .array([])]).error != nil)
    // Forty days old, and still there, with its name and the closed page's picture.
    let restarted = try await reopen(dir)
    _ = await call(restarted, "browsing.configure", ["retentionDays": .number(7)])
    let rows = (await call(restarted, "browsing.timeline").result?["rows"]?.arrayValue ?? []).filter { $0.arrayValue?[4].stringValue == "saved" }
    #expect(rows.count == 2)
    #expect(rows.allSatisfy { $0.arrayValue?[5].stringValue == group && $0.arrayValue?[10].stringValue == "Trip planning" })
    let pageA = try #require(rows.first { $0.arrayValue?[1].stringValue == "https://example.com/a" }?.arrayValue?[0].stringValue)
    let media = await call(restarted, "browsing.media", ["items": .array([.object(["key": .string("k"), "id": .string(pageA)])])])
    #expect(media.result?["k"]?["thumbnail"]?.stringValue == shot)
    _ = await call(restarted, "browsing.forgetSession", ["groupId": .string(group)])
    let left = (await call(restarted, "browsing.timeline").result?["rows"]?.arrayValue ?? []).filter { $0.arrayValue?[4].stringValue == "saved" }
    #expect(left.isEmpty)
}
