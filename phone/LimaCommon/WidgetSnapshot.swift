import Foundation

/// The App Group the app shares with its widgets (`group.dev.lima.phone`).
enum LimaGroup {
    static let id = "group.dev.lima.phone"

    /// `Lima/` in the group's container. Without the entitlement (an unsigned test
    /// build) there is no container, and nothing is shared.
    static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id)?
            .appendingPathComponent("Lima", isDirectory: true)
    }

    /// Writes a file the widgets can read after the phone's first unlock
    /// (`completeUntilFirstUserAuthentication`): they run while it's locked.
    static func write(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// What the widgets show, and all they can read: `Lima/widgets.json` in the App
/// Group. The app writes it when the Notebook's list or the recipe timers change.
///
/// It holds the newest notes' ids, titles and times (a locked note's title is left
/// out: it's only "Locked"), and the running and paused timers' sync ids, recipe
/// ids, labels, recipe titles and end times or time left. Never a note's text,
/// never a locked note's title, never anything else.
struct WidgetSnapshot: Codable, Equatable, Sendable {
    struct NoteItem: Codable, Equatable, Sendable, Identifiable {
        var id: String
        /// Nil for a locked note: the widget shows "Locked".
        var title: String?
        var locked: Bool
        var pinned: Bool
        /// Milliseconds since 1970, as the Notebook keeps time.
        var modifiedAt: Double
    }

    struct TimerItem: Codable, Equatable, Sendable, Identifiable {
        var sid: String
        var recipe: String
        /// Whether the recipe is in the Cookbook, so its link opens it.
        var saved: Bool
        var label: String
        var title: String
        var paused: Bool
        /// When a running timer ends.
        var endsAt: Date?
        /// A paused timer's time left, in seconds.
        var remaining: Double?
        /// Its whole length, in seconds, for the progress ring.
        var duration: Double
        /// Its alarm, so Stop on the widget ends the alarm too while the phone is locked.
        var alarm: UUID? = nil
        var id: String { sid }
    }

    var version = 1
    var notes: [NoteItem] = []
    var timers: [TimerItem] = []

    static let noteLimit = 6

    static var url: URL? { LimaGroup.folder?.appendingPathComponent("widgets.json") }

    static func read(from url: URL? = WidgetSnapshot.url) -> WidgetSnapshot {
        guard let url, let data = try? Data(contentsOf: url),
              let snapshot = try? JSONDecoder.snapshot.decode(WidgetSnapshot.self, from: data) else { return WidgetSnapshot() }
        return snapshot
    }

    func data() throws -> Data { try JSONEncoder.snapshot.encode(self) }

    /// Running timers first, by when they end, then paused ones.
    var timersInOrder: [TimerItem] {
        timers.sorted { a, b in
            switch (a.endsAt, b.endsAt) {
            case let (x?, y?): x < y
            case (.some, nil): true
            case (nil, .some): false
            case (nil, nil): a.label < b.label
            }
        }
    }
}

extension JSONEncoder {
    static var snapshot: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .millisecondsSince1970
        return encoder
    }
}

extension JSONDecoder {
    static var snapshot: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return decoder
    }
}
