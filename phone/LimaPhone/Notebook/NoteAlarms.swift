import Foundation
import SwiftUI
import UserNotifications
#if canImport(AlarmKit)
import AlarmKit
#endif

/// A one-off alarm you set from a note's suggestion. Phone-only: never synced.
struct NoteAlarm: Codable, Equatable, Sendable {
    enum Way: String, Codable, Sendable {
        /// An AlarmKit alarm (iOS 26 and later, once you allow alarms).
        case alarm
        /// A time-sensitive notification (older iOS, or alarms not allowed).
        case notification
    }

    var id: UUID
    var date: Date
    var label: String
    var way: Way
}

/// What NoteAlarms needs from AlarmKit and the notification center, so tests
/// can stand in for them.
@MainActor
protocol NoteAlarmBackend: AnyObject {
    /// AlarmKit is there (iOS 26 and later).
    var alarmsAvailable: Bool { get }
    /// nil until asked; then whether you allowed alarms.
    var alarmsAuthorized: Bool? { get }
    func requestAlarms() async -> Bool
    func scheduleAlarm(_ alarm: NoteAlarm) async throws
    func cancelAlarm(_ id: UUID)
    func requestNotifications() async -> Bool
    func scheduleNotification(_ alarm: NoteAlarm) async throws
    func cancelNotification(_ id: UUID)
}

/// Alarms from notes: an AlarmKit alarm on iOS 26 and later once you allow
/// alarms (the same permission recipe timers ask for, TimerAlarms), otherwise a
/// time-sensitive notification, as recipe timers ring on older iOS. Their ids are
/// kept in the app's defaults (no note text), so recipe timers' alarms
/// (TimerAlarms) leave them alone.
@MainActor
final class NoteAlarms {
    static let shared = NoteAlarms(backend: SystemNoteAlarms(), defaults: .standard)
    static let defaultsKey = "LimaNoteAlarms"

    enum Failure: LocalizedError, Equatable {
        case notAllowed
        case past

        var errorDescription: String? {
            switch self {
            case .notAllowed: "Lima can't ring alarms or send notifications. Allow them in Settings."
            case .past: "That time has passed."
            }
        }
    }

    let backend: any NoteAlarmBackend
    private let defaults: UserDefaults

    init(backend: any NoteAlarmBackend, defaults: UserDefaults) {
        self.backend = backend
        self.defaults = defaults
    }

    /// The ids of note alarms still to ring, with when.
    var scheduled: [UUID: Date] {
        let stored = defaults.dictionary(forKey: Self.defaultsKey) as? [String: Double] ?? [:]
        return Dictionary(uniqueKeysWithValues: stored.compactMap { key, value in UUID(uuidString: key).map { ($0, Date(timeIntervalSince1970: value)) } })
    }

    /// Whether AlarmKit's alarm `id` is a note's (so recipe timers leave it alone).
    static func owns(_ id: UUID) -> Bool { shared.scheduled[id] != nil }

    private func remember(_ alarm: NoteAlarm?, forget: UUID? = nil, now: Date = Date()) {
        var stored = defaults.dictionary(forKey: Self.defaultsKey) as? [String: Double] ?? [:]
        // An alarm that rang a day ago is gone from AlarmKit too.
        stored = stored.filter { $0.value > now.addingTimeInterval(-86_400).timeIntervalSince1970 }
        if let forget { stored[forget.uuidString] = nil }
        if let alarm { stored[alarm.id.uuidString] = alarm.date.timeIntervalSince1970 }
        defaults.set(stored, forKey: Self.defaultsKey)
    }

    /// Sets an alarm at `date`: AlarmKit when it can, a notification otherwise.
    func set(_ date: Date, label: String, now: Date = Date()) async throws -> NoteAlarm {
        guard date > now else { throw Failure.past }
        var alarm = NoteAlarm(id: UUID(), date: date, label: label, way: .alarm)
        var allowed = backend.alarmsAuthorized
        if backend.alarmsAvailable, allowed == nil { allowed = await backend.requestAlarms() }
        if backend.alarmsAvailable, allowed == true {
            // Remembered first: recipe timers' sync mustn't see an alarm it doesn't know.
            remember(alarm, now: now)
            do {
                try await backend.scheduleAlarm(alarm)
                return alarm
            } catch {
                remember(nil, forget: alarm.id, now: now)
            }
        }
        alarm.way = .notification
        guard await backend.requestNotifications() else { throw Failure.notAllowed }
        try await backend.scheduleNotification(alarm)
        remember(alarm, now: now)
        return alarm
    }

    /// Takes an alarm away again (Undo).
    func cancel(_ alarm: NoteAlarm) {
        switch alarm.way {
        case .alarm: backend.cancelAlarm(alarm.id)
        case .notification: backend.cancelNotification(alarm.id)
        }
        remember(nil, forget: alarm.id)
    }

    /// "7:00 AM", "Tomorrow 7:00 AM", "Fri 3:00 PM", "Jan 5 9:00 AM".
    nonisolated static func describe(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
        let time = date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).hour().minute())
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) { return "Tomorrow \(time)" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        let day = days < 7 ? date.formatted(style.weekday(.abbreviated)) : date.formatted(style.month(.abbreviated).day())
        return "\(day) \(time)"
    }
}

/// The phone's AlarmKit and notification center.
@MainActor
final class SystemNoteAlarms: NoteAlarmBackend {
    static let prefix = "lima-note-alarm:"

    var alarmsAvailable: Bool {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) { return true }
        #endif
        return false
    }

    var alarmsAuthorized: Bool? {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) {
            switch AlarmManager.shared.authorizationState {
            case .authorized: return true
            case .denied: return false
            case .notDetermined: return nil
            @unknown default: return false
            }
        }
        #endif
        return false
    }

    func requestAlarms() async -> Bool {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) {
            nonisolated(unsafe) let manager = AlarmManager.shared
            return (try? await manager.requestAuthorization()) == .authorized
        }
        #endif
        return false
    }

    func scheduleAlarm(_ alarm: NoteAlarm) async throws {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) {
            nonisolated(unsafe) let manager = AlarmManager.shared
            _ = try await manager.schedule(id: alarm.id, configuration: NoteAlarmKit.configuration(alarm))
        }
        #endif
    }

    func cancelAlarm(_ id: UUID) {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) { try? AlarmManager.shared.cancel(id: id) }
        #endif
    }

    func requestNotifications() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .denied: return false
        default: return (try? await center.requestAuthorization(options: [.alert, .sound])) == true
        }
    }

    func scheduleNotification(_ alarm: NoteAlarm) async throws {
        let content = UNMutableNotificationContent()
        content.title = alarm.label
        content.body = "From your note"
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: alarm.date)
        let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.prefix + alarm.id.uuidString, content: content, trigger: trigger))
    }

    func cancelNotification(_ id: UUID) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.prefix + id.uuidString])
    }
}

#if canImport(AlarmKit)
/// What a note's alarm carries: only its label.
@available(iOS 26, *)
struct NoteAlarmMetadata: AlarmMetadata {
    var label: String
}

/// A note's alarm: a fixed time, one alert, Lima's tint (recipe timers' own,
/// CookTimerAlarm). It has no countdown, so no Live Activity.
@available(iOS 26, *)
enum NoteAlarmKit {
    static func configuration(_ alarm: NoteAlarm) -> AlarmManager.AlarmConfiguration<NoteAlarmMetadata> {
        let title = LocalizedStringResource(stringLiteral: alarm.label)
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = AlarmPresentation.Alert(title: title)
        } else {
            alert = AlarmPresentation.Alert(title: title, stopButton: AlarmButton(text: "Done", textColor: .white, systemImageName: "checkmark"))
        }
        let attributes = AlarmAttributes(presentation: AlarmPresentation(alert: alert), metadata: NoteAlarmMetadata(label: alarm.label),
                                         tintColor: CookTimerAlarm.tint)
        return .alarm(schedule: .fixed(alarm.date), attributes: attributes)
    }
}
#endif
