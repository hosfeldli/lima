import Foundation
import Observation
import UIKit
import UserNotifications

/// Kitchen timers from a recipe's own times. Each running one is also an alarm
/// (AlarmKit, iOS 26 and later, once you allow it: TimerAlarms) or else a
/// time-sensitive local notification, so it rings with the screen off or Lima in
/// the background.
///
/// A Cookbook recipe's timers sync with your Macs when the phone is paired
/// (PhoneSync): each one is known everywhere by its sync id (recipe id, step,
/// place in the step) and every start, pause, added minutes and reset stamps
/// `rev` and `by`. Lima's own `timer-sync.sys.mjs` merges the devices' pictures,
/// through the module host, exactly as the Mac does; the phone then puts the
/// merged picture back on the relay's "timers" channel. A recipe found on a page
/// and not saved keeps its timers on the phone.
@Observable
@MainActor
final class CookTimers: NSObject {
    static let shared = CookTimers(file: LocalFiles.root.appendingPathComponent("Sync/timers.json"), sync: .shared,
                                   alarms: TimerAlarms.system())
    static let channel = "timers"
    /// A state on the relay lasts a day (its tombstones last as long).
    static let ttl = 24 * 3600

    enum State: String, Codable, Sendable { case running, paused, done, reset }

    /// A timer as it travels (timer-sync.sys.mjs `cleanTimer`), and as the phone shows it.
    struct Timer: Identifiable, Equatable, Codable, Sendable {
        var sid: String
        var cookbook: String
        var step: Int
        var index: Int
        var state: State
        var rev: Double
        var by: String
        var title: String
        var label: String
        var durationMs: Double
        var endsAt: Double?
        var remainingMs: Double?

        var id: String { sid }
        var seconds: Int { Int((durationMs / 1000).rounded()) }

        /// What the user sees: a running timer whose time has passed is done (statusAt).
        func status(at now: Date) -> State {
            if state == .running, let endsAt, endsAt <= Self.ms(now) { return .done }
            return state
        }

        func left(at now: Date) -> TimeInterval {
            switch status(at: now) {
            case .running: max(0, ((endsAt ?? 0) - Self.ms(now)) / 1000)
            case .paused: (remainingMs ?? 0) / 1000
            default: 0
            }
        }

        func finished(at now: Date) -> Bool { status(at: now) == .done }
        var shown: Bool { state != .reset }

        static func ms(_ date: Date) -> Double { (date.timeIntervalSince1970 * 1000).rounded() }
    }

    /// Every timer the phone knows, synced and local, newest first. Resets are kept
    /// as tombstones (for the merge) but never shown.
    private(set) var all: [Timer] = []
    /// Runs (Cook along's step), as timer-sync carries them: the Macs' and this
    /// phone's, merged like the timers.
    private(set) var runs: [JSON] = []
    /// Runs of recipes that aren't in the Cookbook: on this phone only.
    private(set) var localRuns: [JSON] = []
    /// Timers of recipes that aren't in the Cookbook: on this phone only.
    @ObservationIgnored private var local: Set<String> = []
    @ObservationIgnored private let file: URL
    @ObservationIgnored private let sync: PhoneSync
    @ObservationIgnored private let cookbook: (String) -> Bool
    @ObservationIgnored private var asked = false
    @ObservationIgnored private var publishing: Task<Void, Never>?
    /// What this phone last put on the relay, to republish only what changed.
    @ObservationIgnored private var published: [String] = []
    @ObservationIgnored private var loaded = false
    /// The timers' alarms, kept beside the timers in `alarms.json`.
    @ObservationIgnored let alarms: TimerAlarms
    /// Alarms and notifications are brought up to date one pass at a time.
    @ObservationIgnored private var scheduling: Task<Void, Never>?
    @ObservationIgnored private var watching: Task<Void, Never>?
    /// Told after every change, here or from a Mac (the widgets' snapshot).
    @ObservationIgnored var onSettle: (@MainActor () -> Void)?

    init(file: URL, sync: PhoneSync, cookbook: @escaping (String) -> Bool = { CookbookStore.shared.record($0) != nil },
         alarms scheduler: (any AlarmScheduling)? = nil) {
        self.file = file
        self.sync = sync
        self.cookbook = cookbook
        self.alarms = TimerAlarms(file: file.deletingLastPathComponent().appendingPathComponent("alarms.json"), scheduler: scheduler ?? NoAlarms())
        super.init()
        sync.onChange[Self.channel] = { [weak self] in await self?.pull() }
        // The Cookbook switched off here: the phone's timers leave the relay
        // (an empty state), as a Mac's do; on, they're read and sent again.
        sync.onKind.append { [weak self] kind, on in
            guard kind == "cookbook", let self else { return }
            if on { await self.pull(); self.publishSoon() } else { try? await self.sync.clear(Self.channel) }
        }
    }

    /// Timers shown for a recipe, wherever they were started.
    func timers(for recipe: String) -> [Timer] { visible.filter { $0.cookbook == recipe } }

    var visible: [Timer] { all.filter(\.shown) }

    /// The timer at a recipe's step and place, if one is running, paused or done.
    func timer(recipe: String, step: Int, index: Int) -> Timer? {
        visible.first { $0.cookbook == recipe && $0.step == step && $0.index == index }
    }

    /// The sync id timer-sync gives a Cookbook timer (`timerSyncId`): recipe/step/index.
    static func syncID(_ recipe: String, _ step: Int, _ index: Int) -> String { "\(recipe)/\(step)/\(index)" }

    // MARK: What you do

    @discardableResult
    func start(label: String, recipe: String, recipeTitle: String, step: Int, index: Int, seconds: Int) -> Timer {
        let now = Date()
        var timer = Timer(sid: Self.syncID(recipe, step, index), cookbook: recipe, step: step, index: index, state: .running,
                          rev: 0, by: "", title: recipeTitle, label: label, durationMs: Double(max(1, seconds)) * 1000,
                          endsAt: Timer.ms(now) + Double(max(1, seconds)) * 1000, remainingMs: nil)
        if !cookbook(recipe) { local.insert(timer.sid) }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        timer = change(timer, at: now)
        return timer
    }

    func pause(_ sid: String) { pause(sid, at: Date()) }

    private func pause(_ sid: String, at now: Date) {
        guard var timer = find(sid), timer.status(at: now) == .running else { return }
        timer.remainingMs = max(0, (timer.endsAt ?? 0) - Timer.ms(now))
        timer.endsAt = nil
        timer.state = .paused
        change(timer, at: now)
    }

    func resume(_ sid: String) { resume(sid, at: Date()) }

    private func resume(_ sid: String, at now: Date) {
        guard var timer = find(sid), timer.state == .paused else { return }
        timer.endsAt = Timer.ms(now) + max(1000, timer.remainingMs ?? 0)
        timer.remainingMs = nil
        timer.state = .running
        change(timer, at: now)
    }

    /// Five more minutes: on a running or paused timer, or a done one again from now.
    func addFive(_ sid: String) { addFive(sid, at: Date()) }

    private func addFive(_ sid: String, at now: Date) {
        let five = 5 * 60 * 1000.0
        guard var timer = find(sid) else { return }
        switch timer.status(at: now) {
        case .running: timer.endsAt = (timer.endsAt ?? Timer.ms(now)) + five
        case .paused: timer.remainingMs = (timer.remainingMs ?? 0) + five
        case .done:
            timer.state = .running
            timer.endsAt = Timer.ms(now) + five
        case .reset: return
        }
        timer.durationMs = min(3 * 24 * 3600 * 1000, timer.durationMs + five)
        change(timer, at: now)
    }

    /// Stops it everywhere: a reset, kept a day so no device brings it back.
    func reset(_ sid: String) { reset(sid, at: Date()) }

    private func reset(_ sid: String, at now: Date) {
        guard var timer = find(sid), timer.state != .reset else { return }
        timer.state = .reset
        timer.endsAt = nil
        timer.remainingMs = nil
        change(timer, at: now)
    }

    /// What you did on a timer's alarm or Live Activity, at `at`: Pause, Resume,
    /// 5 More Minutes, or Done, which puts it away as tapping a done timer does.
    /// Left out if the timer changed after that (on a Mac, say), so a late action
    /// never undoes a newer one.
    func apply(_ action: TimerAction, to sid: String, at: Date) {
        load()
        guard let timer = find(sid), timer.rev <= Timer.ms(at) else { return }
        switch action {
        case .pause: pause(sid, at: at)
        case .resume: resume(sid, at: at)
        case .addFive: addFive(sid, at: at)
        case .putAway: if timer.status(at: Date()) != .paused { reset(sid, at: at) }
        case .stop: reset(sid, at: at)
        }
    }

    /// The actions an alarm left while the phone was locked (TimerInbox), applied
    /// in order as of when you did them.
    func applyLeftActions() {
        for entry in TimerInbox.take() {
            apply(entry.action, to: entry.sid, at: Date(timeIntervalSince1970: entry.at / 1000))
        }
    }

    /// Follows AlarmKit while Lima is in front: a Pause or Done on an alarm
    /// changes its timer at once.
    func watchAlarms(_ on: Bool) {
        watching?.cancel()
        watching = on ? alarms.scheduler.watch { [weak self] in self?.reschedule() } : nil
    }

    /// Pause a running timer, resume a paused one, put away a done one.
    func toggle(_ sid: String) {
        guard let timer = find(sid) else { return }
        switch timer.status(at: Date()) {
        case .running: pause(sid)
        case .paused: resume(sid)
        case .done: reset(sid)
        case .reset: break
        }
    }

    private func find(_ sid: String) -> Timer? { all.first { $0.sid == sid } }

    // MARK: Cook along

    /// The runs going now (none stopped), synced and local.
    var activeRuns: [JSON] { (runs + localRuns).filter { $0["stopped"].bool != true } }

    /// Cook along is on `step` of a recipe's `steps`, as LimaRecipeTimers `run` keeps
    /// it: stamped like a timer, and (for a Cookbook recipe) on its way to the Macs.
    func setRun(recipe: String, step: Int, steps: Int, title: String) {
        let now = Timer.ms(Date())
        let existing = (runs + localRuns).first { $0["cookbook"].string == recipe }
        let count = max(1, min(200, steps))
        let started = existing?["stopped"].bool == false ? existing?["startedAt"].number ?? now : now
        if existing?["stopped"].bool == false, existing?["step"].int == min(count - 1, max(0, step)), existing?["steps"].int == count { return }
        changeRun(["cookbook": .string(recipe), "stopped": false, "steps": JSON(count), "step": JSON(min(count - 1, max(0, step))),
                   "startedAt": .number(started), "title": .string(String(title.prefix(120)))], existing: existing, at: now)
    }

    /// Cook along ended for a recipe, everywhere.
    func stopRun(recipe: String) {
        let existing = (runs + localRuns).first { $0["cookbook"].string == recipe }
        guard existing?["stopped"].bool == false else { return }
        changeRun(["cookbook": .string(recipe), "stopped": true, "steps": 1, "step": 0, "startedAt": 0, "title": ""],
                  existing: existing, at: Timer.ms(Date()))
    }

    private func changeRun(_ fields: [String: JSON], existing: JSON?, at now: Double) {
        load()
        var run = fields
        run["rev"] = .number(max(now, (existing?["rev"].number ?? 0) + 1))
        run["by"] = .string(sync.handle ?? PhoneSync.name)
        let recipe = fields["cookbook"]?.string ?? ""
        runs.removeAll { $0["cookbook"].string == recipe }
        localRuns.removeAll { $0["cookbook"].string == recipe }
        if cookbook(recipe) {
            runs.insert(.object(run), at: 0)
            settle()
            publishSoon()
        } else if run["stopped"]?.bool != true {
            localRuns.insert(.object(run), at: 0)
        }
    }

    /// Stamps a change by this phone and applies it. A change on a synced timer
    /// then goes to the relay.
    @discardableResult
    private func change(_ edited: Timer, at now: Date) -> Timer {
        load()
        var timer = edited
        timer.rev = max(Timer.ms(now), (find(timer.sid)?.rev ?? 0) + 1)
        timer.by = sync.handle ?? PhoneSync.name
        all.removeAll { $0.sid == timer.sid }
        all.insert(timer, at: 0)
        if timer.state == .reset { local.remove(timer.sid) }
        settle()
        if !local.contains(timer.sid) { publishSoon() }
        return timer
    }

    // MARK: Sync

    /// Reads the saved picture once, at launch.
    func load() {
        guard !loaded else { return }
        loaded = true
        guard let saved = LocalFiles.read(file) else { return }
        let kept = (try? saved["timers"].decode([Timer].self)) ?? []
        all = (all + kept.filter { timer in !all.contains { $0.sid == timer.sid } }).sorted { $0.rev > $1.rev }
        runs = saved["runs"].items
        settle()
    }

    /// The synced picture, as timer-sync's lists carry it.
    private var picture: JSON {
        let synced = all.filter { !local.contains($0.sid) }
        return ["timers": (try? JSON(encoding: synced)) ?? [], "runs": .array(runs)]
    }

    /// Reads your Macs' states and merges them with the phone's (timer-sync
    /// `mergeTimers`), then puts the merged picture back if it changed.
    func pull() async {
        load()
        // Timers follow the Cookbook's switch, as on the Mac.
        guard sync.isOn("cookbook") else { return }
        guard let states = try? await sync.states(Self.channel) else { return }
        let mine = sync.handle
        let lists = [picture] + states.filter { $0.device != mine }.map(\.value)
        await adopt(lists)
    }

    /// Merges `lists` with timer-sync and keeps the result.
    func adopt(_ lists: [JSON]) async {
        load()
        let now = LocalFiles.now()
        guard let merged = try? await ModuleHost.shared.call("timer-sync.sys.mjs", "mergeTimers", [.array(lists), .number(now)]),
              let timers = try? merged["timers"].decode([Timer].self) else { return }
        let kept = all.filter { local.contains($0.sid) }
        all = (kept + timers).sorted { $0.rev > $1.rev }
        runs = merged["runs"].items
        settle()
        if Self.fingerprint(timers) != published { publishSoon() }
    }

    /// Saves, and schedules or cancels alarms or notifications to match.
    private func settle() {
        try? LocalFiles.write(picture, to: file)
        onSettle?()
        reschedule()
    }

    /// One pass after another, so two never set the same alarm.
    private func reschedule() {
        let previous = scheduling
        scheduling = Task { [weak self] in
            await previous?.value
            await self?.ring()
        }
    }

    /// Waits for alarms and notifications to catch up (tests).
    func settled() async { await scheduling?.value }

    /// Each running timer as an alarm when alarms are allowed, otherwise as a
    /// notification. Switching from one to the other takes the old ones away.
    private func ring() async {
        let now = Date()
        let shown = visible
        let wantsOne = shown.contains { $0.status(at: now) == .running }
        if await alarms.active(wantsOne: wantsOne) {
            await removeNotifications()
            await alarms.sync(all, metadata: { [cookbook] timer in
                CookTimerMetadata(sid: timer.sid, recipe: timer.cookbook, saved: cookbook(timer.cookbook), label: timer.label, title: timer.title)
            }, act: { [weak self] sid, action in self?.apply(action, to: sid, at: now) }, now: now)
        } else {
            if alarms.hasAlarms { alarms.cancelAll() }
            await notify()
        }
    }

    /// Coalesces changes made close together into one publish.
    private func publishSoon() {
        guard sync.isOn("cookbook") else { return }
        publishing?.cancel()
        publishing = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await self?.publish()
        }
    }

    /// Puts this phone's picture on the relay (timer-sync `timersState`).
    func publish() async {
        let now = LocalFiles.now()
        guard sync.isOn("cookbook"), let merged = try? await ModuleHost.shared.call("timer-sync.sys.mjs", "mergeTimers", [[picture], .number(now)]),
              let state = try? await ModuleHost.shared.call("timer-sync.sys.mjs", "timersState", [merged, ["name": .string(PhoneSync.name)], .number(now)])
        else { return }
        do {
            try await sync.put(state, channel: Self.channel, ttl: Self.ttl)
            published = Self.fingerprint((try? merged["timers"].decode([Timer].self)) ?? [])
        } catch {}
    }

    private static func fingerprint(_ timers: [Timer]) -> [String] {
        timers.map { "\($0.sid)|\(Int($0.rev))|\($0.by)" }.sorted()
    }

    // MARK: Notifications

    private static let prefix = "lima-timer:"

    /// One notification for each running timer, synced ones included: a change
    /// (new rev) replaces it, a pause or reset cancels it.
    private func notify() async {
        let center = UNUserNotificationCenter.current()
        let now = Date()
        let wanted = Dictionary(visible.filter { $0.status(at: now) == .running }.map { ("\(Self.prefix)\($0.sid)#\(Int($0.rev))", $0) },
                                uniquingKeysWith: { first, _ in first })
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending.filter { wanted[$0] == nil })
        // A timer put away (here or on a Mac) takes its banner with it.
        let away = Set(all.filter { $0.state == .reset }.map(\.sid))
        let delivered = await center.deliveredNotifications().map(\.request.identifier).filter { identifier in
            guard identifier.hasPrefix(Self.prefix), let hash = identifier.lastIndex(of: "#") else { return false }
            return away.contains(String(identifier[identifier.index(identifier.startIndex, offsetBy: Self.prefix.count)..<hash]))
        }
        if !delivered.isEmpty { center.removeDeliveredNotifications(withIdentifiers: delivered) }
        let missing = wanted.filter { !pending.contains($0.key) }
        guard !missing.isEmpty else { return }
        if !asked {
            asked = true
            center.delegate = self
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
        for (identifier, timer) in missing {
            let content = UNMutableNotificationContent()
            content.title = "\(timer.label) is up"
            content.body = timer.title
            content.sound = .default
            content.interruptionLevel = .timeSensitive
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, timer.left(at: now)), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: trigger))
        }
    }

    /// Takes away the timers' pending notifications (their alarms ring instead).
    private func removeNotifications() async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
        if !pending.isEmpty { center.removePendingNotificationRequests(withIdentifiers: pending) }
    }

    /// "4:05", "1:02:30".
    static func clock(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded(.up))
        let (h, m, s) = (total / 3600, total % 3600 / 60, total % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

extension CookTimers: UNUserNotificationCenterDelegate {
    /// A timer that ends while Lima is open still rings.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
