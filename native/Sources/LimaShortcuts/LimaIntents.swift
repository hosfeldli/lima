import AppIntents
import Foundation

// Lima's actions in Apple Shortcuts. They live in Lima's helper app
// (lima-helper.app), which macOS starts when a Shortcut runs one; each
// action hands its inputs to `LimaShortcutsBridge.handler`, which LimaHost
// sets to talk to Lima's runtime. This module imports nothing of Lima's so
// the repack can extract its App Intents metadata on its own.

/// What an action asks Lima to do, and what Lima answers.
public struct ShortcutRequest: Sendable {
    public var action: String
    public var values: [String: String]
}

public struct ShortcutReply: Sendable {
    public var message: String
    public var items: [String]
    /// Notes as (id, title), for actions that hand notes to the next action.
    public var notes: [ShortcutNote]
    public init(message: String, items: [String] = [], notes: [ShortcutNote] = []) {
        self.message = message
        self.items = items
        self.notes = notes
    }
}

public struct ShortcutNote: Sendable {
    public var id: String
    public var title: String
    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

public enum LimaShortcutsBridge {
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var handler: (@Sendable (ShortcutRequest) async throws -> ShortcutReply)?
    }
    private static let box = Box()

    /// Set once by LimaHost at launch.
    public static var handler: (@Sendable (ShortcutRequest) async throws -> ShortcutReply)? {
        get { box.lock.withLock { box.handler } }
        set { box.lock.withLock { box.handler = newValue } }
    }

    static func run(_ action: String, _ values: [String: String] = [:]) async throws -> ShortcutReply {
        guard let handler else { throw ShortcutFailure(message: "Lima's Shortcuts helper isn't ready. Try again.") }
        return try await handler(ShortcutRequest(action: action, values: values))
    }
}

public struct ShortcutFailure: Error, CustomLocalizedStringResourceConvertible, LocalizedError {
    public var message: String
    public init(message: String) { self.message = message }
    public var localizedStringResource: LocalizedStringResource { LocalizedStringResource(stringLiteral: message) }
    public var errorDescription: String? { message }
}

struct OpenAddressIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Address in Lima"
    static let description = IntentDescription("Opens a web address in a new tab in Lima.")
    @Parameter(title: "Address") var url: URL

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$url) in Lima") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("openURL", ["url": url.absoluteString]).message)
    }
}

struct FolderOptions: DynamicOptionsProvider {
    func results() async throws -> [String] { try await LimaShortcutsBridge.run("folders").items }
}

struct OpenFolderIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Folder in Lima"
    static let description = IntentDescription("Opens one of your tab folders in Lima's sidebar and shows its first tab.")
    @Parameter(title: "Folder", optionsProvider: FolderOptions()) var folder: String

    static var parameterSummary: some ParameterSummary { Summary("Open the \(\.$folder) folder in Lima") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("openFolder", ["name": folder]).message)
    }
}

struct NewNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "New Lima Note"
    static let description = IntentDescription("Saves text as a new note in Lima's Notebook.")
    @Parameter(title: "Text", inputOptions: String.IntentInputOptions(multiline: true)) var text: String
    @Parameter(title: "Title", default: "") var noteTitle: String

    static var parameterSummary: some ParameterSummary { Summary("Save \(\.$text) to Lima's Notebook") { \.$noteTitle } }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("newNote", ["text": text, "title": noteTitle]).message)
    }
}

struct SearchNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Search Lima Notes"
    static let description = IntentDescription("Finds notes in Lima's Notebook and returns their text.")
    @Parameter(title: "Search For") var query: String

    static var parameterSummary: some ParameterSummary { Summary("Search Lima notes for \(\.$query)") }

    func perform() async throws -> some IntentResult & ReturnsValue<[String]> {
        .result(value: try await LimaShortcutsBridge.run("searchNotes", ["query": query]).items)
    }
}

/// A note in Lima's Notebook, as Shortcuts passes it between actions.
/// Locked notes and notes in the trash are never offered.
struct NoteEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Lima Note"
    static let defaultQuery = NoteQuery()
    var id: String
    @Property(title: "Title") var title: String

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    init(_ note: ShortcutNote) { self.init(id: note.id, title: note.title) }

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct NoteQuery: EntityStringQuery {
    func entities(for identifiers: [NoteEntity.ID]) async throws -> [NoteEntity] {
        try await LimaShortcutsBridge.run("notes", ["ids": identifiers.joined(separator: "\n")]).notes.map(NoteEntity.init)
    }

    func entities(matching string: String) async throws -> [NoteEntity] {
        try await LimaShortcutsBridge.run("notes", ["query": string]).notes.map(NoteEntity.init)
    }

    func suggestedEntities() async throws -> [NoteEntity] {
        try await LimaShortcutsBridge.run("notes").notes.map(NoteEntity.init)
    }
}

struct FindNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Find Lima Notes"
    static let description = IntentDescription("Finds notes in Lima's Notebook whose title or text matches, to pass to other actions such as Append to Lima Note.")
    @Parameter(title: "Search For") var query: String

    static var parameterSummary: some ParameterSummary { Summary("Find Lima notes matching \(\.$query)") }

    func perform() async throws -> some IntentResult & ReturnsValue<[NoteEntity]> {
        .result(value: try await LimaShortcutsBridge.run("notes", ["query": query]).notes.map(NoteEntity.init))
    }
}

struct AppendToNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Append to Lima Note"
    static let description = IntentDescription("Adds text to the end of a note in Lima's Notebook. You can undo it in the note.")
    @Parameter(title: "Text", inputOptions: String.IntentInputOptions(multiline: true)) var text: String
    @Parameter(title: "Note") var note: NoteEntity

    static var parameterSummary: some ParameterSummary { Summary("Append \(\.$text) to \(\.$note)") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("appendNote", ["id": note.id, "text": text]).message)
    }
}

struct SavePageIntent: AppIntent {
    static let title: LocalizedStringResource = "Save Lima Page to Notebook"
    static let description = IntentDescription("Saves the page you're looking at in Lima to the Notebook.")
    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("savePage").message)
    }
}

struct CleanUpTabsIntent: AppIntent {
    static let title: LocalizedStringResource = "Clean Up Lima Tabs"
    static let description = IntentDescription("Runs Cleanup on the temporary tabs in Lima's front window. Undo is in Lima's toast.")
    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("cleanup").message)
    }
}

struct ClearAllTabsIntent: AppIntent {
    static let title: LocalizedStringResource = "Clear All Lima Tabs"
    static let description = IntentDescription("Closes the temporary tabs in Lima's front window, keeping the tab you're on, its split view and live calls. Undo is in Lima's toast.")
    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("clearAll").message)
    }
}

struct AutomationOptions: DynamicOptionsProvider {
    func results() async throws -> [String] { try await LimaShortcutsBridge.run("automations").items }
}

struct RunAutomationIntent: AppIntent {
    static let title: LocalizedStringResource = "Run Lima Automation"
    static let description = IntentDescription("Runs one of your Lima automations in Lima's front window.")
    @Parameter(title: "Automation", optionsProvider: AutomationOptions()) var automation: String

    static var parameterSummary: some ParameterSummary { Summary("Run \(\.$automation) in Lima") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try await LimaShortcutsBridge.run("runAutomation", ["name": automation]).message)
    }
}

struct LimaAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: NewNoteIntent(), phrases: ["New \(.applicationName) note", "Save to \(.applicationName) Notebook"],
                    shortTitle: "New Note", systemImageName: "square.and.pencil")
        AppShortcut(intent: AppendToNoteIntent(), phrases: ["Add to a \(.applicationName) note", "Append to \(.applicationName) note"],
                    shortTitle: "Append to Note", systemImageName: "text.append")
        AppShortcut(intent: CleanUpTabsIntent(), phrases: ["Clean up \(.applicationName) tabs"], shortTitle: "Clean Up Tabs", systemImageName: "sparkles")
        AppShortcut(intent: ClearAllTabsIntent(), phrases: ["Clear all \(.applicationName) tabs"], shortTitle: "Clear All Tabs", systemImageName: "xmark.circle")
        AppShortcut(intent: SavePageIntent(), phrases: ["Save \(.applicationName) page"], shortTitle: "Save Page", systemImageName: "square.and.arrow.down")
    }
}
