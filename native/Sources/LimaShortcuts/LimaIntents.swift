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
    public init(message: String, items: [String] = []) {
        self.message = message
        self.items = items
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
        AppShortcut(intent: CleanUpTabsIntent(), phrases: ["Clean up \(.applicationName) tabs"], shortTitle: "Clean Up Tabs", systemImageName: "sparkles")
        AppShortcut(intent: ClearAllTabsIntent(), phrases: ["Clear all \(.applicationName) tabs"], shortTitle: "Clear All Tabs", systemImageName: "xmark.circle")
        AppShortcut(intent: SavePageIntent(), phrases: ["Save \(.applicationName) page"], shortTitle: "Save Page", systemImageName: "bookmark")
    }
}
