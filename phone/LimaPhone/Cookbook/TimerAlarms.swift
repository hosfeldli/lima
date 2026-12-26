import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

/// An alarm as Lima sees it in AlarmKit.
enum AlarmPhase: String, Codable, Sendable { case countdown, paused, alerting }

/// What TimerAlarms needs from AlarmKit, so tests can stand in for it.
@MainActor
protocol AlarmScheduling: AnyObject {
    /// AlarmKit is there (iOS 26 and later).
    var available: Bool { get }
    /// nil until asked; then whether you allowed alarms.
    var authorized: Bool? { get }
    func requestAuthorization() async -> Bool
    func schedule(_ metadata: CookTimerMetadata, seconds: TimeInterval, id: UUID) async throws
    func pause(_ id: UUID) throws
    func resume(_ id: UUID) throws
    func cancel(_ id: UUID) throws
    /// Lima's alarms in AlarmKit now.
    func alarms() -> [UUID: AlarmPhase]
    /// Calls `changed` when AlarmKit's alarms change, until the task is cancelled.
    func watch(_ changed: @escaping @MainActor () -> Void) -> Task<Void, Never>?
}

/// Recipe timers as AlarmKit countdown alarms (iOS 26 and later, once you allow
/// them): each running timer, the Macs' too, is one alarm, mapped by its sync id
/// in `Sync/alarms.json`. CookTimers keeps the model and the sync; this only makes
/// the alarms follow it. A pause pauses the alarm, a resume resumes it, a new end
/// (Add 5 Minutes, a Mac's change) replaces it, a reset or a timer gone cancels it,
/// and a done timer's alarm rings until you stop it. Stopping it (Done) puts the
/// timer away, as tapping a done timer does; Pause and Resume on the alarm itself
/// change the timer too.
@MainActor
final class TimerAlarms {
    struct Record: Codable, Equatable, Sendable {
        var id: UUID
        var phase: AlarmPhase
        /// A running alarm's end (ms), as the timer's `endsAt` was when it was set.
        var endsAt: Double?
        /// A paused alarm's time left (ms).
        var remainingMs: Double?
    }

    enum Step: Equatable, Sendable {
        case schedule(sid: String, seconds: TimeInterval)
        case pause(sid: String, id: UUID)
        case resume(sid: String, id: UUID)
        case cancel(id: UUID)
        /// You did this to the alarm outside Lima: the timer follows.
        case timer(sid: String, TimerAction)
    }

    /// How close a time must be to count as the same (ms): a device's change and
    /// the alarm's own clock differ by a moment.
    static let slack = 3000.0

    /// What to do to the alarms so they match the timers. `records` is what Lima
    /// set before; `live` is what AlarmKit has now. Returns the steps and the
    /// records afterwards (a scheduled alarm's record is filled in when it's made).
    static func plan(timers: [CookTimers.Timer], records: [String: Record], live: [UUID: AlarmPhase], now: Date) -> ([Step], [String: Record]) {
        let ms = CookTimers.Timer.ms(now)
        var steps: [Step] = []
        var kept: [String: Record] = [:]
        let byID = Dictionary(timers.map { ($0.sid, $0) }, uniquingKeysWith: { first, _ in first })

        for (sid, record) in records.sorted(by: { $0.key < $1.key }) {
            let timer = byID[sid]
            let status = timer?.status(at: now)
            guard let phase = live[record.id] else {
                // Gone from AlarmKit: it rang and you stopped it (Done), so the
                // timer is put away as tapping a done timer does.
                if record.phase == .countdown, status == .done || status == .running && (timer?.endsAt ?? .infinity) <= ms + slack {
                    steps.append(.timer(sid: sid, .putAway))
                }
                continue
            }
            guard let timer, let status, status != .reset else {
                steps.append(.cancel(id: record.id))
                continue
            }
            switch status {
            case .running:
                if phase == .paused, record.phase == .countdown, abs((record.endsAt ?? 0) - (timer.endsAt ?? 0)) < slack {
                    // Paused on the alarm itself.
                    var paused = record
                    paused.phase = .paused
                    paused.remainingMs = max(0, (record.endsAt ?? ms) - ms)
                    paused.endsAt = nil
                    kept[sid] = paused
                    steps.append(.timer(sid: sid, .pause))
                } else if phase != .paused, record.phase == .countdown, abs((record.endsAt ?? 0) - (timer.endsAt ?? 0)) < slack {
                    kept[sid] = record
                } else if record.phase == .paused, abs(ms + (record.remainingMs ?? 0) - (timer.endsAt ?? 0)) < slack {
                    steps.append(.resume(sid: sid, id: record.id))
                    kept[sid] = Record(id: record.id, phase: .countdown, endsAt: timer.endsAt)
                } else {
                    steps.append(.cancel(id: record.id))
                    steps.append(.schedule(sid: sid, seconds: timer.left(at: now)))
                }
            case .paused:
                if phase == .countdown, record.phase == .paused {
                    // Resumed on the alarm itself.
                    kept[sid] = Record(id: record.id, phase: .countdown, endsAt: ms + (record.remainingMs ?? 0))
                    steps.append(.timer(sid: sid, .resume))
                } else if record.phase == .paused {
                    kept[sid] = record
                } else if phase == .paused {
                    // Paused on the alarm, and the timer too (from the alarm, while locked).
                    kept[sid] = Record(id: record.id, phase: .paused, remainingMs: timer.remainingMs)
                } else if record.phase == .countdown, abs((record.endsAt ?? 0) - ms - (timer.remainingMs ?? 0)) < slack {
                    steps.append(.pause(sid: sid, id: record.id))
                    kept[sid] = Record(id: record.id, phase: .paused, remainingMs: timer.remainingMs)
                } else {
                    steps.append(.cancel(id: record.id))
                }
            case .done:
                // It's ringing, or about to: leave it until you stop it.
                if record.phase == .countdown { kept[sid] = record } else { steps.append(.cancel(id: record.id)) }
            case .reset:
                steps.append(.cancel(id: record.id))
            }
        }
        // Running timers without an alarm get one, if there's a second left.
        for timer in timers where timer.status(at: now) == .running && kept[timer.sid] == nil {
            let alreadyScheduled = steps.contains { if case .schedule(timer.sid, _) = $0 { true } else { false } }
            let putAway = steps.contains { if case .timer(timer.sid, .putAway) = $0 { true } else { false } }
            if !alreadyScheduled, !putAway, timer.left(at: now) >= 1 { steps.append(.schedule(sid: timer.sid, seconds: timer.left(at: now))) }
        }
        // Alarms Lima doesn't know of any more (a crash between two steps): cancelled.
        let known = Set(records.values.map(\.id))
        for id in live.keys.sorted(by: { $0.uuidString < $1.uuidString }) where !known.contains(id) { steps.append(.cancel(id: id)) }
        return (steps, kept)
    }

    let scheduler: any AlarmScheduling
    private let file: URL
    private var records: [String: Record]
    private var asked = false

    init(file: URL, scheduler: any AlarmScheduling) {
        self.file = file
        self.scheduler = scheduler
        self.records = (try? JSONDecoder().decode([String: Record].self, from: Data(contentsOf: file))) ?? [:]
    }

    /// The scheduler for this phone: AlarmKit on iOS 26 and later, otherwise none.
    static func system() -> any AlarmScheduling {
        #if canImport(AlarmKit)
        if #available(iOS 26, *) { return AlarmKitScheduler() }
        #endif
        return NoAlarms()
    }

    /// Whether timers ring as alarms (so not as notifications). Asks the first time
    /// a timer runs and alarms haven't been asked about.
    func active(wantsOne: Bool) async -> Bool {
        guard scheduler.available else { return false }
        if scheduler.authorized == nil, wantsOne, !asked {
            asked = true
            return await scheduler.requestAuthorization()
        }
        return scheduler.authorized == true
    }

    /// Makes the alarms match `timers`; tells `act` what you did on an alarm.
    func sync(_ timers: [CookTimers.Timer], metadata: (CookTimers.Timer) -> CookTimerMetadata,
              act: (String, TimerAction) -> Void, now: Date = Date()) async {
        let (steps, after) = Self.plan(timers: timers, records: records, live: scheduler.alarms(), now: now)
        records = after
        let byID = Dictionary(timers.map { ($0.sid, $0) }, uniquingKeysWith: { first, _ in first })
        for step in steps {
            switch step {
            case .cancel(let id): try? scheduler.cancel(id)
            case .pause(_, let id): try? scheduler.pause(id)
            case .resume(_, let id): try? scheduler.resume(id)
            case .schedule(let sid, let seconds):
                guard let timer = byID[sid] else { continue }
                let id = UUID()
                do {
                    try await scheduler.schedule(metadata(timer), seconds: seconds, id: id)
                    records[sid] = Record(id: id, phase: .countdown, endsAt: timer.endsAt)
                } catch {}
            case .timer(let sid, let action): act(sid, action)
            }
        }
        save()
    }

    /// Cancels every alarm Lima set (alarms turned off, or notifications instead).
    func cancelAll() {
        for id in Set(records.values.map(\.id)).union(scheduler.alarms().keys) { try? scheduler.cancel(id) }
        records = [:]
        save()
    }

    var hasAlarms: Bool { !records.isEmpty }

    /// The alarm a timer rings with, if it has one now.
    func alarm(for sid: String) -> UUID? { records[sid]?.id }

    private func save() {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        if let data = try? encoder.encode(records) { try? LocalFiles.write(data, to: file) }
    }
}

/// iOS 18 to 25: no AlarmKit, so timers ring as notifications.
@MainActor
final class NoAlarms: AlarmScheduling {
    var available: Bool { false }
    var authorized: Bool? { false }
    func requestAuthorization() async -> Bool { false }
    func schedule(_ metadata: CookTimerMetadata, seconds: TimeInterval, id: UUID) async throws {}
    func pause(_ id: UUID) throws {}
    func resume(_ id: UUID) throws {}
    func cancel(_ id: UUID) throws {}
    func alarms() -> [UUID: AlarmPhase] { [:] }
    func watch(_ changed: @escaping @MainActor () -> Void) -> Task<Void, Never>? { nil }
}

#if canImport(AlarmKit)
@available(iOS 26, *)
@MainActor
final class AlarmKitScheduler: AlarmScheduling {
    private let manager = AlarmManager.shared

    var available: Bool { true }

    var authorized: Bool? {
        switch manager.authorizationState {
        case .authorized: true
        case .denied: false
        case .notDetermined: nil
        @unknown default: false
        }
    }

    func requestAuthorization() async -> Bool {
        // AlarmManager isn't Sendable; its shared instance is safe to call from here.
        nonisolated(unsafe) let manager = AlarmManager.shared
        return (try? await manager.requestAuthorization()) == .authorized
    }

    func schedule(_ metadata: CookTimerMetadata, seconds: TimeInterval, id: UUID) async throws {
        nonisolated(unsafe) let manager = AlarmManager.shared
        _ = try await manager.schedule(id: id, configuration: CookTimerAlarm.configuration(metadata, seconds: seconds, alarm: id))
    }

    func pause(_ id: UUID) throws { try manager.pause(id: id) }
    func resume(_ id: UUID) throws { try manager.resume(id: id) }
    func cancel(_ id: UUID) throws { try manager.cancel(id: id) }

    func alarms() -> [UUID: AlarmPhase] {
        // A note's alarm (NoteAlarms) isn't a timer's: left alone here.
        let all = ((try? manager.alarms) ?? []).filter { !NoteAlarms.owns($0.id) }
        return Dictionary(all.compactMap { alarm -> (UUID, AlarmPhase)? in
            switch alarm.state {
            case .countdown, .scheduled: (alarm.id, .countdown)
            case .paused: (alarm.id, .paused)
            case .alerting: (alarm.id, .alerting)
            @unknown default: nil
            }
        }, uniquingKeysWith: { first, _ in first })
    }

    /// AlarmKit's changes while Lima is open (you paused or stopped one).
    func watch(_ changed: @escaping @MainActor () -> Void) -> Task<Void, Never>? {
        Task { @MainActor in
            for await _ in manager.alarmUpdates { changed() }
        }
    }
}
#endif
