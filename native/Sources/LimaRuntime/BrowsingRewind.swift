import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

/// Browsing Rewind: pages you closed (or Lima closed for you in a cleanup),
/// with the space and folder they were in, so they can come back where they
/// were. Recorded by the browser from its own session events, never from
/// private windows; kept encrypted for 30 days to start (7 days to a year,
/// your choice; 10,000 pages). Sessions you save stay until you forget them.
struct BrowsingEntry: Codable, Equatable, Sendable {
    var id: String
    var url: String
    var title: String
    var icon: String?
    /// A small picture of the page as you left it. Kept in its own sealed
    /// file (`BrowsingTimeline`); records from before 6.0 carried it inline.
    var thumbnail: String?
    var at: Double
    var space: String?
    var spaceName: String?
    var folder: String?
    var folderId: String?
    var workspaceId: String?
    /// closed, cleanup, clear, archive, dismissed (Mini Lima), folder (a closed folder), agent,
    /// saved (a session you saved by name; never expires).
    var reason: String
    /// Pages closed together (a folder, a cleanup) share one.
    var groupId: String?
    var restoredAt: Double?
    var recovery: JSONValue?
    /// A saved session's name.
    var name: String?
    /// The container (Firefox userContextId) the tab was in, so a restore
    /// keeps it. Absent for no container.
    var userContextId: Int?
}

/// A page's latest picture, for History visits: one per address.
struct RewindPage: Codable, Equatable, Sendable {
    var key: String
    var url: String
    var at: Double
}

/// The timeline's records and their thumbnails.
///
/// Records live in the encrypted store, as before, and are held in memory
/// once read so the timeline opens quickly with 10,000 of them. Thumbnails
/// are sealed with the store's key into `rewind-thumbnails/` beside the
/// store, one file per closed page (by its entry ID) or per History page (by
/// its address), so they never bloat a record or a backup. They're deleted
/// with their record, with History when you clear it, and oldest first when
/// they pass the size you chose in Settings (200 MB to start).
actor BrowsingTimeline {
    static let collection = "browsingRewind"
    static let pagesCollection = "browsingPages"
    static let maximumEntries = 10_000
    static let retention: Double = 30 * 86_400_000
    static let retentionKey = "rewind.retentionDays"
    /// The choices Settings offers, in days.
    static let retentionChoices = [7, 30, 90, 365]
    /// Saved sessions keep at most this many pages between them.
    static let maximumSaved = 5_000
    static let defaultBudget = 200 * 1024 * 1024
    static let budgetKey = "rewind.thumbnailBudget"
    /// A thumbnail is about 15–25 KB; anything far larger isn't one.
    static let maximumThumbnail = 120_000

    let store: EncryptedStore
    let directory: URL
    private var entries: [String: BrowsingEntry] = [:]
    private var pages: [String: RewindPage] = [:]
    private var files: [String: (bytes: Int, at: Double)] = [:]
    private var loading: Task<Void, Error>?
    private(set) var budget = defaultBudget
    private(set) var retentionDays = 30
    /// Entries pruned since Lima started (for cleanup's report).
    private var pruned = 0
    private var reportedPruned = 0

    init(store: EncryptedStore, directory: URL) {
        self.store = store
        self.directory = directory
    }

    // MARK: Loading

    func load() async throws {
        if let loading { return try await loading.value }
        let task = Task { try await self.read() }
        loading = task
        do { try await task.value } catch { loading = nil; throw error }
    }

    private func read() async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        JournaledFile.recover(folder: directory)
        if let saved = try await store.meta(Self.budgetKey), let value = Int(saved) { budget = value }
        if let saved = try await store.meta(Self.retentionKey), let value = Int(saved), Self.retentionChoices.contains(value) { retentionDays = value }
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        for file in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))) ?? [] where file.pathExtension == "thumb" {
            let values = try? file.resourceValues(forKeys: keys)
            files[file.deletingPathExtension().lastPathComponent] = (values?.fileSize ?? 0, (values?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000)
        }
        // One damaged record never hides the rest of the timeline.
        for page in try await store.allReadable(RewindPage.self, collection: Self.pagesCollection).values { pages[page.key] = page }
        for var entry in try await store.allReadable(BrowsingEntry.self, collection: Self.collection).values {
            // Records from before 6.0 kept the picture inline: it moves to its file once.
            // If its file can't be written, it stays inline and moves next time.
            if let legacy = entry.thumbnail {
                if let bytes = Self.imageBytes(legacy) {
                    do { try await writeThumbnail(bytes, key: entry.id, at: entry.at); entry.thumbnail = nil } catch {}
                } else {
                    entry.thumbnail = nil
                }
                if entry.thumbnail == nil { try await store.put(entry, collection: Self.collection, id: entry.id) }
            }
            entry.recovery = nil
            entries[entry.id] = entry
        }
        try await prune()
    }

    // MARK: Records

    func record(_ raw: [BrowsingEntry]) async throws {
        try await load()
        for var entry in raw.prefix(200) {
            guard let url = URL(string: entry.url), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.user == nil, entry.url.count <= 4096,
                  Self.validKey(entry.id) else { continue }
            entry.title = String(entry.title.prefix(300))
            entry.icon = entry.icon.flatMap { $0.count <= 8000 && ($0.hasPrefix("data:image/") || $0.hasPrefix("https://")) ? $0 : nil }
            if let picture = entry.thumbnail.flatMap(Self.imageBytes) { try await writeThumbnail(picture, key: entry.id, at: entry.at) }
            entry.thumbnail = nil
            if entry.reason != "clear" || (try? JSONEncoder().encode(entry.recovery))?.count ?? Int.max > 196_608 {
                entry.recovery = nil
            }
            try await store.put(entry, collection: Self.collection, id: entry.id)
            entry.recovery = nil
            entries[entry.id] = entry
        }
        try await prune()
    }

    /// The days you chose (30 to start) and 10,000 pages; thumbnails within
    /// their budget. Saved sessions stay, up to 5,000 pages of them.
    private func prune() async throws {
        let oldest = Date().timeIntervalSince1970 * 1000 - Double(retentionDays) * 86_400_000
        let sorted = entries.values.filter { $0.reason != "saved" }.sorted { $0.at > $1.at }
        for (index, entry) in sorted.enumerated() where index >= Self.maximumEntries || entry.at < oldest {
            try await forget(entry.id)
            pruned += 1
        }
        let saved = entries.values.filter { $0.reason == "saved" }.sorted { $0.at > $1.at }
        for entry in saved.dropFirst(Self.maximumSaved) { try await forget(entry.id) }
        try await enforceBudget()
    }

    // MARK: Saved sessions

    /// Keeps these pages as one session called `name`, beyond the timeline's
    /// retention, until you forget it. Returns its group ID.
    func saveSession(name: String, pages: [JSONValue]) async throws -> String {
        try await load()
        let title = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        guard !title.isEmpty else { throw BridgeError(.badRequest, "Name the session.") }
        let group = UUID().uuidString.lowercased()
        var kept = 0
        for (index, page) in pages.prefix(500).enumerated() {
            guard let url = page["url"]?.stringValue, let parsed = URL(string: url), ["http", "https"].contains(parsed.scheme?.lowercased() ?? ""),
                  parsed.user == nil, url.count <= 4096 else { continue }
            let at = page["at"]?.doubleValue ?? Date().timeIntervalSince1970 * 1000 - Double(index)
            let entry = BrowsingEntry(id: UUID().uuidString.lowercased(), url: url, title: String((page["title"]?.stringValue ?? url).prefix(300)),
                                      icon: nil, thumbnail: nil, at: at, space: nil, spaceName: nil,
                                      folder: page["folder"]?.stringValue.map { String($0.prefix(120)) }, folderId: nil, workspaceId: nil,
                                      reason: "saved", groupId: group, restoredAt: nil, recovery: nil, name: title)
            try await store.put(entry, collection: Self.collection, id: entry.id)
            entries[entry.id] = entry
            // The page's latest picture comes with it.
            var picture: String? = nil
            if let source = page["from"]?.stringValue, Self.validKey(source) { picture = await readThumbnail(source) }
            if picture == nil { picture = await readThumbnail(Self.pageKey(url)) }
            if let picture, let bytes = Self.imageBytes(picture) { try? await writeThumbnail(bytes, key: entry.id, at: at) }
            kept += 1
        }
        guard kept > 0 else { throw BridgeError(.badRequest, "None of those pages can be saved.") }
        try await prune()
        return group
    }

    /// Forgets a saved session: its pages and their pictures.
    func forgetSession(_ group: String) async throws {
        try await load()
        for entry in entries.values where entry.reason == "saved" && entry.groupId == group { try await forget(entry.id) }
    }

    /// How long the timeline keeps pages (saved sessions aside).
    func configure(retention days: Int) async throws -> JSONValue {
        try await load()
        guard Self.retentionChoices.contains(days) else { throw BridgeError(.badRequest, "Keep pages for 7, 30, 90 or 365 days.") }
        retentionDays = days
        try await store.setMeta(Self.retentionKey, String(days))
        try await prune()
        return usage()
    }

    private func forget(_ id: String) async throws {
        try await store.delete(collection: Self.collection, id: id)
        entries[id] = nil
        removeThumbnail(id)
    }

    func list(query: String, groupId: String?, since: Double?, ids: Set<String>? = nil, limit: Int) async throws -> [BrowsingEntry] {
        try await load()
        let terms = query.lowercased().split(separator: " ").map(String.init)
        let found = (ids.map { $0.compactMap { entries[$0] } } ?? Array(entries.values)).filter { entry in
            (groupId == nil || entry.groupId == groupId) && (since == nil || entry.at >= since!) &&
                terms.allSatisfy { entry.title.lowercased().contains($0) || entry.url.lowercased().contains($0) }
        }
        return Array(found.sorted { $0.at > $1.at }.prefix(limit))
    }

    /// The timeline's rows, newest first, in a compact form: [id, url,
    /// title, at, reason, groupId, folder, folderId, spaceName, restoredAt,
    /// name] (`name` for a saved session).
    /// `before` pages through them.
    func rows(before: Double?, limit: Int) async throws -> JSONValue {
        try await load()
        let sorted = entries.values.filter { before == nil || $0.at < before! }.sorted { $0.at > $1.at }
        let page = sorted.prefix(limit)
        let text = { (value: String?) in value.map(JSONValue.string) ?? .null }
        let number = { (value: Double?) in value.map(JSONValue.number) ?? .null }
        return .object([
            "rows": .array(page.map { entry in
                .array([.string(entry.id), .string(entry.url), .string(entry.title), .number(entry.at), .string(entry.reason), text(entry.groupId),
                        text(entry.folder), text(entry.folderId), text(entry.spaceName), number(entry.restoredAt), text(entry.name)])
            }),
            "more": .bool(sorted.count > page.count),
        ])
    }

    func recovery(_ id: String) async throws -> JSONValue {
        try await store.get(BrowsingEntry.self, collection: Self.collection, id: id)?.recovery ?? .null
    }

    func markRestored(_ ids: [String]) async throws {
        try await load()
        for id in ids {
            guard var entry = try await store.get(BrowsingEntry.self, collection: Self.collection, id: id) else { continue }
            entry.restoredAt = Date().timeIntervalSince1970 * 1000
            try await store.put(entry, collection: Self.collection, id: id)
            entries[id]?.restoredAt = entry.restoredAt
        }
    }

    func delete(_ id: String) async throws {
        try await load()
        try await forget(id)
    }

    /// Everything Rewind keeps: records, page pictures and their files.
    func deleteAll() async throws {
        try await load()
        for id in Array(entries.keys) { try await store.delete(collection: Self.collection, id: id) }
        for key in Array(pages.keys) { try await store.delete(collection: Self.pagesCollection, id: key) }
        entries = [:]
        pages = [:]
        for key in Array(files.keys) { removeThumbnail(key) }
    }

    /// Clear History: everything since `since` (all of it without one), or
    /// one site and its subdomains.
    func clearHistory(since: Double?, host: String?) async throws {
        try await load()
        if since == nil && host == nil { return try await deleteAll() }
        let matches = { (url: String, at: Double) in
            if let since, at < since { return false }
            guard let host else { return true }
            let page = (URL(string: url)?.host ?? "").lowercased()
            let site = host.lowercased()
            return page == site || page.hasSuffix(".\(site)")
        }
        for entry in entries.values where matches(entry.url, entry.at) { try await forget(entry.id) }
        for page in pages.values where matches(page.url, page.at) { try await forgetPage(page.key) }
    }

    /// Pages removed from History take their pictures (and closed copies) with them.
    func forgetPages(_ urls: [String]) async throws {
        try await load()
        let gone = Set(urls)
        for entry in entries.values where gone.contains(entry.url) { try await forget(entry.id) }
        for url in gone { try await forgetPage(Self.pageKey(url)) }
    }

    private func forgetPage(_ key: String) async throws {
        try await store.delete(collection: Self.pagesCollection, id: key)
        pages[key] = nil
        removeThumbnail(key)
    }

    // MARK: Thumbnails

    static func pageKey(_ url: String) -> String {
        "p-" + SHA256.hash(data: Data(url.utf8)).prefix(20).map { String(format: "%02x", $0) }.joined()
    }

    static func validKey(_ key: String) -> Bool {
        !key.isEmpty && key.count <= 64 && key.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
    }

    /// JPEG or WebP bytes from a data URL, or nil.
    static func imageBytes(_ dataURL: String) -> Data? {
        guard dataURL.count <= maximumThumbnail * 4 / 3 + 40,
              let comma = dataURL.firstIndex(of: ","),
              ["data:image/jpeg;base64", "data:image/webp;base64"].contains(dataURL[..<comma]),
              let bytes = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])), bytes.count <= maximumThumbnail else { return nil }
        return mime(bytes) == nil ? nil : bytes
    }

    static func mime(_ bytes: Data) -> String? {
        if bytes.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if bytes.count > 12, bytes.prefix(4) == Data("RIFF".utf8), bytes.subdata(in: 8..<12) == Data("WEBP".utf8) { return "image/webp" }
        return nil
    }

    private func file(_ key: String) -> URL { directory.appendingPathComponent("\(key).thumb") }

    private func writeThumbnail(_ bytes: Data, key: String, at: Double) async throws {
        guard Self.validKey(key), budget > 0 else { return }
        let sealed = try await store.seal(bytes, label: "rewind/\(key)")
        let url = file(key)
        try JournaledFile.write(sealed, to: url)
        let date = Date(timeIntervalSince1970: at / 1000)
        try? FileManager.default.setAttributes([.modificationDate: date, .posixPermissions: 0o600], ofItemAtPath: url.path)
        files[key] = (sealed.count, at)
        try await enforceBudget()
    }

    private func removeThumbnail(_ key: String) {
        guard files.removeValue(forKey: key) != nil else { return }
        try? FileManager.default.removeItem(at: file(key))
    }

    private func readThumbnail(_ key: String) async -> String? {
        guard files[key] != nil, let sealed = try? Data(contentsOf: file(key)),
              let bytes = try? await store.unseal(sealed, label: "rewind/\(key)"), let type = Self.mime(bytes) else { return nil }
        return "data:\(type);base64,\(bytes.base64EncodedString())"
    }

    /// Oldest pictures go first once the total passes the budget.
    private func enforceBudget() async throws {
        var total = files.values.reduce(0) { $0 + $1.bytes }
        guard total > budget else { return }
        for (key, info) in files.sorted(by: { $0.value.at < $1.value.at }) where total > budget {
            total -= info.bytes
            if pages[key] != nil {
                try await store.delete(collection: Self.pagesCollection, id: key)
                pages[key] = nil
            }
            removeThumbnail(key)
        }
    }

    /// Automatic cleanup (AutoCleanup.swift): pages past the days you chose,
    /// thumbnails no page or entry uses any more, and thumbnail files nothing
    /// knows about (a picture whose record went while Lima was stopped).
    /// Returns what went and the bytes it freed.
    func tidy() async throws -> (expired: Int, thumbnails: Int, bytes: Int) {
        try await load()
        let usedBefore = files.values.reduce(0) { $0 + $1.bytes }
        try await prune()
        // Pages that expired since the last report, including any loading pruned.
        let expired = pruned - reportedPruned
        reportedPruned = pruned
        var thumbnails = 0
        for key in files.keys where entries[key] == nil && pages[key] == nil {
            removeThumbnail(key)
            thumbnails += 1
        }
        var bytes = max(0, usedBefore - files.values.reduce(0) { $0 + $1.bytes })
        let keys: Set<URLResourceKey> = [.fileSizeKey]
        for file in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))) ?? []
        where file.pathExtension == "thumb" && files[file.deletingPathExtension().lastPathComponent] == nil {
            bytes += (try? file.resourceValues(forKeys: keys))?.fileSize ?? 0
            try? FileManager.default.removeItem(at: file)
            thumbnails += 1
        }
        return (expired, thumbnails, bytes)
    }

    /// The latest picture of a page you looked at, for its History visits.
    func putPage(url: String, dataURL: String, at: Double) async throws {
        try await load()
        guard let parsed = URL(string: url), ["http", "https"].contains(parsed.scheme?.lowercased() ?? ""), parsed.user == nil, url.count <= 4096,
              let bytes = Self.imageBytes(dataURL) else { throw BridgeError(.badRequest, "Not a page picture.") }
        let key = Self.pageKey(url)
        let page = RewindPage(key: key, url: url, at: at)
        try await store.put(page, collection: Self.pagesCollection, id: key)
        pages[key] = page
        try await writeThumbnail(bytes, key: key, at: at)
    }

    /// Pictures and icons for the cards on screen. Each item names a closed
    /// page (`id`) or a History visit (`url`); a closed page without its own
    /// picture shows its address's latest one.
    func media(_ items: [JSONValue]) async throws -> JSONValue {
        try await load()
        var result: [String: JSONValue] = [:]
        for item in items.prefix(120) {
            guard let key = item["key"]?.stringValue else { continue }
            let entry = item["id"]?.stringValue.flatMap { entries[$0] }
            guard let url = entry?.url ?? item["url"]?.stringValue else { continue }
            var found: [String: JSONValue] = [:]
            if let entry, let picture = await readThumbnail(entry.id) { found["thumbnail"] = .string(picture) }
            else if let inline = entry?.thumbnail, budget > 0 { found["thumbnail"] = .string(inline) }
            else if let picture = await readThumbnail(Self.pageKey(url)) { found["thumbnail"] = .string(picture) }
            if let icon = entry?.icon { found["icon"] = .string(icon) }
            result[key] = .object(found)
        }
        return .object(result)
    }

    func configure(budget value: Int) async throws -> JSONValue {
        try await load()
        budget = max(0, min(value, 4 * 1024 * 1024 * 1024))
        try await store.setMeta(Self.budgetKey, String(budget))
        if budget == 0 {
            for key in Array(pages.keys) { try await store.delete(collection: Self.pagesCollection, id: key) }
            pages = [:]
            for key in Array(files.keys) { removeThumbnail(key) }
        }
        try await enforceBudget()
        return usage()
    }

    func usage() -> JSONValue {
        .object(["bytes": .number(Double(files.values.reduce(0) { $0 + $1.bytes })), "count": .number(Double(files.count)),
                 "budget": .number(Double(budget)), "entries": .number(Double(entries.count)), "retentionDays": .number(Double(retentionDays)),
                 "saved": .number(Double(entries.values.filter { $0.reason == "saved" }.count))])
    }
}

extension Runtime {
    static let browsingCollection = BrowsingTimeline.collection

    @Sendable static func browsingOwner(_ context: CallContext) throws {
        guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can see what you browsed") }
    }

    func registerBrowsingRewind() {
        let browserOnly = Self.browsingOwner
        let timeline = browsingTimeline
        // Read once in the background, so the first timeline opens quickly.
        Task.detached(priority: .utility) { try? await timeline.load() }
        register("browsing.record") { [unowned self] params, context in
            try browserOnly(context)
            try await timeline.record(try params.decode("entries", as: [BrowsingEntry].self))
            self.broadcast("browsing.changed", .object([:]))
            return .null
        }
        register("browsing.list") { params, context in
            try browserOnly(context)
            let limit = min(max(params?["limit"]?.intValue ?? 500, 1), BrowsingTimeline.maximumEntries)
            return try JSONValue.from(try await timeline.list(query: params.optionalString("query") ?? "", groupId: params.optionalString("groupId"),
                                                              since: params?["since"]?.doubleValue,
                                                              ids: params?["ids"]?.arrayValue.map { Set($0.compactMap(\.stringValue)) }, limit: limit))
        }
        register("browsing.timeline") { params, context in
            try browserOnly(context)
            return try await timeline.rows(before: params?["before"]?.doubleValue, limit: min(max(params?["limit"]?.intValue ?? 4000, 1), 5000))
        }
        register("browsing.media") { params, context in
            try browserOnly(context)
            return try await timeline.media(params?["items"]?.arrayValue ?? [])
        }
        register("browsing.recovery") { params, context in
            try browserOnly(context)
            return try await timeline.recovery(try params.string("id"))
        }
        register("browsing.markRestored") { params, context in
            try browserOnly(context)
            try await timeline.markRestored((params?["ids"]?.arrayValue ?? []).compactMap(\.stringValue))
            return .null
        }
        register("browsing.delete") { [unowned self] params, context in
            try browserOnly(context)
            if params?["all"]?.boolValue == true { try await timeline.deleteAll() } else { try await timeline.delete(try params.string("id")) }
            self.broadcast("browsing.changed", .object([:]))
            return .null
        }
        register("browsing.clearHistory") { [unowned self] params, context in
            try browserOnly(context)
            try await timeline.clearHistory(since: params?["since"]?.doubleValue, host: params.optionalString("host"))
            self.broadcast("browsing.changed", .object([:]))
            return .null
        }
        register("browsing.forgetPages") { params, context in
            try browserOnly(context)
            try await timeline.forgetPages((params?["urls"]?.arrayValue ?? []).compactMap(\.stringValue).prefix(5000).map { $0 })
            return .null
        }
        register("browsing.thumbnails.put") { params, context in
            try browserOnly(context)
            try await timeline.putPage(url: try params.string("url"), dataURL: try params.string("data"),
                                       at: params?["at"]?.doubleValue ?? Date().timeIntervalSince1970 * 1000)
            return .null
        }
        register("browsing.thumbnails.configure") { params, context in
            try browserOnly(context)
            guard let budget = params?["budget"]?.intValue else { throw BridgeError(.badRequest, "budget is required") }
            return try await timeline.configure(budget: budget)
        }
        register("browsing.configure") { params, context in
            try browserOnly(context)
            guard let days = params?["retentionDays"]?.intValue else { throw BridgeError(.badRequest, "retentionDays is required") }
            return try await timeline.configure(retention: days)
        }
        register("browsing.saveSession") { [unowned self] params, context in
            try browserOnly(context)
            let group = try await timeline.saveSession(name: try params.string("name"), pages: params?["pages"]?.arrayValue ?? [])
            self.broadcast("browsing.changed", .object([:]))
            return .object(["groupId": .string(group)])
        }
        register("browsing.forgetSession") { [unowned self] params, context in
            try browserOnly(context)
            try await timeline.forgetSession(try params.string("groupId"))
            self.broadcast("browsing.changed", .object([:]))
            return .null
        }
        register("browsing.thumbnails.usage") { _, context in
            try browserOnly(context)
            try await timeline.load()
            return await timeline.usage()
        }
    }
}

extension Runtime {
    /// A live value in a note: one GET to a public https address you wrote
    /// in the note and confirmed, without cookies; a number read from its JSON.
    func registerLiveValues() {
        register("notes.liveValue") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you refresh a live value") }
            guard let url = URL(string: try params.string("url")), url.scheme == "https", url.host != nil, url.user == nil else { throw BridgeError(.badRequest, "Live values come from https addresses.") }
            // The same guarded fetch as link previews, with nothing local:
            // neither the address nor a redirect may reach this Mac or its
            // network (a note an app wrote could hold the address).
            let (data, response) = try await LinkPreviews.shared.fetchData(url, limit: 1_000_001, local: false)
            guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 1_000_000 else { throw BridgeError(.badRequest, "That address didn't return data.") }
            var value: Any = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
            let path = (params.optionalString("path") ?? "").replacingOccurrences(of: "[", with: ".").replacingOccurrences(of: "]", with: "")
            for key in path.split(separator: ".").map(String.init) where !key.isEmpty {
                if let object = value as? [String: Any], let next = object[key] { value = next }
                else if let array = value as? [Any], let index = Int(key), array.indices.contains(index) { value = array[index] }
                else { throw BridgeError(.badRequest, "Nothing at \(path).") }
            }
            let number = (value as? NSNumber)?.doubleValue ?? (value as? String).flatMap(Double.init)
            guard let number, number.isFinite else { throw BridgeError(.badRequest, "That isn't a number.") }
            return .object(["value": .number(number)])
        }
    }
}
