import Foundation
import LimaRelay
import Testing
@testable import Lima

/// Which page Lima opens on, its `lima://` links, the widgets' snapshot and recipe
/// timers as alarms (docs/architecture/phone.md).
@MainActor
struct StartPageTests {
    @Test func limaOpensOnSearchUntilYouChooseAnotherPage() {
        #expect(AppSettings().launchPage() == .search)
        #expect(AppSettings(startPage: .cookbook).launchPage() == .cookbook)
        #expect(AppSettings(startPage: .lastUsed).launchPage() == .search, "nothing remembered yet")
        #expect(AppSettings(startPage: .lastUsed, lastPage: .youtube).launchPage() == .youtube)
    }

    @Test func aLinkWinsOverTheChosenPage() {
        let settings = AppSettings(startPage: .youtube)
        #expect(settings.launchPage(link: .newNote) == .notebook)
        #expect(settings.launchPage(link: .recipe("soup-1")) == .cookbook)
        #expect(settings.launchPage(link: .page(.pages)) == .search, "the page list is in Search")
        #expect(!LimaPage.tabs.contains(.pages))
    }

    @Test func whereILeftOffOpensOnTheLastPageAfterAColdLaunch() throws {
        let file = try Self.folder().appendingPathComponent("settings.json")
        let router = AppRouter(file: file)
        #expect(router.page == .search)
        router.startPage = .lastUsed
        router.page = .notebook
        router.page = .cookbook
        // A cold launch reads the file again; coming back from the background keeps the router.
        #expect(AppRouter(file: file).page == .cookbook)
        router.startPage = .youtube
        router.page = .notebook
        #expect(AppRouter(file: file).page == .youtube)
    }

    @Test func aSettingsFileFromLaterOrDamagedStillOpens() throws {
        let file = try Self.folder().appendingPathComponent("settings.json")
        try Data(#"{"startPage":"somethingNew","lastPage":"notebook","extra":1}"#.utf8).write(to: file)
        #expect(AppSettings.load(from: file) == AppSettings(startPage: .search, lastPage: .notebook))
        try Data("not json".utf8).write(to: file)
        #expect(AppSettings.load(from: file) == AppSettings())
    }

    @Test func aLinkOpensItsPageAndAsksForItsNoteRecipeOrQuickNote() throws {
        let router = AppRouter(file: try Self.folder().appendingPathComponent("settings.json"))
        #expect(router.open(URL(string: "lima://note/new")!))
        #expect(router.page == .notebook && router.quickNote != nil)
        router.open(.recipe("soup-1"))
        #expect(router.page == .cookbook && router.recipe == "soup-1")
        router.open(.note("ABC-123"))
        #expect(router.page == .notebook && router.note == "ABC-123")
        #expect(!router.open(URL(string: "https://lima.dev/note/new")!))
        #expect(router.page == .notebook)
    }

    static func folder() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("lima-start-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

struct LimaLinkTests {
    @Test func limaLinksParseAndRoundTrip() {
        let links: [LimaLink] = [.newNote, .note("6F1C2B9A-1D2E-4F00-9A7B-000000000001"), .recipe("soup_1"), .page(.youtube)]
        for link in links { #expect(LimaLink(url: link.url) == link) }
        #expect(LimaLink(url: URL(string: "lima://open/Cookbook")!) == .page(.cookbook))
        #expect(LimaLink(url: URL(string: "LIMA://note/new")!) == .newNote)
    }

    @Test func anythingElseIsNotALimaLink() {
        for text in ["https://example.com/note/new", "lima://open/settings", "lima://note", "lima://note/a/b",
                     "lima://recipe/..%2Fsecret", "lima://note/has%20space", "lima://unknown/x", "lima:"] {
            #expect(URL(string: text).flatMap(LimaLink.init(url:)) == nil, "\(text)")
        }
    }
}

@MainActor
struct WidgetSnapshotTests {
    @Test func theSnapshotNeverCarriesALockedNoteOrAnyNotesText() throws {
        var open = Note(id: "open-1", markdown: "# Shopping\nsecret-body-words")
        open.title = "Shopping"
        var locked = Note(id: "locked-1")
        locked.title = "Diary title"
        locked.secured = true
        locked.markdown = ""
        locked.sealed = Data("sealed-bytes".utf8)
        var trashed = Note(id: "trashed-1", markdown: "Gone")
        trashed.title = "Gone"
        trashed.trashedAt = 1
        let snapshot = WidgetPublisher.snapshot(notes: [open, locked, trashed], timers: [], saved: { _ in true }, now: Date())
        #expect(snapshot.notes.map(\.id).sorted() == ["locked-1", "open-1"])
        let lockedItem = try #require(snapshot.notes.first { $0.id == "locked-1" })
        #expect(lockedItem.title == nil && lockedItem.locked)
        let text = String(decoding: try snapshot.data(), as: UTF8.self)
        for word in ["secret-body-words", "Diary title", "sealed", "c2VhbGVk", "Gone", "markdown"] {
            #expect(!text.contains(word), "the snapshot holds \(word)")
        }
        #expect(text.contains("Shopping"))
    }

    @Test func theSnapshotHoldsOnlyRunningAndPausedTimers() throws {
        let now = Date()
        let ms = CookTimers.Timer.ms(now)
        func timer(_ sid: String, _ state: CookTimers.State, endsAt: Double? = nil, remaining: Double? = nil) -> CookTimers.Timer {
            CookTimers.Timer(sid: sid, cookbook: "soup-1", step: 0, index: 0, state: state, rev: ms, by: "x", title: "Soup",
                             label: "Simmer", durationMs: 600_000, endsAt: endsAt, remainingMs: remaining)
        }
        let timers = [timer("a", .running, endsAt: ms + 60_000), timer("b", .paused, remaining: 30_000),
                      timer("c", .running, endsAt: ms - 1000), timer("d", .reset)]
        let snapshot = WidgetPublisher.snapshot(notes: [], timers: timers, saved: { $0 == "soup-1" }, now: now)
        #expect(snapshot.timers.map(\.sid) == ["a", "b"])
        #expect(snapshot.timers[0].endsAt.map { abs($0.timeIntervalSince(now) - 60) < 1 } == true)
        #expect(snapshot.timers[1].paused && snapshot.timers[1].remaining == 30)
        #expect(snapshot.timers[0].saved)
        // An alarm's action while the phone is locked shows on the widgets straight away.
        let paused = snapshot.applying(.pause, to: "a", at: now)
        #expect(paused.timers[0].paused && paused.timers[0].endsAt == nil)
        #expect(snapshot.applying(.putAway, to: "a", at: now).timers.map(\.sid) == ["b"])
    }
}

/// AlarmKit, stood in for.
@MainActor
final class FakeAlarms: AlarmScheduling {
    var available = true
    var authorized: Bool? = true
    var allow = true
    var asked = 0
    var live: [UUID: AlarmPhase] = [:]
    var calls: [String] = []
    var scheduled: [UUID: (CookTimerMetadata, TimeInterval)] = [:]

    func requestAuthorization() async -> Bool {
        asked += 1
        authorized = allow
        return allow
    }

    func schedule(_ metadata: CookTimerMetadata, seconds: TimeInterval, id: UUID) async throws {
        calls.append("schedule \(metadata.sid)")
        scheduled[id] = (metadata, seconds)
        live[id] = .countdown
    }

    func pause(_ id: UUID) throws { calls.append("pause"); live[id] = .paused }
    func resume(_ id: UUID) throws { calls.append("resume"); live[id] = .countdown }
    func cancel(_ id: UUID) throws { calls.append("cancel"); live[id] = nil }
    func alarms() -> [UUID: AlarmPhase] { live }
    var changed: (@MainActor () -> Void)?
    func watch(_ changed: @escaping @MainActor () -> Void) -> Task<Void, Never>? {
        self.changed = changed
        return nil
    }
}

@MainActor
struct TimerAlarmTests {
    func make(_ fake: FakeAlarms) throws -> CookTimers {
        let folder = try StartPageTests.folder()
        return CookTimers(file: folder.appendingPathComponent("timers.json"), sync: PhoneSync(root: folder, transport: MemoryRelay()),
                          cookbook: { _ in false }, alarms: fake)
    }

    @Test func aStartedTimerIsOneAlarmThatPausesResumesAndIsCancelledByReset() async throws {
        let fake = FakeAlarms()
        let timers = try make(fake)
        let timer = timers.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 2, index: 0, seconds: 600)
        await timers.settled()
        #expect(fake.calls == ["schedule soup-1/2/0"])
        let (metadata, seconds) = try #require(fake.scheduled.values.first)
        #expect(metadata == CookTimerMetadata(sid: "soup-1/2/0", recipe: "soup-1", saved: false, label: "Simmer", title: "Soup"))
        #expect(seconds > 595 && seconds <= 600)

        timers.pause(timer.sid)
        await timers.settled()
        #expect(fake.calls.last == "pause" && fake.live.values.first == .paused)
        timers.resume(timer.sid)
        await timers.settled()
        #expect(fake.calls.last == "resume" && fake.live.values.first == .countdown)
        timers.reset(timer.sid)
        await timers.settled()
        #expect(fake.calls.last == "cancel" && fake.live.isEmpty)
    }

    @Test func addFiveMinutesReplacesTheAlarmWithALaterOne() async throws {
        let fake = FakeAlarms()
        let timers = try make(fake)
        let timer = timers.start(label: "Bake", recipe: "bread", recipeTitle: "Bread", step: 0, index: 0, seconds: 60)
        await timers.settled()
        timers.addFive(timer.sid)
        await timers.settled()
        #expect(fake.calls == ["schedule bread/0/0", "cancel", "schedule bread/0/0"])
        #expect(fake.live.count == 1)
        let seconds = try #require(fake.live.keys.first.flatMap { fake.scheduled[$0]?.1 })
        #expect(seconds > 355)
    }

    @Test func aMacsChangeMovesPausesOrCancelsTheAlarm() throws {
        let now = Date(), ms = CookTimers.Timer.ms(now)
        let id = UUID()
        let records = ["r/0/0": TimerAlarms.Record(id: id, phase: .countdown, endsAt: ms + 60_000)]
        func timer(_ state: CookTimers.State, endsAt: Double? = nil, remaining: Double? = nil) -> CookTimers.Timer {
            CookTimers.Timer(sid: "r/0/0", cookbook: "r", step: 0, index: 0, state: state, rev: ms, by: "mac", title: "R",
                             label: "L", durationMs: 600_000, endsAt: endsAt, remainingMs: remaining)
        }
        // The same end: the alarm stays.
        #expect(TimerAlarms.plan(timers: [timer(.running, endsAt: ms + 60_500)], records: records, live: [id: .countdown], now: now).0.isEmpty)
        // A new end (a Mac's Add 5 Minutes): replaced.
        let moved = TimerAlarms.plan(timers: [timer(.running, endsAt: ms + 360_000)], records: records, live: [id: .countdown], now: now).0
        #expect(moved.count == 2 && moved[0] == .cancel(id: id))
        if case .schedule(let sid, let seconds) = moved[1] { #expect(sid == "r/0/0" && abs(seconds - 360) < 1) } else { Issue.record("not scheduled") }
        // Paused on a Mac: paused here.
        let paused = TimerAlarms.plan(timers: [timer(.paused, remaining: 60_000)], records: records, live: [id: .countdown], now: now)
        #expect(paused.0 == [.pause(sid: "r/0/0", id: id)] && paused.1["r/0/0"]?.phase == .paused)
        // Reset on a Mac, or gone from the picture: cancelled.
        #expect(TimerAlarms.plan(timers: [timer(.reset)], records: records, live: [id: .countdown], now: now).0 == [.cancel(id: id)])
        #expect(TimerAlarms.plan(timers: [], records: records, live: [id: .countdown], now: now).0 == [.cancel(id: id)])
        // A Mac's timer that ran out before the phone heard of it gets no alarm.
        #expect(TimerAlarms.plan(timers: [timer(.running, endsAt: ms - 5000)], records: [:], live: [:], now: now).0.isEmpty)
        // An alarm Lima lost track of is cancelled.
        let stray = UUID()
        #expect(TimerAlarms.plan(timers: [], records: [:], live: [stray: .countdown], now: now).0 == [.cancel(id: stray)])
    }

    @Test func stoppingTheRingingAlarmPutsTheTimerAwayAndPausingOnTheAlarmPausesIt() async throws {
        let fake = FakeAlarms()
        let timers = try make(fake)
        let timer = timers.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 120)
        await timers.settled()
        let id = try #require(fake.live.keys.first)
        // Paused from the Lock Screen's countdown: the timer pauses too.
        timers.watchAlarms(true)
        fake.live[id] = .paused
        fake.changed?()
        await timers.settled()
        await timers.settled()
        #expect(timers.timer(recipe: "soup-1", step: 0, index: 0)?.state == .paused)
        // It rings, and Done stops it: the timer is put away, as tapping a done timer does.
        let records = ["soup-1/0/0": TimerAlarms.Record(id: id, phase: .countdown, endsAt: CookTimers.Timer.ms(Date()) - 1000)]
        var done = try #require(timers.timer(recipe: "soup-1", step: 0, index: 0))
        done.state = .running
        done.endsAt = CookTimers.Timer.ms(Date()) - 1000
        #expect(TimerAlarms.plan(timers: [done], records: records, live: [:], now: Date()).0 == [.timer(sid: timer.sid, .putAway)])
        timers.apply(.putAway, to: timer.sid, at: Date())
        #expect(timers.timer(recipe: "soup-1", step: 0, index: 0)?.state == .paused, "a paused timer isn't put away")
        timers.resume(timer.sid)
        timers.apply(.putAway, to: timer.sid, at: Date())
        #expect(timers.timer(recipe: "soup-1", step: 0, index: 0) == nil)
    }

    @Test func stopEndsATimerWhateverItsDoingAndItsAlarmAndWidgetRowGo() async throws {
        let fake = FakeAlarms()
        let timers = try make(fake)
        let running = timers.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 120)
        let paused = timers.start(label: "Rest", recipe: "soup-1", recipeTitle: "Soup", step: 1, index: 0, seconds: 300)
        await timers.settled()
        timers.pause(paused.sid)
        await timers.settled()
        #expect(fake.live.count == 2)
        #expect(timers.alarms.alarm(for: paused.sid) != nil, "the widget gets the alarm, to stop it while locked")
        timers.apply(.stop, to: paused.sid, at: Date(timeIntervalSinceNow: 1))
        timers.apply(.stop, to: running.sid, at: Date(timeIntervalSinceNow: 1))
        await timers.settled()
        #expect(timers.visible.isEmpty)
        #expect(fake.live.isEmpty, "their alarms and Live Activities end")
        let now = Date()
        let snapshot = WidgetPublisher.snapshot(notes: [], timers: [running], saved: { _ in true }, now: now)
        #expect(snapshot.applying(.stop, to: running.sid, at: now).timers.isEmpty)
    }

    @Test func anActionLeftWhileLockedIsDroppedIfTheTimerChangedSince() throws {
        let timers = try make(FakeAlarms())
        let timer = timers.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 120)
        timers.apply(.pause, to: timer.sid, at: Date(timeIntervalSinceNow: -60))
        #expect(timers.timer(recipe: "soup-1", step: 0, index: 0)?.state == .running)
        timers.apply(.pause, to: timer.sid, at: Date(timeIntervalSinceNow: 1))
        #expect(timers.timer(recipe: "soup-1", step: 0, index: 0)?.state == .paused)
    }

    @Test func withoutAlarmKitOrPermissionTimersRingAsNotifications() async throws {
        let old = FakeAlarms()
        old.available = false
        let timers = try make(old)
        timers.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 120)
        await timers.settled()
        #expect(old.calls.isEmpty && old.asked == 0, "iOS 18 to 25: no AlarmKit")

        let denied = FakeAlarms()
        denied.authorized = nil
        denied.allow = false
        let asking = try make(denied)
        #expect(await asking.alarms.active(wantsOne: false) == false && denied.asked == 0, "asks only when a timer runs")
        asking.start(label: "Simmer", recipe: "soup-1", recipeTitle: "Soup", step: 0, index: 0, seconds: 120)
        await asking.settled()
        asking.addFive("soup-1/0/0")
        await asking.settled()
        #expect(denied.asked == 1 && denied.calls.isEmpty, "asked once, the first time a timer started; denied, so notifications")
    }
}
