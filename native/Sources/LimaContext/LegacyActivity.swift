import Foundation
import LimaStorage

/// One activity record saved by Lima 5. Lima no longer records activity;
/// the type remains so stored records can be exported before deletion.
public struct ActivityEvent: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable, CaseIterable {
        case app, browser, terminal, git, agent, note, media, meeting, task, report
    }

    public var id: String
    public var kind: Kind
    public var title: String
    public var detail: String
    public var app: String?
    public var project: String?
    public var timestamp: Double
    public var durationMs: Double?
    public var metadata: [String: String]

    public init(kind: Kind, title: String, detail: String = "", app: String? = nil, project: String? = nil,
                timestamp: Double = (Date().timeIntervalSince1970 * 1000).rounded(), durationMs: Double? = nil, metadata: [String: String] = [:]) {
        self.id = UUID().uuidString
        self.kind = kind
        self.title = title
        self.detail = detail
        self.app = app
        self.project = project
        self.timestamp = timestamp
        self.durationMs = durationMs
        self.metadata = metadata
    }
}

/// A weekly report saved by Lima 5.
public struct WeeklyReport: Codable, Equatable, Sendable {
    public var id: String
    public var weekStart: Double
    public var weekEnd: Double
    public var generatedAt: Double
    public var markdown: String
    public var stats: [String: Double]
}

/// Activity history and weekly reports left by Lima 5. Lima 6 offers one
/// Markdown export and then deletes them. Nothing here records new activity.
public enum LegacyActivity {
    public static let eventsCollection = "context.events"
    public static let reportsCollection = "context.reports"
    public static let settingsID = "context.settings"

    public struct Summary: Codable, Equatable, Sendable {
        public var events: Int
        public var reports: Int
        public var isEmpty: Bool { events == 0 && reports == 0 }
    }

    public static func summary(store: EncryptedStore) async throws -> Summary {
        Summary(events: try await store.count(collection: eventsCollection),
                reports: try await store.count(collection: reportsCollection))
    }

    /// Writes `Activity.md` and one file per weekly report into a new folder
    /// at `root`. It reads the store and never changes it. The folder appears
    /// only once every file is written.
    @discardableResult
    public static func export(store: EncryptedStore, to root: URL, timeZone: TimeZone = .current) async throws -> Summary {
        let fm = FileManager.default
        guard !fm.fileExists(atPath: root.path) else { throw ExportError.destinationExists }
        // A record from another Lima 5 build that doesn't read as an event
        // or report is kept as its JSON rather than stopping the export.
        let readEvents = try await store.allReadable(ActivityEvent.self, collection: eventsCollection)
        let readReports = try await store.allReadable(WeeklyReport.self, collection: reportsCollection)
        let events = readEvents.values.sorted { ($0.timestamp, $0.id) < ($1.timestamp, $1.id) }
        let reports = readReports.values.sorted { $0.weekStart < $1.weekStart }
        let unreadable = (readEvents.unreadable + readReports.unreadable).sorted { $0.id < $1.id }
        let staging = root.deletingLastPathComponent().appendingPathComponent(".lima-activity-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: staging) }
        try Data(markdown(events, timeZone: timeZone).utf8).write(to: staging.appendingPathComponent("Activity.md"), options: .withoutOverwriting)
        if !reports.isEmpty {
            let folder = staging.appendingPathComponent("Weekly Reports", isDirectory: true)
            try fm.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            var used = Set<String>()
            for report in reports {
                var name = report.id.replacingOccurrences(of: #"[^A-Za-z0-9_-]"#, with: "-", options: .regularExpression)
                if name.isEmpty { name = "Report" }
                var unique = name, counter = 2
                while !used.insert(unique.lowercased()).inserted { unique = "\(name) \(counter)"; counter += 1 }
                try Data(report.markdown.utf8).write(to: folder.appendingPathComponent("Week \(unique).md"), options: .withoutOverwriting)
            }
        }
        if !unreadable.isEmpty {
            let raw = unreadable.map { entry in
                entry.json.map { String(decoding: $0, as: UTF8.self) } ?? "{\"id\":\(String(reflecting: entry.id)),\"unreadable\":true}"
            }
            try Data(("[\n" + raw.joined(separator: ",\n") + "\n]\n").utf8)
                .write(to: staging.appendingPathComponent("Other entries.json"), options: .withoutOverwriting)
        }
        try fm.moveItem(at: staging, to: root)
        return Summary(events: events.count + readEvents.unreadable.count, reports: reports.count + readReports.unreadable.count)
    }

    /// Removes every stored activity record, weekly report and the old
    /// recording settings. Returns what was removed.
    @discardableResult
    public static func delete(store: EncryptedStore) async throws -> Summary {
        let events = try await store.info(collection: eventsCollection).map(\.id)
        let reports = try await store.info(collection: reportsCollection).map(\.id)
        try await store.transaction { store in
            for id in events { try store.delete(collection: eventsCollection, id: id) }
            for id in reports { try store.delete(collection: reportsCollection, id: id) }
            try store.delete(collection: "settings", id: settingsID)
        }
        return Summary(events: events.count, reports: reports.count)
    }

    static func markdown(_ events: [ActivityEvent], timeZone: TimeZone) -> String {
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.timeZone = timeZone
        day.dateFormat = "EEEE, d MMMM yyyy"
        let time = DateFormatter()
        time.locale = Locale(identifier: "en_US_POSIX")
        time.timeZone = timeZone
        time.dateFormat = "HH:mm"
        var lines = ["# Lima activity history", "",
                     "Exported from Lima. Lima no longer records activity. \(events.count) entries.", ""]
        var current = ""
        for event in events {
            let date = Date(timeIntervalSince1970: event.timestamp / 1000)
            let heading = day.string(from: date)
            if heading != current {
                current = heading
                lines += ["## " + heading, ""]
            }
            var line = "- \(time.string(from: date)) · \(event.kind.rawValue) · \(clean(event.title))"
            if !event.detail.isEmpty { line += " — " + clean(event.detail) }
            if let project = event.project, !project.isEmpty { line += " (\(clean(project)))" }
            if let duration = event.durationMs, duration >= 60_000 { line += ", \(Int((duration / 60_000).rounded())) min" }
            lines.append(line)
        }
        if events.isEmpty { lines.append("No activity was recorded.") }
        return lines.joined(separator: "\n") + "\n"
    }

    private static func clean(_ text: String) -> String {
        text.replacingOccurrences(of: #"[\r\n]+"#, with: " ", options: .regularExpression)
    }

    public enum ExportError: Error, CustomStringConvertible {
        case destinationExists
        public var description: String { "Choose a new folder for the export." }
    }
}
