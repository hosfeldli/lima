import EventKit
import Foundation
import LimaProtocol

/// Today's and tomorrow's events from the macOS Calendar app, for the Today
/// page and meeting reminders. Read-only, and only after you choose
/// "Use the Calendar app" in Settings → Integrations, which shows macOS's
/// own permission prompt. Nothing is stored: each call reads EventKit and
/// returns what it found. Only Lima's own windows can ask (never an app
/// over MCP).
struct CalendarEvent: Codable, Equatable, Sendable {
    var id: String
    var title: String
    /// Milliseconds since 1970.
    var startsAt: Double
    var endsAt: Double?
    var allDay: Bool
    var calendar: String?
    var joinURL: String?
}

extension Runtime {
    /// fullAccess, denied, restricted, notDetermined, writeOnly
    static func calendarAccess() -> String {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: return "fullAccess"
        case .writeOnly: return "writeOnly"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .notDetermined: return "notDetermined"
        @unknown default: return "denied"
        }
    }

    /// The first video-call address in an event's link, location or notes.
    static func meetingLink(_ texts: [String?]) -> String? {
        let pattern = #"(?<![\w./-])https?://(?:meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}|(?:[\w-]+\.)?zoom\.us/(?:j|my|w)/[\w?=&.-]+|teams\.(?:microsoft|live)\.com/(?:l/meetup-join|meet)/[^\s"'<>),]+|[\w-]+\.webex\.com/[^\s"'<>),]+|whereby\.com/[\w-]+|facetime\.apple\.com/join[^\s"'<>),]*)"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        for text in texts.compactMap({ $0 }) {
            let range = NSRange(text.startIndex..., in: text)
            if let match = regex.firstMatch(in: text, range: range), let found = Range(match.range, in: text) {
                var link = String(text[found])
                while let last = link.last, ".,;".contains(last) { link.removeLast() }
                return link
            }
        }
        return nil
    }

    /// Events from the start of today to the end of tomorrow, earliest first.
    static func calendarEvents(now: Date = Date()) -> [CalendarEvent] {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else { return [] }
        let store = EKEventStore()
        let start = Calendar.current.startOfDay(for: now)
        guard let end = Calendar.current.date(byAdding: .day, value: 2, to: start) else { return [] }
        let predicate = store.predicateForEvents(withStart: start, end: end, calendars: nil)
        return store.events(matching: predicate)
            .filter { $0.status != .canceled }
            .sorted { $0.startDate < $1.startDate }
            .prefix(60)
            .map { event in
                CalendarEvent(
                    id: event.calendarItemIdentifier,
                    title: String((event.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(140)),
                    startsAt: event.startDate.timeIntervalSince1970 * 1000,
                    endsAt: event.endDate.map { $0.timeIntervalSince1970 * 1000 },
                    allDay: event.isAllDay,
                    calendar: event.calendar?.title,
                    joinURL: meetingLink([event.url?.absoluteString, event.location, event.notes]))
            }
    }

    func registerCalendar() {
        register("calendar.status") { _, context in
            try Self.requireLocalSettings(context)
            return .object(["access": .string(Self.calendarAccess())])
        }
        // macOS asks once; after that the answer lives in System Settings.
        register("calendar.requestAccess") { _, context in
            try Self.requireLocalSettings(context)
            if Self.calendarAccess() == "notDetermined" {
                _ = try? await EKEventStore().requestFullAccessToEvents()
            }
            return .object(["access": .string(Self.calendarAccess())])
        }
        register("calendar.events") { _, context in
            try Self.requireLocalSettings(context)
            return try JSONValue.from(Self.calendarEvents())
        }
    }
}
