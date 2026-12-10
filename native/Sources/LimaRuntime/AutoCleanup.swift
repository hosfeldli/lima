import Foundation
import LimaProtocol
import LimaStorage

// MARK: Automatic cleanup
//
// While Lima is idle, at most once a day (the browser decides when:
// LimaAutoCleanup.sys.mjs, which also prunes the browser's own caches), and
// whenever you press Clean Up Now in Settings → Data, the runtime removes:
//
//  - Browsing Rewind pages past the days you chose, and their pictures;
//  - thumbnails no Rewind page or entry uses, and thumbnail files nothing
//    knows about;
//  - attachment files no note uses any more (an hour old at least);
//  - orphaned files: backups cut short, repair and check leftovers, damaged
//    copies older than 30 days, Lima's temporary files older than a day;
//  - the store's write-ahead log, folded back into the database.
//
// Nothing you can see is removed: no note, tab, bookmark, saved session or
// backup. The result and the running total are kept (store meta) for
// Settings → Data.

struct CleanupPart: Codable, Equatable, Sendable {
    var id: String
    var title: String
    var count: Int
    var bytes: Int
}

struct CleanupReport: Codable, Equatable, Sendable {
    var at: Double
    var parts: [CleanupPart]
    var bytes: Int { parts.reduce(0) { $0 + $1.bytes } }
    /// Bytes reclaimed by every cleanup since the first.
    var total: Int
    /// Bytes the browser reported for its own caches in this run.
    var browserBytes: Int = 0
}

enum OrphanFiles {
    static func size(_ url: URL) -> Int {
        let fm = FileManager.default
        var isDirectory: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return 0 }
        if !isDirectory.boolValue { return ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int) ?? 0 }
        var total = 0
        for case let file as URL in fm.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey]) ?? FileManager.DirectoryEnumerator() {
            total += (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        }
        return total
    }

    static func age(_ url: URL, now: Date) -> TimeInterval {
        let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? now
        return now.timeIntervalSince(date)
    }

    /// Leftovers in Lima's data folder and temporary folder. With `remove`,
    /// they go. Never touches a backup that finished, the store or a note.
    static func sweep(data: URL, temporary: URL = FileManager.default.temporaryDirectory, now: Date = Date(), remove: Bool) -> (count: Int, bytes: Int) {
        let fm = FileManager.default
        var found: [URL] = []
        let snapshots = Snapshots.folder(data)
        // A backup, check, restore or repair cut short (they're renamed or removed when they finish).
        for name in (try? fm.contentsOfDirectory(atPath: snapshots.path)) ?? []
        where [".partial-", ".verify-", ".restoring-", ".repair-"].contains(where: name.hasPrefix) {
            let url = snapshots.appendingPathComponent(name)
            if age(url, now: now) > 3600 { found.append(url) }
        }
        // Damaged copies self-repair kept, after 30 days.
        let damaged = data.appendingPathComponent("damaged", isDirectory: true)
        for name in (try? fm.contentsOfDirectory(atPath: damaged.path)) ?? [] {
            let url = damaged.appendingPathComponent(name)
            if age(url, now: now) > 30 * 86_400 { found.append(url) }
        }
        // Lima's own temporary files (screen captures, Google CLI runs), a day old.
        for name in (try? fm.contentsOfDirectory(atPath: temporary.path)) ?? []
        where name.hasPrefix("lima-capture-") || name.hasPrefix("lima-gws-") {
            let url = temporary.appendingPathComponent(name)
            if age(url, now: now) > 86_400 { found.append(url) }
        }
        var bytes = 0
        for url in found {
            bytes += size(url)
            if remove { try? fm.removeItem(at: url) }
        }
        return (found.count, bytes)
    }
}

extension Runtime {
    static let cleanupKey = "cleanup.last"
    static let cleanupTotalKey = "cleanup.total"

    func lastCleanup() async -> CleanupReport? {
        guard let text = try? await store.meta(Self.cleanupKey) else { return nil }
        return try? JSONDecoder().decode(CleanupReport.self, from: Data(text.utf8))
    }

    /// Runs every part; `browserBytes` is what the browser freed in its own
    /// caches just before, added to the report.
    func cleanUp(browserBytes: Int = 0, now: Date = Date()) async throws -> CleanupReport {
        var parts: [CleanupPart] = []
        let rewind = try await browsingTimeline.tidy()
        parts.append(CleanupPart(id: "rewind", title: "Expired Browsing Rewind pages", count: rewind.expired, bytes: 0))
        parts.append(CleanupPart(id: "thumbnails", title: "Unused thumbnails", count: rewind.thumbnails, bytes: rewind.bytes))
        let attachments = try await store.orphanedAttachmentFiles(remove: true, now: now)
        parts.append(CleanupPart(id: "attachments", title: "Unused attachment files", count: attachments.count, bytes: attachments.bytes))
        let orphans = OrphanFiles.sweep(data: paths.data, now: now, remove: true)
        parts.append(CleanupPart(id: "orphans", title: "Orphaned files", count: orphans.count, bytes: orphans.bytes))
        let wal = (try? await store.checkpoint()) ?? 0
        parts.append(CleanupPart(id: "store", title: "Store log", count: wal > 0 ? 1 : 0, bytes: wal))
        if browserBytes > 0 {
            parts.append(CleanupPart(id: "caches", title: "Browser caches", count: 1, bytes: browserBytes))
        }
        let saved = (try? await store.meta(Self.cleanupTotalKey)) ?? nil
        let previous = saved.flatMap { Int($0) } ?? 0
        var report = CleanupReport(at: now.timeIntervalSince1970 * 1000, parts: parts, total: previous, browserBytes: browserBytes)
        report.total = previous + report.bytes
        try await store.setMeta(Self.cleanupTotalKey, String(report.total))
        if let data = try? JSONEncoder().encode(report) { try await store.setMeta(Self.cleanupKey, String(decoding: data, as: UTF8.self)) }
        journal.add("cleanup", "Automatic cleanup", outcome: "\(report.bytes) bytes")
        return report
    }

    static func encode(_ report: CleanupReport) -> JSONValue {
        .object(["at": .number(report.at), "bytes": .number(Double(report.bytes)), "total": .number(Double(report.total)),
                 "parts": .array(report.parts.map { .object(["id": .string($0.id), "title": .string($0.title),
                                                             "count": .number(Double($0.count)), "bytes": .number(Double($0.bytes))]) })])
    }

    func registerAutoCleanup() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
        }
        register("data.cleanup") { [unowned self] params, context in
            try userOnly(context)
            let browserBytes = max(0, min(params?["browserBytes"]?.intValue ?? 0, 1 << 40))
            return Self.encode(try await self.cleanUp(browserBytes: browserBytes))
        }
        register("data.cleanupStatus") { [unowned self] _, context in
            try userOnly(context)
            guard let last = await self.lastCleanup() else { return .object(["at": .null, "bytes": .number(0), "total": .number(0), "parts": .array([])]) }
            return Self.encode(last)
        }
    }
}
