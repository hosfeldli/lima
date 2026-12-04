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
        // A reminder in the Reminders app (⌘K: Remind Me About This Tab).
        // You asked for it, so macOS's prompt may show the first time.
        register("reminders.add") { params, context in
            try Self.requireLocalSettings(context)
            let store = EKEventStore()
            if EKEventStore.authorizationStatus(for: .reminder) == .notDetermined { _ = try? await store.requestFullAccessToReminders() }
            guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess, let list = store.defaultCalendarForNewReminders() else {
                throw BridgeError(.notAuthorized, "Lima can't add reminders. Allow it in System Settings → Privacy & Security → Reminders.")
            }
            let reminder = EKReminder(eventStore: store)
            reminder.calendar = list
            reminder.title = String(try params.string("title").prefix(300))
            reminder.notes = params.optionalString("notes").map { String($0.prefix(4000)) }
            if let link = params.optionalString("url"), let url = URL(string: link), ["http", "https"].contains(url.scheme) { reminder.url = url }
            if let due = params?["due"]?.doubleValue {
                let date = Date(timeIntervalSince1970: due / 1000)
                reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
                reminder.addAlarm(EKAlarm(absoluteDate: date))
            }
            try store.save(reminder, commit: true)
            return .object(["title": .string(reminder.title), "list": .string(list.title)])
        }
        // An event from text that names a time ("lunch Friday at 1pm"),
        // in your default calendar.
        register("calendar.addEvent") { params, context in
            try Self.requireLocalSettings(context)
            let text = String(try params.string("text").prefix(2000))
            guard let when = Self.eventTime(in: text) else {
                throw BridgeError(.badRequest, "There's no date or time in that text.")
            }
            let store = EKEventStore()
            if EKEventStore.authorizationStatus(for: .event) == .notDetermined { _ = try? await store.requestFullAccessToEvents() }
            let status = EKEventStore.authorizationStatus(for: .event)
            guard status == .fullAccess || status == .writeOnly, let calendar = store.defaultCalendarForNewEvents else {
                throw BridgeError(.notAuthorized, "Lima can't add events. Allow it in System Settings → Privacy & Security → Calendars.")
            }
            let event = EKEvent(eventStore: store)
            event.calendar = calendar
            event.title = String((params.optionalString("title") ?? when.title).prefix(200))
            event.startDate = when.start
            event.endDate = when.start.addingTimeInterval(when.duration)
            event.isAllDay = when.allDay
            if let link = params.optionalString("url"), let url = URL(string: link), ["http", "https"].contains(url.scheme) { event.url = url }
            event.notes = text
            try store.save(event, span: .thisEvent, commit: true)
            return .object(["title": .string(event.title), "startsAt": .number(when.start.timeIntervalSince1970 * 1000), "calendar": .string(calendar.title)])
        }
    }

    /// The first date in `text` (Foundation's data detector), with a title
    /// from the rest of the text: an hour long, or all day without a time.
    static func eventTime(in text: String, now: Date = Date()) -> (start: Date, duration: TimeInterval, allDay: Bool, title: String)? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue),
              let match = detector.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let date = match.date,
              let range = Range(match.range, in: text) else { return nil }
        let phrase = text[range].lowercased()
        let hasTime = phrase.range(of: #"\d(:\d\d)?\s*(am|pm|a\.m\.|p\.m\.)|\d:\d\d|\bnoon\b|\bmidnight\b|\bat\s+\d"#, options: .regularExpression) != nil
        var title = text.replacingCharacters(in: range, with: " ")
            .replacingOccurrences(of: #"\s+(on|at|by)\s*$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
        if title.isEmpty { title = "Event" }
        let start = hasTime ? date : Calendar.current.startOfDay(for: date)
        let duration = match.duration > 0 ? match.duration : hasTime ? 3600 : 86400
        return (start, duration, !hasTime, String(title.split(separator: "\n").first ?? "Event").trimmingCharacters(in: .whitespaces))
    }
}
