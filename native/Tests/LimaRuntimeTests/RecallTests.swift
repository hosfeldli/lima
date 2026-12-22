import AppKit
import LimaAuthorization
import Foundation
import LimaLearning
import LimaProtocol
import Testing
@testable import LimaRuntime
@testable import LimaStorage

/// Remember what you read: the encrypted index, retention, exclusions and
/// meaning vectors (Recall.swift).
private func openStore(gate: RecallGate = RecallGate { true }, embedder: RecallEmbedder = SentenceRecallEmbedder()) throws -> (RecallStore, EncryptedStore, URL) {
    _ = TestEnvironment.base
    let dir = TestEnvironment.freshDirectory()
    let key = FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!))
    let store = try EncryptedStore(directory: dir, keyProvider: key)
    return (RecallStore(store: store, embedder: embedder, gate: gate), store, dir)
}

private let postgres = """
Postgres VACUUM explained

PostgreSQL never overwrites a row in place. An UPDATE writes a new version of the row and marks the old one dead, and a DELETE only marks it. \
Those dead tuples stay in the table until VACUUM reclaims their space, which is why tables that change a lot slowly bloat.

Autovacuum runs in the background and decides when a table needs cleaning from the number of dead tuples. You can tune its thresholds per table, \
and VACUUM FULL rewrites the whole table to give space back to the operating system, at the cost of an exclusive lock.
"""

private let pasta = """
Weeknight tomato pasta

Simmer crushed tomatoes with garlic, olive oil and a pinch of chilli for twenty minutes while the water boils. Cook the spaghetti until just \
tender, keep a cup of the starchy water, and toss everything together with basil and parmesan. It feeds four and takes half an hour.
"""

private var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

/// A fixed embedder: one axis per topic word, so meaning works without the Mac's models.
private struct TopicEmbedder: RecallEmbedder {
    static let topics = [["postgres", "vacuum", "tuples", "database", "table", "rows", "cleanup", "bloat"], ["pasta", "tomato", "spaghetti", "recipe", "dinner", "cook"]]
    func vector(_ text: String) -> [Float]? {
        let lower = text.lowercased()
        var out = Self.topics.map { words in Float(words.filter { lower.contains($0) }.count) }
        let norm = out.reduce(0) { $0 + $1 * $1 }.squareRoot()
        guard norm > 0 else { return nil }
        out = out.map { $0 / norm }
        return out
    }
    func embed(_ text: String, title: String) -> [Float]? { vector(title + " " + text) }
    func embedQuery(_ query: String) -> [Float]? { vector(query) }
}

@Test func recallKeepsNothingUntilYouTurnItOn() async throws {
    let (recall, store, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    #expect(try await recall.loadSettings().read == false)
    #expect(try await recall.index(url: "https://example.com/vacuum", title: "Vacuum", text: postgres, container: nil) == false)
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 0)
    #expect(try await recall.keepPrint(url: "https://example.com/vacuum", paragraphs: [RecallParagraph(h: "abcd1234", t: "x")]) == false)
    #expect(try await recall.enqueueImages(url: "https://example.com/vacuum", title: "", images: [("a.png", Data([1]))]) == 0)
}

@Test func recallFindsPagesByWordsAndKeepsThemSealed() async throws {
    let (recall, store, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(read: true))
    #expect(try await recall.index(url: "https://blog.example.com/postgres-vacuum#intro", title: "Postgres VACUUM explained", text: postgres, container: nil))
    #expect(try await recall.index(url: "https://food.example.org/pasta", title: "Weeknight tomato pasta", text: pasta, container: nil))
    let hits = try await recall.search("autovacuum thresholds")
    #expect(hits.first?.url == "https://blog.example.com/postgres-vacuum")
    #expect(hits.first?.match == "words")
    #expect(hits.first?.snippet.localizedCaseInsensitiveContains("autovacuum") == true)
    #expect(hits.first?.passage.isEmpty == false)
    // The text is sealed: no plain copy anywhere in the store's files.
    for file in try FileManager.default.subpathsOfDirectory(atPath: dir.path) {
        let data = (try? Data(contentsOf: dir.appendingPathComponent(file))) ?? Data()
        #expect(data.range(of: Data("dead tuples".utf8)) == nil, "\(file) holds plain text")
    }
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 2)
    // What you read can be read back for unloaded tabs (LimaReadIndex.textFor).
    #expect(try await recall.text(for: "https://blog.example.com/postgres-vacuum")?.text.hasPrefix("Postgres VACUUM") == true)
}

@Test func recallFindsByMeaningWithFillerWordsAndDates() async throws {
    let (recall, _, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(read: true))
    let lastMonth = nowMs - 35 * 86_400_000
    try await recall.index(url: "https://blog.example.com/vacuum", title: "Postgres VACUUM explained", text: postgres, container: nil, at: lastMonth)
    try await recall.index(url: "https://food.example.org/pasta", title: "Weeknight tomato pasta", text: pasta, container: nil)
    // No page has the word "cleanup"; meaning finds it.
    let hits = try await recall.search("that article about database cleanup")
    #expect(hits.first?.url == "https://blog.example.com/vacuum")
    #expect(hits.first?.match == "meaning")
    #expect(!(hits.contains { $0.url.contains("pasta") }))
    // Dates narrow: read last month, not this week.
    let since = nowMs - 60 * 86_400_000, until = nowMs - 20 * 86_400_000
    #expect(try await recall.search("postgres", since: since, until: until).map(\.url) == ["https://blog.example.com/vacuum"])
    #expect(try await recall.search("postgres", since: nowMs - 7 * 86_400_000, until: nowMs + 1).isEmpty)
    // A date alone lists what you read then, newest first.
    #expect(try await recall.search("", since: nowMs - 86_400_000, until: nowMs + 1).map(\.url) == ["https://food.example.org/pasta"])
}

@Test func recallStoresAPassageVectorPerChunk() async throws {
    let encoder = SentenceEncoder.shared
    let (recall, store, dir) = try openStore()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(read: true))
    let long = Array(repeating: postgres, count: 6).joined(separator: "\n")
    try await recall.index(url: "https://example.com/long", title: "Postgres VACUUM explained", text: long, container: nil)
    let page = try #require(try await store.get(RecallPage.self, collection: RecallStore.pagesCollection, id: RecallText.id("https://example.com/long")))
    #expect(page.chunks.count > 1 && page.chunks.count <= RecallText.maximumChunks)
    #expect(page.chunks.allSatisfy { $0.length <= RecallText.chunkLength })
    guard encoder.load() else { return } // No NaturalLanguage models on this Mac: words only.
    #expect(page.chunks.allSatisfy { $0.vector != nil && ($0.scale ?? 0) > 0 })
    // Quantized vectors still point the same way as the passage's own.
    let first = page.chunks[0]
    let passage = (page.text as NSString).substring(with: NSRange(location: first.offset, length: first.length))
    let exact = try #require(encoder.embed(passage, title: page.title))
    let ints = first.vector!.map { Float(Int8(bitPattern: $0)) * first.scale! }
    let cosine = zip(exact, ints).reduce(0) { $0 + $1.0 * $1.1 } / (exact.reduce(0) { $0 + $1 * $1 }.squareRoot() * ints.reduce(0) { $0 + $1 * $1 }.squareRoot())
    #expect(cosine > 0.99)
    // And the Mac's own models find the page by meaning.
    try await recall.index(url: "https://food.example.org/pasta", title: "Weeknight tomato pasta", text: pasta, container: nil)
    let hits = try await recall.search("that article about reclaiming disk space in sql")
    #expect(hits.map(\.url) == ["https://example.com/long"])
}

@Test func recallForgetsAfterTheDaysYouChose() async throws {
    let (recall, store, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(read: true, changes: true, tabPast: true, retentionDays: 30, rewindDays: 7))
    try await recall.index(url: "https://example.com/a", title: "A", text: postgres, container: nil)
    try await recall.keepPrint(url: "https://example.com/a", paragraphs: [RecallParagraph(h: "0a1b2c3d", t: "Postgres VACUUM explained")])
    try await recall.keepPast(url: "https://example.com/a", title: "A", packed: Data("snapshots".utf8).base64EncodedString())
    await recall.setClock { Date().addingTimeInterval(8 * 86_400) }
    try await recall.prune(force: true)
    // A week on: closed tabs' pasts follow Rewind (7 days); pages stay.
    #expect(try await store.count(collection: RecallStore.pastsCollection) == 0)
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 1)
    await recall.setClock { Date().addingTimeInterval(31 * 86_400) }
    try await recall.prune(force: true)
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 0)
    #expect(try await store.count(collection: RecallStore.printsCollection) == 0)
    #expect(try await recall.search("postgres").isEmpty)
    // Only 30, 90 or 365 days.
    #expect(try await recall.configure(RecallSettings(read: true, retentionDays: 12)).retentionDays == 90)
}

@Test func recallNeverKeepsExcludedSitesAndForgetsOnRequest() async throws {
    let (recall, store, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(read: true))
    try await recall.index(url: "https://news.example.com/a", title: "A", text: postgres, container: nil)
    try await recall.index(url: "https://other.org/b", title: "B", text: pasta, container: nil)
    #expect(try await recall.search("postgres").count == 1)
    // Excluding a site forgets what was kept from it, and refuses more.
    _ = try await recall.configure(RecallSettings(read: true, excludedSites: ["https://www.example.com/whatever"]))
    #expect(try await recall.loadSettings().excludedSites == ["example.com"])
    #expect(try await recall.search("postgres").isEmpty)
    #expect(try await recall.index(url: "https://deep.news.example.com/c", title: "C", text: postgres, container: nil) == false)
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 1)
    // Per site, then everything.
    try await recall.forget(site: "other.org")
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 0)
    try await recall.index(url: "https://third.net/d", title: "D", text: pasta, container: nil)
    try await recall.forgetAll()
    #expect(try await store.count(collection: RecallStore.pagesCollection) == 0)
    #expect(try await recall.search("pasta").isEmpty)
}

@Test func recallMethodsAreOnlyForLimasOwnWindows() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let on = await call(runtime, "recall.configure", ["settings": .object(["read": .bool(true)])])
    #expect(on.result?["read"]?.boolValue == true)
    let kept = await call(runtime, "recall.index", ["url": .string("https://example.com/a"), "title": .string("A"), "text": .string(postgres)])
    #expect(kept.result?["kept"]?.boolValue == true)
    for origin in [ActionOrigin.mcp, .shortcuts] {
        let refused = await call(runtime, "recall.search", ["query": .string("postgres")], origin: origin)
        #expect(refused.error?.code == .notAuthorized)
    }
    let found = await call(runtime, "recall.search", ["query": .string("vacuum")])
    #expect(found.result?.arrayValue?.first?["url"]?.stringValue == "https://example.com/a")
    let text = await call(runtime, "recall.text", ["url": .string("https://example.com/a#top")])
    #expect(text.result?["text"]?.stringValue?.contains("dead tuples") == true)
}

@Test func recallChunksAtSentenceEndsAndCleansQueries() {
    let text = Array(repeating: "One sentence about tables and rows. ", count: 60).joined()
    let ranges = RecallText.chunks(text)
    #expect(ranges.count > 2)
    for range in ranges {
        #expect(range.length <= RecallText.chunkLength)
        let piece = (text as NSString).substring(with: range)
        #expect(piece.hasPrefix("One sentence"))
    }
    #expect(RecallText.queryWords("that article about Postgres vacuum") == ["postgres", "vacuum"])
    // The passage is the sentence with the word, on its own line.
    #expect(RecallText.passage("It blocks writes until it finishes.\nThe visibility map lets VACUUM skip pages. More here.", words: ["visibility"])
            == "The visibility map lets VACUUM skip pages. More here.")
    #expect(RecallText.normalize("https://Example.com/a?b=1#c") == "https://example.com/a?b=1")
    #expect(RecallText.normalize("file:///etc/passwd") == nil)
    #expect(RecallText.normalize("https://user:pw@example.com/") == nil)
    #expect(RecallText.site("https://www.Example.com/x") == "example.com")
    #expect(RecallText.onSite("a.b.example.com", "example.com") && !RecallText.onSite("notexample.com", "example.com"))
}

@Test func recallKeepsFingerprintsOnlyForWatchedPages() async throws {
    let (recall, _, dir) = try openStore(embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(changes: true))
    let paragraphs = [RecallParagraph(h: "a1b2c3d4", t: String(repeating: "x", count: 200)), RecallParagraph(h: "not hex!", t: "dropped")]
    #expect(try await recall.keepPrint(url: "https://example.com/news", paragraphs: paragraphs))
    let print = try #require(try await recall.fingerprint(for: "https://example.com/news#later"))
    #expect(print.paragraphs.count == 1 && print.paragraphs[0].t.count == 80)
}

/// A PNG of `text`, drawn large, for Vision to read.
private func picture(of text: String) -> Data {
    let size = NSSize(width: 900, height: 220)
    let image = NSImage(size: size)
    image.lockFocus()
    NSColor.white.setFill()
    NSRect(origin: .zero, size: size).fill()
    (text as NSString).draw(at: NSPoint(x: 30, y: 80), withAttributes: [.font: NSFont.systemFont(ofSize: 64, weight: .bold), .foregroundColor: NSColor.black])
    image.unlockFocus()
    let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
    return rep.representation(using: .png, properties: [:])!
}

// Since macOS 27 Vision compiles its models on first use (about a minute on
// an M1, once per macOS), here and in the helper (`VisionCache`).
@Test(.timeLimit(.minutes(5))) func recallReadsTextInPicturesOnlyWhenTheGateIsOpenAndTheBrowserAllows() async throws {
    // Build machines may have no text models; there's nothing to read then.
    guard !((try? CaptureService.recognizeInProcess(png: picture(of: "QUARTERLY MANGO"))) ?? []).isEmpty else { return }
    _ = await VisionCache.shared.warm()
    final class Switch: @unchecked Sendable { var open = false }
    let gate = Switch()
    let (recall, _, dir) = try openStore(gate: RecallGate { gate.open }, embedder: TopicEmbedder())
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await recall.configure(RecallSettings(images: true))
    await recall.setImagePace(spacing: 0, perHour: 60, gateWait: 0.2)
    let queued = try await recall.enqueueImages(url: "https://example.com/slides", title: "Slides", images: [("https://example.com/s1.png", picture(of: "QUARTERLY MANGO"))])
    #expect(queued == 1)
    // Busy (closed gate): nothing is read yet.
    try await Task.sleep(for: .milliseconds(400))
    #expect(await recall.queued == 1)
    gate.open = true
    // The Mac's own gate is open, but the browser's LimaBackground hasn't said
    // the Mac is idle on power yet: still nothing.
    try await Task.sleep(for: .milliseconds(400))
    #expect(await recall.queued == 1)
    await recall.allowImages(true)
    for _ in 0..<200 where await recall.imagesRead == 0 { try await Task.sleep(for: .milliseconds(100)) }
    #expect(await recall.imagesRead == 1)
    let hits = try await recall.search("mango")
    #expect(hits.first?.url == "https://example.com/slides")
    #expect(hits.first?.image == true)
    // The same picture isn't read twice.
    #expect(try await recall.enqueueImages(url: "https://example.com/slides", title: "Slides", images: [("https://example.com/s1.png", picture(of: "X"))]) == 0)
}
