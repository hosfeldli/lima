import AppIntents
import Foundation
import SwiftUI
import WidgetKit
#if canImport(AlarmKit)
import AlarmKit
#endif

/// What you can do to a recipe timer from its alarm, its Live Activity or the widget.
/// Stop ends it whatever it's doing (running, paused or ringing), everywhere.
enum TimerAction: String, Codable, Sendable {
    case pause, resume, addFive, putAway, stop
}

/// A timer's alarm, as AlarmKit carries it to the Live Activity (the widget
/// extension draws it): which timer it is and what to call it.
struct CookTimerMetadata: Codable, Hashable, Sendable {
    var sid: String
    var recipe: String
    var saved: Bool
    var label: String
    var title: String
}

#if canImport(AlarmKit)
@available(iOS 26, *)
extension CookTimerMetadata: AlarmMetadata {}

/// The alarm a running recipe timer is on iOS 26 and later: a countdown with
/// Lima's look, Done (puts the timer away, as tapping a done timer does) and
/// 5 More Minutes on the alert, Pause and Resume on the countdown.
@available(iOS 26, *)
enum CookTimerAlarm {
    static let tint = Color(red: 0xE8 / 255, green: 0xE9 / 255, blue: 0xEC / 255)

    static func configuration(_ metadata: CookTimerMetadata, seconds: TimeInterval, alarm: UUID) -> AlarmManager.AlarmConfiguration<CookTimerMetadata> {
        let alert = AlarmPresentation.Alert(
            title: "\(metadata.label) is up",
            stopButton: AlarmButton(text: "Done", textColor: .white, systemImageName: "checkmark"),
            secondaryButton: AlarmButton(text: "5 More Minutes", textColor: .white, systemImageName: "plus"),
            secondaryButtonBehavior: .custom)
        let presentation = AlarmPresentation(
            alert: alert,
            countdown: .init(title: "\(metadata.label)", pauseButton: AlarmButton(text: "Pause", textColor: .white, systemImageName: "pause.fill")),
            paused: .init(title: "Paused", resumeButton: AlarmButton(text: "Resume", textColor: .white, systemImageName: "play.fill")))
        let attributes = AlarmAttributes(presentation: presentation, metadata: metadata, tintColor: tint)
        return .timer(duration: max(1, seconds), attributes: attributes,
                      stopIntent: CookTimerIntent(.putAway, metadata, alarm: alarm),
                      secondaryIntent: CookTimerIntent(.addFive, metadata, alarm: alarm))
    }
}
#endif

/// Pause, Resume, 5 More Minutes or Done from a timer's alarm or Live Activity.
/// The system runs it in the app. With the phone unlocked the app does it to the
/// timer (CookTimers, synced); while it's locked Lima's files can't be read, so it
/// acts on the alarm itself and leaves the action in the App Group's
/// `timer-actions.json` for the app to apply, stamped when you did it.
struct CookTimerIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Recipe Timer"
    static let isDiscoverable = false

    @Parameter(title: "Timer") var sid: String
    @Parameter(title: "Action") var action: String
    @Parameter(title: "Alarm") var alarm: String
    @Parameter(title: "Recipe") var recipe: String
    @Parameter(title: "Saved") var saved: Bool
    @Parameter(title: "Label") var label: String
    @Parameter(title: "Recipe Title") var recipeTitle: String

    init() {}

    init(_ action: TimerAction, _ metadata: CookTimerMetadata, alarm: UUID?) {
        self.sid = metadata.sid
        self.action = action.rawValue
        self.alarm = alarm?.uuidString ?? ""
        self.recipe = metadata.recipe
        self.saved = metadata.saved
        self.label = metadata.label
        self.recipeTitle = metadata.title
    }

    var metadata: CookTimerMetadata { CookTimerMetadata(sid: sid, recipe: recipe, saved: saved, label: label, title: recipeTitle) }

    @MainActor
    func perform() async throws -> some IntentResult {
        guard let action = TimerAction(rawValue: action) else { return .result() }
        let at = Date()
        if let handler = TimerInbox.handler, await handler(action, sid, at) { return .result() }
        await TimerInbox.whileLocked(action, metadata, alarm: UUID(uuidString: alarm), at: at)
        return .result()
    }
}

/// Timer actions that arrive from outside the app's screens.
@MainActor
enum TimerInbox {
    /// Set by the app: applies an action to the timer now and says whether it could
    /// (false while the phone is locked).
    static var handler: ((TimerAction, String, Date) async -> Bool)?

    struct Entry: Codable, Equatable, Sendable {
        var sid: String
        var action: TimerAction
        /// Milliseconds since 1970: when you did it.
        var at: Double
    }

    static var inbox: URL? { LimaGroup.folder?.appendingPathComponent("timer-actions.json") }

    static func queue(_ entry: Entry, at url: URL? = TimerInbox.inbox) {
        guard let url else { return }
        var entries = pending(at: url)
        entries.append(entry)
        if let data = try? JSONEncoder().encode(Array(entries.suffix(50))) { try? LimaGroup.write(data, to: url) }
    }

    static func pending(at url: URL? = TimerInbox.inbox) -> [Entry] {
        guard let url, let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    /// The actions left while the phone was locked, oldest first; the file is emptied.
    static func take(at url: URL? = TimerInbox.inbox) -> [Entry] {
        let entries = pending(at: url)
        if let url, !entries.isEmpty { try? FileManager.default.removeItem(at: url) }
        return entries.sorted { $0.at < $1.at }
    }

    /// With the phone locked: the alarm changes now, the widgets show it, and the
    /// timer itself changes when Lima next opens.
    static func whileLocked(_ action: TimerAction, _ metadata: CookTimerMetadata, alarm: UUID?, at: Date) async {
        let ms = (at.timeIntervalSince1970 * 1000).rounded()
        queue(Entry(sid: metadata.sid, action: action, at: ms))
        #if canImport(AlarmKit)
        if #available(iOS 26, *), let alarm {
            nonisolated(unsafe) let manager = AlarmManager.shared
            switch action {
            case .pause: try? manager.pause(id: alarm)
            case .resume: try? manager.resume(id: alarm)
            case .addFive:
                try? manager.cancel(id: alarm)
                let next = UUID()
                _ = try? await manager.schedule(id: next, configuration: CookTimerAlarm.configuration(metadata, seconds: 300, alarm: next))
            case .putAway: break
            case .stop: try? manager.cancel(id: alarm)
            }
        }
        #endif
        if let url = WidgetSnapshot.url {
            let snapshot = WidgetSnapshot.read(from: url).applying(action, to: metadata.sid, at: at)
            if let data = try? snapshot.data() { try? LimaGroup.write(data, to: url) }
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}

extension WidgetSnapshot {
    /// The snapshot with an action done to one timer, before the app has done it.
    func applying(_ action: TimerAction, to sid: String, at now: Date) -> WidgetSnapshot {
        var copy = self
        guard let at = copy.timers.firstIndex(where: { $0.sid == sid }) else { return copy }
        var timer = copy.timers[at]
        switch action {
        case .pause:
            guard let endsAt = timer.endsAt else { return copy }
            timer.remaining = max(0, endsAt.timeIntervalSince(now))
            timer.endsAt = nil
            timer.paused = true
        case .resume:
            timer.endsAt = now.addingTimeInterval(max(1, timer.remaining ?? 0))
            timer.remaining = nil
            timer.paused = false
        case .addFive:
            if timer.paused { timer.remaining = (timer.remaining ?? 0) + 300 } else {
                timer.endsAt = max(timer.endsAt ?? now, now).addingTimeInterval(300)
            }
            timer.duration += 300
        case .putAway, .stop:
            copy.timers.remove(at: at)
            return copy
        }
        copy.timers[at] = timer
        return copy
    }
}
