import EventKit
import Foundation
import LimaNotes
import LimaProtocol

/// Somewhere a task with a due date can go: the Reminders app, or a stand-in
/// in tests. Lima never grants itself access: the first time you send a
/// task, macOS asks; after that the answer lives in System Settings.
protocol RemindersSink: Sendable {
    /// fullAccess, denied, restricted, writeOnly or notDetermined
    func access() -> String
    /// Shows macOS's prompt when it hasn't been answered; returns the access after.
    func requestAccess() async -> String
    /// Adds a reminder and returns the list it went to.
    func add(title: String, notes: String?, due: DateComponents?, alarm: Date?) throws -> String
}

struct EventKitReminders: RemindersSink {
    func access() -> String {
        switch EKEventStore.authorizationStatus(for: .reminder) {
        case .fullAccess: "fullAccess"
        case .writeOnly: "writeOnly"
        case .denied: "denied"
        case .restricted: "restricted"
        case .notDetermined: "notDetermined"
        @unknown default: "denied"
        }
    }

    func requestAccess() async -> String {
        if access() == "notDetermined" { _ = try? await EKEventStore().requestFullAccessToReminders() }
        return access()
    }

    func add(title: String, notes: String?, due: DateComponents?, alarm: Date?) throws -> String {
        let store = EKEventStore()
        guard let list = store.defaultCalendarForNewReminders() else {
            throw BridgeError(.badRequest, "Reminders has no list to add to. Make one in the Reminders app.")
        }
        let reminder = EKReminder(eventStore: store)
        reminder.calendar = list
        reminder.title = title
        reminder.notes = notes
        reminder.dueDateComponents = due
        if let alarm { reminder.addAlarm(EKAlarm(absoluteDate: alarm)) }
        try store.save(reminder, commit: true)
        return list.title
    }
}

/// Stands in for macOS in the packaged tests (notes_blocks.py): it answers
/// the permission question as `LIMA_TEST_REMINDERS` says (fullAccess or
/// denied) and keeps reminders in memory. Only a test profile (one with its
/// own key file) can use it; Lima itself always asks macOS.
final class StandInReminders: RemindersSink, @unchecked Sendable {
    private let lock = NSLock()
    private var state = "notDetermined"
    private let answer: String
    private(set) var added: [String] = []
    init(answer: String) { self.answer = answer }
    func access() -> String { lock.withLock { state } }
    func requestAccess() async -> String { lock.withLock { if state == "notDetermined" { state = answer }; return state } }
    func add(title: String, notes: String?, due: DateComponents?, alarm: Date?) throws -> String { lock.withLock { added.append(title) }; return "Stand-in" }

    static func fromEnvironment() -> RemindersSink? {
        let environment = ProcessInfo.processInfo.environment
        guard environment["LIMA_KEY_FILE"] != nil, let answer = environment["LIMA_TEST_REMINDERS"], ["fullAccess", "denied"].contains(answer) else { return nil }
        return StandInReminders(answer: answer)
    }
}

/// Which sink `notes.tasks.remind` uses; tests put a stand-in here.
final class RemindersGate: @unchecked Sendable {
    static let shared = RemindersGate()
    private let lock = NSLock()
    private var current: RemindersSink = StandInReminders.fromEnvironment() ?? EventKitReminders()
    var sink: RemindersSink {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }
}

/// A task with a due date somewhere in the Notebook, for Today and apps.
struct DueTask: Codable, Equatable, Sendable {
    var noteId: String
    var noteTitle: String
    var text: String
    var done: Bool
    var due: String?
    var time: String?
    var line: Int
    var anchor: String?
}

extension Runtime {
    /// Every task in notes that aren't locked or in the trash, filtered.
    static func dueTasks(in notes: [Note], from: String? = nil, to: String? = nil, includeDone: Bool = false,
                         withoutDates: Bool = false, only: String? = nil) -> [DueTask] {
        notes.filter { $0.trashedAt == nil && $0.secured != true && $0.kind == .classic && (only == nil || $0.id == only) }
            .flatMap { note in
                NoteStructure.read(note.markdown).tasks.map {
                    DueTask(noteId: note.id, noteTitle: note.title, text: $0.text, done: $0.done, due: $0.due, time: $0.time, line: $0.line, anchor: $0.anchor)
                }
            }
            .filter { task in
                if !includeDone && task.done { return false }
                guard let due = task.due else { return withoutDates }
                if let from, due < from { return false }
                if let to, due > to { return false }
                return true
            }
            .sorted { ($0.due ?? "9999", $0.time ?? "99", $0.noteTitle, $0.line) < ($1.due ?? "9999", $1.time ?? "99", $1.noteTitle, $1.line) }
    }

    /// A due date and time as the moment a reminder's alarm rings.
    static func reminderDate(_ due: String, time: String?) -> (components: DateComponents, alarm: Date?) {
        let day = due.split(separator: "-").compactMap { Int($0) }
        var components = DateComponents(year: day[safe: 0], month: day[safe: 1], day: day[safe: 2])
        guard let time else { return (components, nil) }
        let clock = time.split(separator: ":").compactMap { Int($0) }
        components.hour = clock[safe: 0]
        components.minute = clock[safe: 1]
        return (components, Calendar.current.date(from: components))
    }

    func registerNoteBlocks() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, in Lima.") }
        }
        @Sendable func noteError<T>(_ body: () async throws -> T) async throws -> T {
            do { return try await body() }
            catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
        }

        // What a note holds beyond its words (outline, tasks, tables…).
        register("notes.structure") { [unowned self] params, context in
            try userOnly(context)
            let note = try await noteError { try await self.notes.get(try params.string("id")) }
            return try JSONValue.from(NoteStructure.read(note.markdown))
        }
        // Who links to, embeds or mentions a note, with the line that does.
        register("notes.backlinks") { [unowned self] params, context in
            try userOnly(context)
            let note = try await noteError { try await self.notes.get(try params.string("id")) }
            return try JSONValue.from(NoteRelations.backlinks(to: note, among: await self.notes.all()))
        }
        // An earlier version against now, paragraph by paragraph.
        register("notes.revisionDiff") { [unowned self] params, context in
            try userOnly(context)
            guard let revision = params?["revision"]?.intValue else { throw BridgeError(.badRequest, "revision is required") }
            let id = try params.string("id")
            return try await noteError { try JSONValue.from(try await self.notes.changes(id, since: revision)) }
        }
        register("notes.restoreParagraph") { [unowned self] params, context in
            try userOnly(context)
            guard let revision = params?["revision"]?.intValue, let change = params?["change"]?.intValue else {
                throw BridgeError(.badRequest, "revision and change are required")
            }
            let id = try params.string("id")
            return try await noteError {
                try JSONValue.from(try await self.notes.restoreParagraph(id, revision: revision, change: change, author: .user,
                                                                         baseRevision: params?["baseRevision"]?.intValue))
            }
        }
        // Tasks with due dates across the Notebook (Today's "Due" list).
        register("notes.tasks") { [unowned self] params, context in
            try userOnly(context)
            let tasks = Self.dueTasks(in: await self.notes.all(), from: params.optionalString("from"), to: params.optionalString("to"),
                                      includeDone: params?["includeDone"]?.boolValue ?? false, withoutDates: params?["withoutDates"]?.boolValue ?? false,
                                      only: params.optionalString("id"))
            return try JSONValue.from(Array(tasks.prefix(500)))
        }
        // After a No: Reminders' privacy pane, where you change it.
        register("notes.tasks.remindersSettings") { [unowned self] _, context in
            try userOnly(context)
            guard let open = self.handler("system.openSettings") else { throw BridgeError(.unknownMethod, "system.openSettings") }
            return try await open(.object(["pane": .string("reminders")]), context)
        }
        register("notes.templates") { [unowned self] _, context in
            try userOnly(context)
            return try JSONValue.from(NoteTemplates.all(notes: await self.notes.all()))
        }
        // A task to the Reminders app, with its due date. macOS asks the
        // first time (you clicked Send to Reminders); after a No, Lima says
        // where to change it and never asks again itself.
        register("notes.tasks.remind") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard let line = params?["line"]?.intValue else { throw BridgeError(.badRequest, "line is required") }
            let note = try await noteError { try await self.notes.get(id) }
            guard note.secured != true else { throw BridgeError(.badRequest, "A locked note's tasks stay in the note.") }
            guard let task = NoteStructure.read(note.markdown).tasks.first(where: { $0.line == line }) else {
                throw BridgeError(.badRequest, "That task isn't in the note any more.")
            }
            let sink = RemindersGate.shared.sink
            var access = sink.access()
            if access == "notDetermined" { access = await sink.requestAccess() }
            guard access == "fullAccess" || access == "writeOnly" else {
                return .object(["added": .bool(false), "access": .string(access),
                                "message": .string("Lima can't add reminders. Allow it in System Settings → Privacy & Security → Reminders.")])
            }
            let when = task.due.map { Self.reminderDate($0, time: task.time) }
            let list = try sink.add(title: String(task.text.prefix(300)), notes: "From the note “\(note.title)” in Lima.",
                                    due: when?.components, alarm: when?.alarm)
            return .object(["added": .bool(true), "access": .string(access), "list": .string(list), "title": .string(task.text)])
        }
    }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
