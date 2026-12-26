import Foundation
import Testing
@testable import Lima

private func temporaryFolder() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("lima-notes-\(UUID().uuidString)", isDirectory: true)
}

/// Wednesday 23 December 2026, 10:00, in this Mac's time zone (NSDataDetector uses it too).
private let calendar = Calendar.current
private let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: 10, minute: 0))!

private func at(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 12, year: Int = 2026) -> Date {
    calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
}

// MARK: Sanitizing dictation

struct DictationCleanerTests {
    /// Realistic dictations and what goes into the note.
    static let table: [(said: String, cleaned: String)] = [
        // Fillers.
        ("um so I need to uh call the plumber", "So I need to call the plumber"),
        ("eggs, um, milk", "Eggs, milk"),
        ("Um, I think we're out of coffee.", "I think we're out of coffee."),
        ("uh, the ER was busy", "The ER was busy"),
        ("It's, you know, broken", "It's broken"),
        ("you know the way to the station", "You know the way to the station"),
        ("Like, it was huge", "It was huge"),
        ("I like it a lot", "I like it a lot"),
        ("I mean, it's fine", "It's fine"),
        // Repeats and stutters.
        ("buy the the milk", "Buy the milk"),
        ("I want I want to go home", "I want to go home"),
        ("I w- want to go", "I want to go"),
        ("I had had enough", "I had had enough"),
        ("I know that that is true", "I know that that is true"),
        // Self-corrections.
        ("meet at 5, no, 6 pm", "Meet at 6 pm"),
        ("meet at 5 pm no 6", "Meet at 6 pm"),
        ("call mom at 7, actually 8", "Call mom at 8"),
        ("on Tuesday, no, Wednesday", "On Wednesday"),
        ("Call Sarah, I mean Sam tomorrow", "Call Sam tomorrow"),
        ("there is no milk", "There is no milk"),
        ("Buy eggs, milk. Scratch that. Bread.", "Buy eggs. Bread."),
        ("pick up the dry cleaning scratch that", ""),
        // Spoken punctuation and structure.
        ("buy eggs comma milk comma and bread period", "Buy eggs, milk, and bread."),
        ("eggs, comma milk", "Eggs, milk"),
        ("is this right question mark", "Is this right?"),
        ("note to self colon buy milk", "Note to self: buy milk"),
        ("first new paragraph second", "First\n\nSecond"),
        ("shopping list new line bullet eggs bullet milk", "Shopping list\n- Eggs\n- Milk"),
        ("bullet point oat milk new bullet bananas", "- Oat milk\n- Bananas"),
        ("a new line of shoes", "A new line of shoes"),
        ("the trial period ends Friday", "The trial period ends Friday"),
        ("we bit the bullet", "We bit the bullet"),
        // Capitals and spacing.
        ("i think i'm late. see you soon", "I think I'm late. See you soon"),
        ("hello ,  world", "Hello, world"),
    ]

    @Test(arguments: table)
    func cleansARealisticDictation(said: String, cleaned: String) {
        #expect(DictationCleaner.clean(said).text == cleaned)
    }

    @Test func dictationThatContinuesASentenceIsNotCapitalized() {
        #expect(DictationCleaner.clean("and then we left", startsSentence: false).text == "and then we left")
    }

    @Test func theResultKeepsTheRawTranscriptAndCountsWhatChanged() {
        let result = DictationCleaner.clean("um buy the the milk, uh, at 5, no, 6")
        #expect(result.raw == "um buy the the milk, uh, at 5, no, 6")
        #expect(result.text == "Buy the milk, at 6")
        #expect(result.fillers == 2)
        #expect(result.repeats == 1)
        #expect(result.corrections == 1)
        #expect(result.summary == "Took out 2 fillers, a repeat and a correction")
        #expect(result.changed)
        #expect(!DictationCleaner.clean("Fine.").changed)
    }
}

// MARK: Tasks and times

struct NoteSuggestionsTests {
    private func found(_ text: String) -> [NoteSuggestion] {
        NoteSuggestions.find(in: text, now: now, calendar: calendar)
    }

    private func alarm(_ suggestions: [NoteSuggestion]) -> Date? {
        for suggestion in suggestions { if case .alarm(let date) = suggestion.kind { return date } }
        return nil
    }

    private func task(_ suggestions: [NoteSuggestion]) -> String? {
        for suggestion in suggestions { if case .task(let text) = suggestion.kind { return text } }
        return nil
    }

    @Test func findsTasksFromHowPeopleSayThem() {
        #expect(task(found("I need to call the plumber.")) == "Call the plumber")
        #expect(task(found("Remember to buy milk")) == "Buy milk")
        #expect(task(found("todo fix the gate")) == "Fix the gate")
        #expect(task(found("Oh, and don't forget to water the plants.")) == "Water the plants")
        #expect(task(found("We have to book the hotel")) == "Book the hotel")
        #expect(task(found("I need to buy 2 eggs")) == "Buy 2 eggs")
        #expect(alarm(found("I need to buy 2 eggs")) == nil, "a bare number isn't a time")
        #expect(found("The plumber came on Monday.").isEmpty)
    }

    @Test func findsTimesTheWayTheyAreSaid() {
        let tomorrowAtSeven = found("Remind me at 7 tomorrow")
        #expect(alarm(tomorrowAtSeven) == at(24, 7))
        #expect(task(tomorrowAtSeven) == nil)
        #expect(tomorrowAtSeven.first?.label == "Reminder from your note")
        #expect(tomorrowAtSeven.first?.because == "from \u{201C}Remind me at 7 tomorrow\u{201D}")

        let inTwenty = found("Remind me to call mom in 20 minutes")
        #expect(task(inTwenty) == "Call mom")
        #expect(alarm(inTwenty) == at(23, 10, 20))

        let friday = found("I have to pay rent Friday at 3")
        #expect(task(friday) == "Pay rent")
        #expect(alarm(friday) == at(25, 15))

        #expect(alarm(found("Meeting at 8")) == at(23, 20), "8 has passed this morning, so it's 8 pm")
        #expect(alarm(found("Remind me in an hour")) == at(23, 11))
        #expect(alarm(found("Remind me tonight")) == at(23, 20))
        #expect(alarm(found("Alarm at 6:45 am")) == at(24, 6, 45))
        #expect(alarm(found("Remind me tomorrow morning")) == at(24, 9))
        #expect(alarm(found("Remind me at noon")) == at(23, 12))
        #expect(alarm(found("Dentist appointment on March 3, 2031 at 4 pm")) == at(3, 16, month: 3, year: 2031))
    }

    @Test func aTimeOnItsOwnSuggestsNothing() {
        #expect(found("Dinner was Friday at 3").isEmpty)
        #expect(found("We left at 7 tomorrow.").isEmpty)
    }

    @Test func checklistsHeadingsAndCodeAreLeftAlone() {
        #expect(found("- [ ] I need to call the plumber").isEmpty)
        #expect(found("# I need to rest").isEmpty)
        #expect(found("```\nremember to escape this\n```").isEmpty)
        #expect(task(found("- remember to buy milk")) == "Buy milk")
    }

    @Test func aDismissedSuggestionStaysAwayForThatText() {
        let first = found("I need to call the plumber")
        let dismissed = Set(first.map(\.id))
        #expect(NoteSuggestions.find(in: "I need to call the plumber", now: now, calendar: calendar, dismissed: dismissed).isEmpty)
        #expect(!NoteSuggestions.find(in: "I need to call the electrician", now: now, calendar: calendar, dismissed: dismissed).isEmpty)
    }

    @Test func addAsTaskMakesTheSentenceAChecklistLine() throws {
        let line = try #require(found("Groceries\nI need to call the plumber.\nMore").first)
        #expect(NoteSuggestions.addTask(line, to: "Groceries\nI need to call the plumber.\nMore") == "Groceries\n- [ ] Call the plumber\nMore")

        let text = "We talked. I need to call the plumber. Then lunch."
        let inside = try #require(found(text).first)
        #expect(NoteSuggestions.addTask(inside, to: text) == "We talked. Then lunch.\n- [ ] Call the plumber")

        let bullet = try #require(found("- remember to buy milk").first)
        #expect(NoteSuggestions.addTask(bullet, to: "- remember to buy milk") == "- [ ] Buy milk")
        #expect(NoteSuggestions.addTask(bullet, to: "Something else") == nil)
    }

    @Test func alarmTimesReadNaturally() {
        let english = Locale(identifier: "en_US")
        func spaced(_ text: String) -> String { text.replacingOccurrences(of: "\u{202F}", with: " ") }
        #expect(spaced(NoteAlarms.describe(at(23, 19), now: now, calendar: calendar, locale: english)) == "7:00 PM")
        #expect(spaced(NoteAlarms.describe(at(24, 7), now: now, calendar: calendar, locale: english)) == "Tomorrow 7:00 AM")
        #expect(spaced(NoteAlarms.describe(at(25, 15), now: now, calendar: calendar, locale: english)) == "Fri 3:00 PM")
    }
}

// MARK: The editor's lists and checklists

struct NoteEditingTests {
    private func apply(_ edit: NoteEditing.Edit?, to text: String) -> String? {
        edit.map { (text as NSString).replacingCharacters(in: $0.range, with: $0.replacement) }
    }

    @Test func returnContinuesAList() {
        #expect(apply(NoteEditing.returnKey(in: "- [x] eggs", cursor: 10), to: "- [x] eggs") == "- [x] eggs\n- [ ] ")
        #expect(apply(NoteEditing.returnKey(in: "1. one", cursor: 6), to: "1. one") == "1. one\n2. ")
        #expect(apply(NoteEditing.returnKey(in: "  - nested", cursor: 10), to: "  - nested") == "  - nested\n  - ")
        #expect(apply(NoteEditing.returnKey(in: "> quoted", cursor: 8), to: "> quoted") == "> quoted\n> ")
        #expect(NoteEditing.returnKey(in: "Plain text", cursor: 10) == nil)
    }

    @Test func returnOnAnEmptyItemEndsTheList() {
        let text = "- eggs\n- "
        let edit = NoteEditing.returnKey(in: text, cursor: 9)
        #expect(apply(edit, to: text) == "- eggs\n")
        #expect(edit?.cursor == 7)
        #expect(apply(NoteEditing.returnKey(in: "- [ ] a\n- [ ] ", cursor: 14), to: "- [ ] a\n- [ ] ") == "- [ ] a\n")
    }

    @Test func tappingABoxTicksItAndTappingAgainOpensIt() {
        let text = "Shopping\n- [ ] milk\n- [x] eggs"
        #expect(NoteEditing.tapTicks(in: text, at: 12))
        #expect(!NoteEditing.tapTicks(in: text, at: 17), "a tap on the item's words moves the cursor")
        #expect(!NoteEditing.tapTicks(in: text, at: 3), "a tap on an ordinary line")
        let ticked = apply(NoteEditing.toggleCheckbox(in: text, near: 12), to: text)
        #expect(ticked == "Shopping\n- [x] milk\n- [x] eggs")
        #expect(apply(NoteEditing.toggleCheckbox(in: text, near: 22), to: text) == "Shopping\n- [ ] milk\n- [ ] eggs")
        #expect(NoteEditing.toggleCheckbox(in: text, near: 2) == nil)
    }

    @Test func dictationSitsWellInTheWordsAround() {
        #expect(NoteEditing.spaced("world", in: "Hello", replacing: NSRange(location: 5, length: 0)) == " world")
        #expect(NoteEditing.spaced("World", in: "Hello\n", replacing: NSRange(location: 6, length: 0)) == "World")
        #expect(NoteEditing.spaced("- Eggs", in: "List", replacing: NSRange(location: 4, length: 0)) == "\n- Eggs")
        #expect(NoteEditing.spaced("big", in: "a dog", replacing: NSRange(location: 2, length: 0)) == "big ")
        #expect(NoteEditing.spaced("big", in: "a dog", replacing: NSRange(location: 1, length: 0)) == " big")
        #expect(NoteEditing.startsSentence(in: "", at: 0))
        #expect(NoteEditing.startsSentence(in: "Done. ", at: 6))
        #expect(NoteEditing.startsSentence(in: "- [ ] ", at: 6))
        #expect(!NoteEditing.startsSentence(in: "I need ", at: 7))
    }

    @Test func theSmallestEditKeepsWhatsTheSame() {
        let edit = NoteEditing.difference(from: "Buy milk today", to: "Buy oat milk today")
        #expect(edit.range == NSRange(location: 4, length: 0))
        #expect(edit.replacement == "oat ")
        let emoji = NoteEditing.difference(from: "a😀b", to: "a😃b")
        #expect(("a😀b" as NSString).replacingCharacters(in: emoji.range, with: emoji.replacement) == "a😃b")
    }
}

// MARK: Alarms from notes

@MainActor
final class FakeNoteAlarms: NoteAlarmBackend {
    var alarmsAvailable = true
    var alarmsAuthorized: Bool? = true
    var allowAlarms = true
    var allowNotifications = true
    var asked = 0
    var alarms: [UUID: NoteAlarm] = [:]
    var notifications: [UUID: NoteAlarm] = [:]

    func requestAlarms() async -> Bool {
        asked += 1
        alarmsAuthorized = allowAlarms
        return allowAlarms
    }
    func scheduleAlarm(_ alarm: NoteAlarm) async throws { alarms[alarm.id] = alarm }
    func cancelAlarm(_ id: UUID) { alarms[id] = nil }
    func requestNotifications() async -> Bool { allowNotifications }
    func scheduleNotification(_ alarm: NoteAlarm) async throws { notifications[alarm.id] = alarm }
    func cancelNotification(_ id: UUID) { notifications[id] = nil }
}

@MainActor
struct NoteAlarmsTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "lima-note-alarms-\(UUID().uuidString)")! }

    @Test func withAlarmKitAllowedItsAnAlarmThatTimersLeaveAlone() async throws {
        let fake = FakeNoteAlarms()
        let alarms = NoteAlarms(backend: fake, defaults: defaults())
        let alarm = try await alarms.set(at(24, 7), label: "Call the plumber", now: now)
        #expect(alarm.way == .alarm)
        #expect(fake.alarms[alarm.id]?.date == at(24, 7))
        #expect(fake.notifications.isEmpty)
        #expect(alarms.scheduled[alarm.id] == at(24, 7))
        alarms.cancel(alarm)
        #expect(fake.alarms.isEmpty)
        #expect(alarms.scheduled.isEmpty)
    }

    @Test func asksForAlarmsOnceAndFallsBackToANotification() async throws {
        let fake = FakeNoteAlarms()
        fake.alarmsAuthorized = nil
        fake.allowAlarms = false
        let alarms = NoteAlarms(backend: fake, defaults: defaults())
        let alarm = try await alarms.set(at(24, 7), label: "Wake up", now: now)
        #expect(fake.asked == 1)
        #expect(alarm.way == .notification)
        #expect(fake.notifications[alarm.id] != nil)
        _ = try await alarms.set(at(24, 8), label: "Again", now: now)
        #expect(fake.asked == 1, "asked only the first time")
    }

    @Test func olderIOSRingsANotification() async throws {
        let fake = FakeNoteAlarms()
        fake.alarmsAvailable = false
        let alarms = NoteAlarms(backend: fake, defaults: defaults())
        let alarm = try await alarms.set(at(23, 18), label: "Dinner", now: now)
        #expect(alarm.way == .notification)
        alarms.cancel(alarm)
        #expect(fake.notifications.isEmpty)
    }

    @Test func nothingAllowedOrAPastTimeSaysSo() async {
        let fake = FakeNoteAlarms()
        fake.alarmsAuthorized = false
        fake.allowNotifications = false
        let alarms = NoteAlarms(backend: fake, defaults: defaults())
        await #expect(throws: NoteAlarms.Failure.notAllowed) { try await alarms.set(at(24, 7), label: "x", now: now) }
        await #expect(throws: NoteAlarms.Failure.past) { try await alarms.set(at(22, 7), label: "x", now: now) }
    }

    @Test func acceptingASuggestionSetsTheAlarmAndUndoTakesItAway() async throws {
        let fake = FakeNoteAlarms()
        let toast = LimaToast()
        let memory = SuggestionMemory(file: temporaryFolder().appendingPathComponent("suggestions.json"))
        let assist = NoteAssist(memory: memory, alarms: NoteAlarms(backend: fake, defaults: defaults()), toast: toast)
        assist.now = { now }
        assist.refreshNow("Remind me at 7 tomorrow")
        let suggestion = try #require(assist.suggestions.first)
        #expect(assist.title(suggestion).replacingOccurrences(of: "\u{202F}", with: " ").hasPrefix("Set alarm Tomorrow 7:00"))
        await assist.setAlarm(suggestion, at: at(24, 7))
        #expect(fake.alarms.count == 1)
        #expect(assist.suggestions.isEmpty)
        #expect(toast.current?.text.hasPrefix("Alarm set for Tomorrow") == true)
        toast.performUndo()
        #expect(fake.alarms.isEmpty)
        #expect(assist.suggestions.first?.id == suggestion.id)
    }
}

// MARK: Suggestions and dictation together

@MainActor
struct NoteAssistTests {
    @Test func addAsTaskChangesTheNoteAndUndoPutsItBack() throws {
        let toast = LimaToast()
        let memory = SuggestionMemory(file: temporaryFolder().appendingPathComponent("suggestions.json"))
        let assist = NoteAssist(memory: memory, alarms: NoteAlarms(backend: FakeNoteAlarms(), defaults: UserDefaults(suiteName: UUID().uuidString)!), toast: toast)
        assist.now = { now }
        var text = "Today\nI need to call the plumber."
        assist.refreshNow(text)
        let suggestion = try #require(assist.suggestions.first)
        #expect(suggestion.isTask)
        assist.accept(suggestion, in: text, apply: { text = $0 }, current: { text })
        #expect(text == "Today\n- [ ] Call the plumber")
        #expect(assist.suggestions.isEmpty)

        // A task said with a time keeps its alarm on offer after it's added.
        var timed = "Remind me to call mom at 7 tomorrow"
        assist.refreshNow(timed)
        let call = try #require(assist.suggestions.first { $0.isTask })
        assist.accept(call, in: timed, apply: { timed = $0 }, current: { timed })
        #expect(timed == "- [ ] Call mom")
        #expect(assist.suggestions.map(\.isTask) == [false])
        #expect(toast.current?.text == "Added as a task")
        toast.performUndo()
        #expect(timed == "Remind me to call mom at 7 tomorrow")
    }

    @Test func dismissedStaysDismissedAcrossLaunches() throws {
        let file = temporaryFolder().appendingPathComponent("suggestions.json")
        let assist = NoteAssist(memory: SuggestionMemory(file: file), alarms: NoteAlarms(backend: FakeNoteAlarms(), defaults: UserDefaults(suiteName: UUID().uuidString)!), toast: LimaToast())
        assist.now = { now }
        assist.refreshNow("Remember to buy milk")
        assist.dismiss(try #require(assist.suggestions.first))
        let again = NoteAssist(memory: SuggestionMemory(file: file), alarms: NoteAlarms(backend: FakeNoteAlarms(), defaults: UserDefaults(suiteName: UUID().uuidString)!), toast: LimaToast())
        again.now = { now }
        again.refreshNow("Remember to buy milk")
        #expect(again.suggestions.isEmpty)
        // Nothing of the note's words is kept, only a hash.
        let stored = try String(contentsOf: file, encoding: .utf8)
        #expect(!stored.contains("milk"))
    }
}

/// Stands in for the recognizer: says the words given, as partial results.
final class FakeDictation: DictationEngine, @unchecked Sendable {
    let words: [String]
    var failure: (any Error)?
    private var continuation: AsyncThrowingStream<String, any Error>.Continuation?

    init(_ transcript: String, failure: (any Error)? = nil) {
        words = transcript.split(separator: " ").map(String.init)
        self.failure = failure
    }

    func start(locale: Locale) async throws -> AsyncThrowingStream<String, any Error> {
        if let failure { throw failure }
        let (stream, continuation) = AsyncThrowingStream<String, any Error>.makeStream()
        self.continuation = continuation
        for count in 1...words.count { continuation.yield(words.prefix(count).joined(separator: " ")) }
        return stream
    }

    func stop() { continuation?.finish() }
    func cancel() { continuation?.finish() }
}

@MainActor
struct DictationTests {
    @Test func showsTheWordsLiveThenHandsOverTheTranscript() async throws {
        let dictation = Dictation(engine: { FakeDictation("um remind me to call the the plumber at 5, no, 6 pm") })
        var heard: String?
        dictation.start { heard = $0 }
        for _ in 0..<200 where !dictation.live.hasSuffix("6 pm") || dictation.state != .listening { try await Task.sleep(for: .milliseconds(10)) }
        #expect(dictation.state == .listening)
        #expect(dictation.live.hasSuffix("6 pm"))
        dictation.finish()
        for _ in 0..<50 where heard == nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(heard == "um remind me to call the the plumber at 5, no, 6 pm")
        #expect(dictation.state == .idle)

        // Into the note, cleaned, with Undo bringing back what was said.
        let toast = LimaToast()
        var note = "Monday\n"
        DictationInsert.finish(heard!, startsSentence: true, toast: toast, insert: { cleaned in
            note += cleaned
            return NSRange(location: 7, length: (cleaned as NSString).length)
        }, restore: { range, _, raw in
            note = (note as NSString).replacingCharacters(in: range, with: raw)
        })
        #expect(note == "Monday\nRemind me to call the plumber at 6 pm")
        #expect(toast.current?.text == "Dictation cleaned up")
        #expect(toast.current?.canUndo == true)

        // The suggestions read the dictated words.
        let found = NoteSuggestions.find(in: note, now: now, calendar: calendar)
        #expect(found.contains { $0.kind == .task("Call the plumber") })
        #expect(found.contains { $0.kind == .alarm(at(23, 18)) })

        toast.performUndo()
        #expect(note == "Monday\num remind me to call the the plumber at 5, no, 6 pm")
    }

    @Test func noOnDeviceRecognitionSaysSoInsteadOfUsingAServer() async throws {
        let dictation = Dictation(engine: { FakeDictation("x", failure: DictationError.notOnDevice(language: "Klingon")) })
        dictation.start { _ in Issue.record("nothing was said") }
        for _ in 0..<50 where dictation.state == .starting { try await Task.sleep(for: .milliseconds(10)) }
        guard case .failed(let message) = dictation.state else {
            Issue.record("expected a failure, got \(dictation.state)")
            return
        }
        #expect(message.contains("Klingon"))
        #expect(message.contains("doesn't send your voice"))
    }
}
