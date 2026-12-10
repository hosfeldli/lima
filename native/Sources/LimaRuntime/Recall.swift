import Accelerate
import CoreGraphics
import CryptoKit
import Foundation
import IOKit.ps
import LimaLearning
import LimaProtocol
import LimaStorage
import SQLite3

/// "Remember what you read" (Settings → Privacy, every part off until you
/// turn it on). The browser decides what you read and sends the page's
/// readable text; this keeps it sealed in the encrypted store and finds it
/// again by words and by meaning. Never from private windows, the vault,
/// containers you excluded, or sign-in, banking and health pages (the
/// browser refuses those before anything is sent). See
/// docs/architecture/recall.md.
///
/// - Pages (`recallPages`): the readable text (32,000 characters at most),
///   up to 12 passages with a sealed meaning vector each (int8), the times
///   you read it, and the text found in its pictures.
/// - Fingerprints (`recallPrints`): a short hash and the first words of each
///   paragraph of pages on sites you watch for changes.
/// - Tab pasts (`recallPasts`): a closed tab's snapshots, kept while
///   Browsing Rewind keeps closed pages.
///
/// The search index is built in memory when Search asks and let go after
/// two minutes unused; nothing plain is written to disk. No timers run while
/// nothing is queued.
struct RecallSettings: Codable, Equatable, Sendable {
    var read = false
    var changes = false
    var images = false
    var tabPast = false
    var retentionDays = 90
    var rewindDays = 30
    var excludedSites: [String] = []

    static let retentionChoices = [30, 90, 365]

    init(read: Bool = false, changes: Bool = false, images: Bool = false, tabPast: Bool = false, retentionDays: Int = 90, rewindDays: Int = 30,
         excludedSites: [String] = []) {
        self.read = read; self.changes = changes; self.images = images; self.tabPast = tabPast
        self.retentionDays = retentionDays; self.rewindDays = rewindDays; self.excludedSites = excludedSites
    }

    /// Anything left out keeps its default (off).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        read = try c.decodeIfPresent(Bool.self, forKey: .read) ?? false
        changes = try c.decodeIfPresent(Bool.self, forKey: .changes) ?? false
        images = try c.decodeIfPresent(Bool.self, forKey: .images) ?? false
        tabPast = try c.decodeIfPresent(Bool.self, forKey: .tabPast) ?? false
        retentionDays = try c.decodeIfPresent(Int.self, forKey: .retentionDays) ?? 90
        rewindDays = try c.decodeIfPresent(Int.self, forKey: .rewindDays) ?? 30
        excludedSites = try c.decodeIfPresent([String].self, forKey: .excludedSites) ?? []
    }

    func cleaned() -> RecallSettings {
        var copy = self
        if !Self.retentionChoices.contains(copy.retentionDays) { copy.retentionDays = 90 }
        copy.rewindDays = min(max(copy.rewindDays, 1), 365)
        copy.excludedSites = Array(Set(copy.excludedSites.compactMap(RecallText.site))).sorted().prefix(500).map { $0 }
        return copy
    }
}

struct RecallChunk: Codable, Equatable, Sendable {
    /// UTF-16 range in the page's text.
    var offset: Int
    var length: Int
    /// The passage's meaning, quantized to int8 (× `scale`).
    var vector: Data?
    var scale: Float?
}

struct RecallImage: Codable, Equatable, Sendable {
    var src: String
    var text: String
    var at: Double
}

struct RecallPage: Codable, Equatable, Sendable {
    var id: String
    var url: String
    var title: String
    var host: String
    var firstAt: Double
    var lastAt: Double
    /// When you read it (the last 20 times).
    var reads: [Double]
    var text: String
    var chunks: [RecallChunk]
    var images: [RecallImage]
    var container: Int?
}

struct RecallParagraph: Codable, Equatable, Sendable {
    var h: String
    var t: String
}

struct RecallPrint: Codable, Equatable, Sendable {
    var url: String
    var at: Double
    var paragraphs: [RecallParagraph]
}

struct RecallPast: Codable, Equatable, Sendable {
    var url: String
    var title: String
    var at: Double
    /// The browser's gzipped snapshots (base64), opaque here.
    var packed: String
}

/// One found page.
struct RecallHit: Codable, Equatable, Sendable {
    var id: String
    var url: String
    var title: String
    var host: String
    var at: Double
    var score: Double
    /// "words" or "meaning".
    var match: String
    var snippet: String
    /// A short piece of the page's own text, for scrolling to it.
    var passage: String
    /// Found in a picture's text.
    var image: Bool
}

/// Pure text helpers, tested on their own.
enum RecallText {
    static let maximumText = 32_000
    static let chunkLength = 600
    static let maximumChunks = 12
    /// Words that say what you're looking for, not what it was about.
    static let filler: Set<String> = ["a", "an", "the", "that", "this", "those", "these", "article", "articles", "page", "pages", "post", "blog",
                                      "about", "on", "of", "from", "for", "in", "i", "me", "my", "read", "reading", "saw", "seen", "was", "were",
                                      "which", "what", "where", "with", "thing", "something", "some", "one", "piece", "story", "site", "website",
                                      "and", "or", "to", "it", "is", "explaining", "explained", "explains", "how"]

    /// The page's address without its fragment, as Recall keys it.
    static func normalize(_ raw: String) -> String? {
        guard var parts = URLComponents(string: raw), let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              parts.user == nil, parts.password == nil, let host = parts.host, !host.isEmpty, raw.count <= 4096 else { return nil }
        parts.fragment = nil
        parts.host = host.lowercased()
        return parts.string
    }

    static func id(_ url: String) -> String {
        SHA256.hash(data: Data(url.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    /// The site a host or address belongs to, without www.
    static func site(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return nil }
        let host = URLComponents(string: trimmed.contains("://") ? trimmed : "https://\(trimmed)")?.host ?? trimmed
        let clean = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        // A name without a dot (localhost, an intranet host) is a site too.
        return clean.range(of: #"^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$"#, options: .regularExpression) != nil && !clean.contains("..") ? clean : nil
    }

    static func onSite(_ host: String, _ site: String) -> Bool {
        let clean = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        return clean == site || clean.hasSuffix("." + site)
    }

    /// Passages of about `chunkLength` characters, at paragraph or sentence
    /// ends, as UTF-16 ranges of `text`.
    static func chunks(_ text: String) -> [NSRange] {
        let string = text as NSString
        var out: [NSRange] = []
        var start = 0
        let total = string.length
        while start < total, out.count < maximumChunks {
            // Skip leading whitespace.
            while start < total, let scalar = UnicodeScalar(string.character(at: start)), CharacterSet.whitespacesAndNewlines.contains(scalar) { start += 1 }
            guard start < total else { break }
            var end = min(start + chunkLength, total)
            if end < total {
                let window = NSRange(location: start + chunkLength / 2, length: end - start - chunkLength / 2)
                let paragraph = string.range(of: "\n", options: .backwards, range: window)
                let sentence = string.range(of: ". ", options: .backwards, range: window)
                if paragraph.location != NSNotFound { end = paragraph.location + 1 }
                else if sentence.location != NSNotFound { end = sentence.location + 2 }
                else {
                    let space = string.range(of: " ", options: .backwards, range: window)
                    if space.location != NSNotFound { end = space.location + 1 }
                }
            }
            out.append(NSRange(location: start, length: end - start))
            start = end
        }
        return out
    }

    /// The words of a query that carry its subject.
    static func queryWords(_ query: String) -> [String] {
        query.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty && !filler.contains($0) }
    }

    static func quantize(_ vector: [Float]) -> (Data, Float) {
        let peak = vector.map(abs).max() ?? 0
        guard peak > 0 else { return (Data(count: vector.count), 0) }
        let scale = peak / 127
        let bytes = vector.map { Int8(max(-127, min(127, ($0 / scale).rounded()))) }
        return (bytes.withUnsafeBufferPointer { Data(buffer: $0) }, scale)
    }

    /// The sentence of `text` around the first of `words` (or its start),
    /// at most 140 characters, as it is on the page.
    static func passage(_ text: String, words: [String]) -> String {
        let string = text as NSString
        var hit = NSRange(location: NSNotFound, length: 0)
        for word in words where word.count >= 3 {
            hit = string.range(of: word, options: [.caseInsensitive, .diacriticInsensitive])
            if hit.location != NSNotFound { break }
        }
        let anchor = hit.location == NSNotFound ? 0 : hit.location
        // The start of its sentence: after the last ". " or line break before it.
        let head = NSRange(location: 0, length: anchor)
        let sentence = string.range(of: ". ", options: .backwards, range: head)
        let line = string.range(of: "\n", options: .backwards, range: head)
        var start = max(sentence.location == NSNotFound ? 0 : sentence.location + 2, line.location == NSNotFound ? 0 : line.location + 1)
        if anchor - start > 100 { start = anchor - 40 }
        // To the end of its line, at most 140 characters.
        let tail = NSRange(location: start, length: string.length - start)
        let end = string.range(of: "\n", range: tail)
        let length = min(140, (end.location == NSNotFound ? string.length : end.location) - start)
        return string.substring(with: NSRange(location: start, length: max(0, length))).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Makes meaning vectors. The Mac's NaturalLanguage models by default; tests
/// may give their own.
protocol RecallEmbedder: Sendable {
    func embed(_ text: String, title: String) -> [Float]?
    func embedQuery(_ query: String) -> [Float]?
}

struct SentenceRecallEmbedder: RecallEmbedder {
    func embed(_ text: String, title: String) -> [Float]? { SentenceEncoder.shared.embed(text, title: title) }
    func embedQuery(_ query: String) -> [Float]? { SentenceEncoder.shared.embedQuery(query) }
}

/// When reading text in pictures may run: on mains power, outside Low Power
/// Mode, with the Mac's thermals calm and no input for 20 seconds.
/// `LIMA_RECALL_GATE=open` (test profiles) opens it.
struct RecallGate: Sendable {
    var ready: @Sendable () -> Bool

    static let system = RecallGate {
        if ProcessInfo.processInfo.environment["LIMA_RECALL_GATE"] == "open" { return true }
        let info = ProcessInfo.processInfo
        guard !info.isLowPowerModeEnabled, [.nominal, .fair].contains(info.thermalState) else { return false }
        if PowerState.currentSource() == kIOPSBatteryPowerValue { return false }
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        return idle >= 20
    }
}

actor RecallStore {
    static let pagesCollection = "recallPages"
    static let printsCollection = "recallPrints"
    static let pastsCollection = "recallPasts"
    static let settingsKey = "recall.settings"
    static let maximumPages = 3_000
    static let maximumImagesPerPage = 24
    static let maximumQueue = 48
    static let maximumImageBytes = 3_000_000
    static let maximumPast = 4_000_000
    /// A passage must be at least this alike to be found by meaning, and
    /// within `meaningSpread` of the best page found by meaning. Measured
    /// with the Mac's models: a page about the query scores 0.24–0.38,
    /// unrelated pages below 0.22 and mostly near 0.
    static let meaningFloor: Float = 0.2
    static let meaningSpread: Float = 0.12
    static let releaseAfter: TimeInterval = 120

    let store: EncryptedStore
    let embedder: RecallEmbedder
    let gate: RecallGate
    /// Seconds between two pictures read, and at most this many an hour.
    var imageSpacing: TimeInterval = 3
    var imagesPerHour = 60
    /// How long the worker waits before asking the gate again.
    var gateWait: TimeInterval = 15
    /// The clock retention is measured by (tests move it).
    var now: @Sendable () -> Date = { Date() }
    private(set) var settings = RecallSettings()
    private var settingsLoaded = false

    // The in-memory index, while Search uses it.
    private var db: OpaquePointer?
    private var meta: [String: RecallPage] = [:]
    private var rowids: [String: Int64] = [:]
    private var byRow: [Int64: String] = [:]
    private var nextRow: Int64 = 1
    /// Every passage's vector, for meaning: (page, chunk, int8 bytes, scale).
    private var vectors: [(page: String, chunk: Int, bytes: Data, scale: Float)] = []
    private var lastUse = Date.distantPast
    private var releaseScheduled = false
    private var lastPrune = Date.distantPast

    // Pictures waiting to be read.
    struct QueuedImage: Sendable { var url: String; var title: String; var src: String; var data: Data }
    private var queue: [QueuedImage] = []
    /// LimaBackground in the browser allows reading while the Mac is idle
    /// on power, and takes it back at a key press (`recall.images.allow`).
    /// `LIMA_RECALL_GATE=open` (tests) doesn't wait for it.
    private(set) var browserAllows = ProcessInfo.processInfo.environment["LIMA_RECALL_GATE"] == "open"

    func allowImages(_ allowed: Bool) {
        browserAllows = allowed || ProcessInfo.processInfo.environment["LIMA_RECALL_GATE"] == "open"
    }
    private var working = false
    private var recent: [Date] = []
    private(set) var imagesRead = 0

    func setClock(_ clock: @escaping @Sendable () -> Date) { now = clock }
    func setImagePace(spacing: TimeInterval, perHour: Int, gateWait: TimeInterval = 15) { imageSpacing = spacing; imagesPerHour = perHour; self.gateWait = gateWait }

    init(store: EncryptedStore, embedder: RecallEmbedder = SentenceRecallEmbedder(), gate: RecallGate = .system) {
        self.store = store
        self.embedder = embedder
        self.gate = gate
    }

    // MARK: Settings

    func loadSettings() async throws -> RecallSettings {
        if !settingsLoaded {
            if let raw = try await store.meta(Self.settingsKey), let decoded = try? JSONDecoder().decode(RecallSettings.self, from: Data(raw.utf8)) {
                settings = decoded.cleaned()
            }
            settingsLoaded = true
        }
        return settings
    }

    func configure(_ next: RecallSettings) async throws -> RecallSettings {
        let before = Set(try await loadSettings().excludedSites)
        settings = next.cleaned()
        try await store.setMeta(Self.settingsKey, String(decoding: try JSONEncoder().encode(settings), as: UTF8.self))
        if !settings.images { queue.removeAll() }
        // Sites you exclude now are forgotten now.
        for site in settings.excludedSites where !before.contains(site) { try await forget(site: site) }
        try await prune(force: true)
        return settings
    }

    // MARK: Pages

    /// Keeps a page you read. Refused while "Remember pages I read" is off
    /// or for a site you excluded.
    @discardableResult
    func index(url raw: String, title rawTitle: String, text rawText: String, container: Int?, at: Double = Date().timeIntervalSince1970 * 1000) async throws -> Bool {
        let settings = try await loadSettings()
        guard settings.read, let url = RecallText.normalize(raw), let host = URLComponents(string: url)?.host else { return false }
        guard !settings.excludedSites.contains(where: { RecallText.onSite(host, $0) }) else { return false }
        let text = String(rawText.replacingOccurrences(of: "\r", with: "").prefix(RecallText.maximumText))
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 40 else { return false }
        let title = String(rawTitle.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
        let id = RecallText.id(url)
        var page = try await store.get(RecallPage.self, collection: Self.pagesCollection, id: id)
            ?? RecallPage(id: id, url: url, title: title, host: host, firstAt: at, lastAt: at, reads: [], text: "", chunks: [], images: [], container: container)
        page.title = title.isEmpty ? page.title : title
        page.lastAt = max(page.lastAt, at)
        if page.reads.last.map({ at - $0 > 30 * 60_000 }) ?? true { page.reads = Array((page.reads + [at]).suffix(20)) }
        page.container = container
        if page.text != text {
            page.text = text
            page.chunks = RecallText.chunks(text).map { range in
                let passage = (text as NSString).substring(with: range)
                guard let vector = embedder.embed(passage, title: page.title) else { return RecallChunk(offset: range.location, length: range.length) }
                let (bytes, scale) = RecallText.quantize(vector)
                return RecallChunk(offset: range.location, length: range.length, vector: bytes, scale: scale)
            }
        }
        try await store.put(page, collection: Self.pagesCollection, id: id)
        if db != nil { insertLoaded(page) }
        try await prune(force: false)
        return true
    }

    /// What Recall kept of a page: its text and when you last read it.
    func text(for raw: String) async throws -> RecallPage? {
        guard let url = RecallText.normalize(raw) else { return nil }
        return try await store.get(RecallPage.self, collection: Self.pagesCollection, id: RecallText.id(url))
    }

    func forget(url raw: String) async throws {
        guard let url = RecallText.normalize(raw) else { return }
        let id = RecallText.id(url)
        for collection in [Self.pagesCollection, Self.printsCollection, Self.pastsCollection] { try await store.delete(collection: collection, id: id) }
        removeLoaded(id)
    }

    func forget(site raw: String) async throws {
        guard let site = RecallText.site(raw) else { return }
        for page in try await store.allReadable(RecallPage.self, collection: Self.pagesCollection).values where RecallText.onSite(page.host, site) {
            try await store.delete(collection: Self.pagesCollection, id: page.id)
            removeLoaded(page.id)
        }
        for print in try await store.allReadable(RecallPrint.self, collection: Self.printsCollection).values {
            if let host = URLComponents(string: print.url)?.host, RecallText.onSite(host, site) {
                try await store.delete(collection: Self.printsCollection, id: RecallText.id(print.url))
            }
        }
        for past in try await store.allReadable(RecallPast.self, collection: Self.pastsCollection).values {
            if let host = URLComponents(string: past.url)?.host, RecallText.onSite(host, site) {
                try await store.delete(collection: Self.pastsCollection, id: RecallText.id(past.url))
            }
        }
        queue.removeAll { URLComponents(string: $0.url)?.host.map { RecallText.onSite($0, site) } ?? true }
    }

    /// Everything Recall kept, at once.
    func forgetAll() async throws {
        for collection in [Self.pagesCollection, Self.printsCollection, Self.pastsCollection] {
            for record in try await store.info(collection: collection) { try await store.delete(collection: collection, id: record.id) }
        }
        queue.removeAll()
        imagesRead = 0
        releaseIndex()
    }

    /// Pages kept since `since` (ms), for Clear History's time ranges.
    func forget(since: Double) async throws {
        for page in try await store.allReadable(RecallPage.self, collection: Self.pagesCollection).values where page.lastAt >= since {
            try await store.delete(collection: Self.pagesCollection, id: page.id)
            removeLoaded(page.id)
        }
    }

    func status() async throws -> JSONValue {
        let settings = try await loadSettings()
        let pages = try await store.allReadable(RecallPage.self, collection: Self.pagesCollection).values
        return .object([
            "settings": try JSONValue.from(settings),
            "pages": .number(Double(pages.count)),
            "images": .number(Double(pages.reduce(0) { $0 + $1.images.count })),
            // Passages with a meaning vector (none when the Mac has no models).
            "passages": .number(Double(pages.reduce(0) { $0 + $1.chunks.filter { $0.vector != nil }.count })),
            "prints": .number(Double(try await store.count(collection: Self.printsCollection))),
            "pasts": .number(Double(try await store.count(collection: Self.pastsCollection))),
            "queued": .number(Double(queue.count)),
            "oldest": pages.map(\.firstAt).min().map(JSONValue.number) ?? .null,
        ])
    }

    /// Each site Recall kept pages from, most pages first.
    func sites() async throws -> [JSONValue] {
        var counts: [String: (Int, Double)] = [:]
        for page in try await store.allReadable(RecallPage.self, collection: Self.pagesCollection).values {
            let site = RecallText.site(page.host) ?? page.host
            let current = counts[site] ?? (0, 0)
            counts[site] = (current.0 + 1, max(current.1, page.lastAt))
        }
        return counts.sorted { $0.value.0 != $1.value.0 ? $0.value.0 > $1.value.0 : $0.key < $1.key }.prefix(300)
            .map { .object(["site": .string($0.key), "pages": .number(Double($0.value.0)), "lastAt": .number($0.value.1)]) }
    }

    /// Older than you chose, and the oldest past 3,000 pages, go. Closed
    /// tabs' pasts follow Browsing Rewind's days.
    func prune(force: Bool) async throws {
        guard force || Date().timeIntervalSince(lastPrune) > 3_600 else { return }
        lastPrune = Date()
        let settings = try await loadSettings()
        let now = self.now()
        let infos = try await store.info(collection: Self.pagesCollection).sorted { $0.updatedAt > $1.updatedAt }
        for (index, info) in infos.enumerated()
        where index >= Self.maximumPages || now.timeIntervalSince(info.updatedAt) > Double(settings.retentionDays) * 86_400 {
            try await store.delete(collection: Self.pagesCollection, id: info.id)
            removeLoaded(info.id)
        }
        for info in try await store.info(collection: Self.printsCollection) where now.timeIntervalSince(info.updatedAt) > Double(settings.retentionDays) * 86_400 {
            try await store.delete(collection: Self.printsCollection, id: info.id)
        }
        let pasts = try await store.info(collection: Self.pastsCollection).sorted { $0.updatedAt > $1.updatedAt }
        for (index, info) in pasts.enumerated() where index >= 300 || now.timeIntervalSince(info.updatedAt) > Double(settings.rewindDays) * 86_400 {
            try await store.delete(collection: Self.pastsCollection, id: info.id)
        }
    }

    // MARK: Fingerprints (what changed since your last visit)

    func fingerprint(for raw: String) async throws -> RecallPrint? {
        guard let url = RecallText.normalize(raw) else { return nil }
        return try await store.get(RecallPrint.self, collection: Self.printsCollection, id: RecallText.id(url))
    }

    @discardableResult
    func keepPrint(url raw: String, paragraphs: [RecallParagraph]) async throws -> Bool {
        let settings = try await loadSettings()
        guard settings.changes, let url = RecallText.normalize(raw), let host = URLComponents(string: url)?.host,
              !settings.excludedSites.contains(where: { RecallText.onSite(host, $0) }) else { return false }
        let clean = paragraphs.prefix(800).compactMap { paragraph -> RecallParagraph? in
            guard paragraph.h.range(of: #"^[0-9a-f]{4,16}$"#, options: .regularExpression) != nil else { return nil }
            return RecallParagraph(h: paragraph.h, t: String(paragraph.t.prefix(80)))
        }
        try await store.put(RecallPrint(url: url, at: Date().timeIntervalSince1970 * 1000, paragraphs: clean), collection: Self.printsCollection, id: RecallText.id(url))
        return true
    }

    // MARK: Closed tabs' pasts

    @discardableResult
    func keepPast(url raw: String, title: String, packed: String) async throws -> Bool {
        let settings = try await loadSettings()
        guard settings.tabPast, let url = RecallText.normalize(raw), packed.count <= Self.maximumPast,
              Data(base64Encoded: packed) != nil else { return false }
        try await store.put(RecallPast(url: url, title: String(title.prefix(300)), at: Date().timeIntervalSince1970 * 1000, packed: packed),
                            collection: Self.pastsCollection, id: RecallText.id(url))
        return true
    }

    func past(for raw: String) async throws -> RecallPast? {
        guard let url = RecallText.normalize(raw) else { return nil }
        return try await store.get(RecallPast.self, collection: Self.pastsCollection, id: RecallText.id(url))
    }

    // MARK: Text in pictures

    /// Queues pictures from a page you read, to be read when the Mac is idle
    /// on power. Returns how many were queued.
    func enqueueImages(url raw: String, title: String, images: [(src: String, data: Data)]) async throws -> Int {
        let settings = try await loadSettings()
        guard settings.images, let url = RecallText.normalize(raw), let host = URLComponents(string: url)?.host,
              !settings.excludedSites.contains(where: { RecallText.onSite(host, $0) }) else { return 0 }
        let known = Set((try await store.get(RecallPage.self, collection: Self.pagesCollection, id: RecallText.id(url)))?.images.map(\.src) ?? [])
        var added = 0
        for image in images.prefix(8) where image.data.count <= Self.maximumImageBytes && !image.data.isEmpty && !known.contains(image.src)
            && !queue.contains(where: { $0.url == url && $0.src == image.src }) {
            queue.append(QueuedImage(url: url, title: title, src: String(image.src.prefix(2048)), data: image.data))
            added += 1
        }
        if queue.count > Self.maximumQueue { queue.removeFirst(queue.count - Self.maximumQueue) }
        if added > 0 { startWorking() }
        return added
    }

    var queued: Int { queue.count }

    private func startWorking() {
        guard !working else { return }
        working = true
        Task { await self.work() }
    }

    /// Reads queued pictures one at a time while the gate is open, spaced
    /// and capped per hour; waits (15 s at a time) while it's closed. Stops
    /// when the queue is empty.
    private func work() async {
        defer { working = false }
        while !queue.isEmpty {
            recent.removeAll { Date().timeIntervalSince($0) > 3_600 }
            guard browserAllows, gate.ready(), recent.count < imagesPerHour else {
                try? await Task.sleep(for: .seconds(gateWait))
                continue
            }
            let next = queue.removeFirst()
            recent.append(Date())
            let data = next.data
            let lines: [OCRLine] = (try? await Isolated.ocr(data)) ?? []  // in the sandboxed helper (E13)
            let text = lines.filter { $0.confidence >= 0.3 }.map(\.text).joined(separator: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if text.count >= 4 { try? await keepImageText(url: next.url, title: next.title, src: next.src, text: String(text.prefix(4_000))) }
            if !queue.isEmpty { try? await Task.sleep(for: .seconds(imageSpacing)) }
        }
    }

    func keepImageText(url: String, title: String, src: String, text: String) async throws {
        guard try await loadSettings().images, let host = URLComponents(string: url)?.host else { return }
        let id = RecallText.id(url)
        let now = Date().timeIntervalSince1970 * 1000
        var page = try await store.get(RecallPage.self, collection: Self.pagesCollection, id: id)
            ?? RecallPage(id: id, url: url, title: title, host: host, firstAt: now, lastAt: now, reads: [now], text: "", chunks: [], images: [], container: nil)
        page.images.removeAll { $0.src == src }
        page.images = Array((page.images + [RecallImage(src: src, text: text, at: now)]).suffix(Self.maximumImagesPerPage))
        try await store.put(page, collection: Self.pagesCollection, id: id)
        imagesRead += 1
        if db != nil { insertLoaded(page) }
    }

    // MARK: Search

    /// Pages you read that match `query` by words (BM25 over title, text and
    /// pictures' text) or by meaning (the best of each page's passages),
    /// merged by reciprocal rank fusion; read between `since` and `until`
    /// (ms) when given.
    func search(_ query: String, since: Double? = nil, until: Double? = nil, limit: Int = 12) async throws -> [RecallHit] {
        try await prune(force: false)
        try await ensureLoaded()
        let words = RecallText.queryWords(query)
        let inRange: @Sendable (RecallPage) -> Bool = { page in
            guard since != nil || until != nil else { return true }
            let times = page.reads.isEmpty ? [page.lastAt] : page.reads
            return times.contains { ($0 >= (since ?? -.infinity)) && ($0 < (until ?? .infinity)) }
        }
        // Words: all of them first; any of them when that finds too few.
        var lexical: [(id: String, snippet: String, image: Bool)] = []
        if !words.isEmpty {
            let all = words.map { "\"\($0)\"*" }.joined(separator: " ")
            lexical = ftsRows(all, cap: limit * 4)
            if lexical.count < limit, words.count > 1 {
                let any = words.map { "\"\($0)\"*" }.joined(separator: " OR ")
                for row in ftsRows(any, cap: limit * 4) where !lexical.contains(where: { $0.id == row.id }) { lexical.append(row) }
            }
        } else if since != nil || until != nil {
            // "what I read yesterday": newest first.
            lexical = meta.values.filter(inRange).sorted { $0.lastAt > $1.lastAt }.prefix(limit).map { ($0.id, String($0.text.prefix(160)), false) }
        }
        lexical = lexical.filter { meta[$0.id].map(inRange) ?? false }
        // Meaning: each page's best passage.
        var meaning: [(id: String, chunk: Int, score: Float)] = []
        let subject = words.joined(separator: " ")
        if subject.count >= 3, let q = embedder.embedQuery(subject), !vectors.isEmpty {
            var best: [String: (Int, Float)] = [:]
            var scratch = [Float](repeating: 0, count: q.count)
            for entry in vectors where entry.bytes.count == q.count && entry.scale > 0 {
                entry.bytes.withUnsafeBytes { raw in
                    let ints = raw.bindMemory(to: Int8.self)
                    vDSP_vflt8(ints.baseAddress!, 1, &scratch, 1, vDSP_Length(q.count))
                }
                var dot: Float = 0
                vDSP_dotpr(q, 1, scratch, 1, &dot, vDSP_Length(q.count))
                let score = dot * entry.scale
                if score >= Self.meaningFloor, score > (best[entry.page]?.1 ?? -1) { best[entry.page] = (entry.chunk, score) }
            }
            meaning = best.filter { meta[$0.key].map(inRange) ?? false }.map { ($0.key, $0.value.0, $0.value.1) }.sorted { $0.score > $1.score }
            if let top = meaning.first?.score { meaning = meaning.filter { $0.score >= top - Self.meaningSpread } }
        }
        // Reciprocal rank fusion (k = 60); word matches keep the lead.
        var scores: [String: Double] = [:]
        for (rank, row) in lexical.enumerated() { scores[row.id, default: 0] += 1 / Double(60 + rank + 1) + 1 }
        for (rank, row) in meaning.prefix(limit * 3).enumerated() { scores[row.id, default: 0] += 1 / Double(60 + rank + 1) }
        let lexicalByID = Dictionary(lexical.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let meaningByID = Dictionary(meaning.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        lastUse = Date()
        return scores.sorted { $0.value > $1.value }.prefix(limit).compactMap { id, score in
            guard let page = meta[id] else { return nil }
            if let row = lexicalByID[id] {
                let passage = row.image ? (page.images.first { image in words.contains { image.text.lowercased().contains($0) } }?.text.prefix(140)).map(String.init) ?? ""
                    : RecallText.passage(page.text, words: words)
                return RecallHit(id: id, url: page.url, title: page.title, host: page.host, at: page.lastAt, score: score, match: "words",
                                 snippet: row.snippet, passage: passage, image: row.image)
            }
            let chunk = meaningByID[id].flatMap { page.chunks.indices.contains($0.chunk) ? page.chunks[$0.chunk] : nil }
            let text = page.text as NSString
            let piece = chunk.map { text.substring(with: NSRange(location: min($0.offset, text.length), length: max(0, min($0.length, text.length - $0.offset)))) } ?? ""
            let snippet = piece.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return RecallHit(id: id, url: page.url, title: page.title, host: page.host, at: page.lastAt, score: score, match: "meaning",
                             snippet: String(snippet.prefix(180)) + (snippet.count > 180 ? "…" : ""),
                             passage: RecallText.passage(piece, words: []), image: false)
        }
    }

    var indexLoaded: Bool { db != nil }

    private func ensureLoaded() async throws {
        lastUse = Date()
        if db == nil {
            sqlite3_open(":memory:", &db)
            sqlite3_exec(db, "CREATE VIRTUAL TABLE pages USING fts5(title, body, images, tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3')", nil, nil, nil)
            meta = [:]; rowids = [:]; byRow = [:]; vectors = []
            for page in try await store.allReadable(RecallPage.self, collection: Self.pagesCollection).values { insertLoaded(page) }
        }
        scheduleRelease()
    }

    private func scheduleRelease() {
        guard !releaseScheduled else { return }
        releaseScheduled = true
        Task {
            try? await Task.sleep(for: .seconds(Self.releaseAfter))
            self.releaseIfIdle()
        }
    }

    private func releaseIfIdle() {
        releaseScheduled = false
        guard db != nil else { return }
        if Date().timeIntervalSince(lastUse) >= Self.releaseAfter { releaseIndex() } else { scheduleRelease() }
    }

    /// Lets go of the in-memory index now.
    func releaseIndex() {
        if let db { sqlite3_close(db) }
        db = nil
        meta = [:]; rowids = [:]; byRow = [:]; vectors = []
    }

    private func insertLoaded(_ page: RecallPage) {
        removeLoaded(page.id)
        let row = nextRow
        nextRow += 1
        var stmt: OpaquePointer?
        sqlite3_prepare_v2(db, "INSERT INTO pages (rowid, title, body, images) VALUES (?1, ?2, ?3, ?4)", -1, &stmt, nil)
        sqlite3_bind_int64(stmt, 1, row)
        sqlite3_bind_text(stmt, 2, page.title, -1, RECALL_TRANSIENT)
        sqlite3_bind_text(stmt, 3, page.text, -1, RECALL_TRANSIENT)
        sqlite3_bind_text(stmt, 4, page.images.map(\.text).joined(separator: "\n"), -1, RECALL_TRANSIENT)
        sqlite3_step(stmt)
        sqlite3_finalize(stmt)
        rowids[page.id] = row
        byRow[row] = page.id
        var light = page
        light.chunks = page.chunks.map { RecallChunk(offset: $0.offset, length: $0.length) }
        meta[page.id] = light
        for (index, chunk) in page.chunks.enumerated() {
            if let bytes = chunk.vector, let scale = chunk.scale { vectors.append((page.id, index, bytes, scale)) }
        }
    }

    private func removeLoaded(_ id: String) {
        guard db != nil, let row = rowids.removeValue(forKey: id) else { return }
        byRow[row] = nil
        meta[id] = nil
        vectors.removeAll { $0.page == id }
        var stmt: OpaquePointer?
        sqlite3_prepare_v2(db, "DELETE FROM pages WHERE rowid = ?1", -1, &stmt, nil)
        sqlite3_bind_int64(stmt, 1, row)
        sqlite3_step(stmt)
        sqlite3_finalize(stmt)
    }

    private func ftsRows(_ match: String, cap: Int) -> [(id: String, snippet: String, image: Bool)] {
        var stmt: OpaquePointer?
        let sql = """
            SELECT rowid, snippet(pages, 1, char(2), char(3), '…', 24), snippet(pages, 2, char(2), char(3), '…', 16)
            FROM pages WHERE pages MATCH ?1 ORDER BY bm25(pages, 5.0, 1.0, 1.0) LIMIT ?2
            """
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_text(stmt, 1, match, -1, RECALL_TRANSIENT)
        sqlite3_bind_int(stmt, 2, Int32(cap))
        var out: [(String, String, Bool)] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            guard let id = byRow[sqlite3_column_int64(stmt, 0)] else { continue }
            let body = sqlite3_column_text(stmt, 1).map { String(cString: $0) } ?? ""
            let images = sqlite3_column_text(stmt, 2).map { String(cString: $0) } ?? ""
            let inBody = body.contains("\u{2}")
            let image = !inBody && images.contains("\u{2}")
            let chosen = (image ? images : body).replacingOccurrences(of: "\u{2}", with: "").replacingOccurrences(of: "\u{3}", with: "")
            out.append((id, chosen.split(whereSeparator: \.isWhitespace).joined(separator: " "), image))
        }
        return out
    }
}

private let RECALL_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

// MARK: Methods

extension Runtime {
    @Sendable static func recallOwner(_ context: CallContext) throws {
        guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima can read what you read.") }
    }

    func registerRecall() {
        let owner = Self.recallOwner
        let recall = self.recall
        // What's past the days you chose goes as the runtime starts, even
        // with every switch off.
        Task.detached(priority: .utility) { try? await recall.prune(force: true) }
        register("recall.configure") { params, context in
            try owner(context)
            guard let raw = params?["settings"] else { return try JSONValue.from(try await recall.loadSettings()) }
            return try JSONValue.from(try await recall.configure(try raw.decode(as: RecallSettings.self)))
        }
        register("recall.status") { _, context in
            try owner(context)
            return try await recall.status()
        }
        register("recall.sites") { _, context in
            try owner(context)
            return .array(try await recall.sites())
        }
        register("recall.index") { params, context in
            try owner(context)
            let kept = try await recall.index(url: try params.string("url"), title: params.optionalString("title") ?? "",
                                              text: try params.string("text"), container: params?["container"]?.intValue)
            return .object(["kept": .bool(kept)])
        }
        register("recall.search") { params, context in
            try owner(context)
            let hits = try await recall.search(try params.string("query"), since: params?["since"]?.doubleValue, until: params?["until"]?.doubleValue,
                                               limit: params.limit("limit", default: 12, maximum: 50))
            return try JSONValue.from(hits)
        }
        register("recall.text") { params, context in
            try owner(context)
            guard let page = try await recall.text(for: try params.string("url")) else { return .null }
            return .object(["url": .string(page.url), "title": .string(page.title), "text": .string(page.text), "at": .number(page.lastAt),
                            "images": .array(page.images.map { .object(["src": .string($0.src), "text": .string($0.text)]) })])
        }
        register("recall.forget") { params, context in
            try owner(context)
            if let url = params.optionalString("url") { try await recall.forget(url: url) }
            if let site = params.optionalString("site") { try await recall.forget(site: site) }
            if let since = params?["since"]?.doubleValue { try await recall.forget(since: since) }
            return .null
        }
        register("recall.forgetAll") { _, context in
            try owner(context)
            try await recall.forgetAll()
            return .null
        }
        register("recall.prints.get") { params, context in
            try owner(context)
            return try await recall.fingerprint(for: try params.string("url")).map { try JSONValue.from($0) } ?? .null
        }
        register("recall.prints.put") { params, context in
            try owner(context)
            let paragraphs = try params.decode("paragraphs", as: [RecallParagraph].self)
            return .object(["kept": .bool(try await recall.keepPrint(url: try params.string("url"), paragraphs: paragraphs))])
        }
        register("recall.past.keep") { params, context in
            try owner(context)
            return .object(["kept": .bool(try await recall.keepPast(url: try params.string("url"), title: params.optionalString("title") ?? "",
                                                                     packed: try params.string("packed")))])
        }
        register("recall.past.get") { params, context in
            try owner(context)
            return try await recall.past(for: try params.string("url")).map { try JSONValue.from($0) } ?? .null
        }
        register("recall.images.allow") { params, context in
            try owner(context)
            await recall.allowImages(params?["allowed"]?.boolValue ?? false)
            return .object(["queued": .number(Double(await recall.queued))])
        }
        register("recall.images.add") { params, context in
            try owner(context)
            let images = (params?["images"]?.arrayValue ?? []).compactMap { item -> (src: String, data: Data)? in
                guard let src = item["src"]?.stringValue, let raw = item["data"]?.stringValue else { return nil }
                let base64 = raw.range(of: "base64,").map { String(raw[$0.upperBound...]) } ?? raw
                return Data(base64Encoded: base64).map { (src, $0) }
            }
            let queued = try await recall.enqueueImages(url: try params.string("url"), title: params.optionalString("title") ?? "", images: images)
            return .object(["queued": .number(Double(queued))])
        }
    }
}
