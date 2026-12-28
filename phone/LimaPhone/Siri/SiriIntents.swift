import AppIntents
import Foundation

// What Siri and the Shortcuts app can do in Lima. Each action asks for the phone to
// be unlocked (Siri asks for Face ID by itself), as Lima's files can't be read
// otherwise, and answers in words, so all of cooking works without looking.

/// Cook a recipe: Lima opens on it in Cook along, where the screen stays on.
struct CookRecipeIntent: AppIntent {
    static let title: LocalizedStringResource = "Cook a Recipe"
    static let description = IntentDescription("Opens a recipe from your Cookbook in Cook along and reads the first step.", categoryName: "Cooking")
    static let openAppWhenRun = true
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Recipe", requestValueDialog: "Which recipe?") var recipe: RecipeEntity

    static var parameterSummary: some ParameterSummary { Summary("Cook \(\.$recipe)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await CookVoice.shared.start(recipe.id)
        AppRouter.shared.cook(recipe.id)
        SiriWords.shared.refresh()
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}

/// The next step of what you're cooking.
struct NextStepIntent: AppIntent {
    static let title: LocalizedStringResource = "Next Step"
    static let description = IntentDescription("Marks the step you're on as done and reads the next one.", categoryName: "Cooking")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await CookVoice.shared.next()
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}

enum CookMove: String, AppEnum {
    case next, again, back, stop

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Cook Along"
    static let caseDisplayRepresentations: [CookMove: DisplayRepresentation] = [
        .next: DisplayRepresentation(title: "Next step", image: .init(systemName: "chevron.forward"),
                                     synonyms: ["What's next", "Next", "The next step"]),
        .again: DisplayRepresentation(title: "Say that again", image: .init(systemName: "repeat"),
                                      synonyms: ["Repeat the step", "Read the step", "What step am I on"]),
        .back: DisplayRepresentation(title: "Last step", image: .init(systemName: "chevron.backward"),
                                     synonyms: ["Go back a step", "Previous step", "Step back"]),
        .stop: DisplayRepresentation(title: "Done cooking", image: .init(systemName: "xmark"),
                                     synonyms: ["Stop cooking", "Finish cooking", "Leave Cook along"]),
    ]
}

/// The next step, repeat, go back or stop.
struct CookMoveIntent: AppIntent {
    static let title: LocalizedStringResource = "Cook Along"
    static let description = IntentDescription("Reads the next step, repeats the one you're on, goes back one, or stops cooking.", categoryName: "Cooking")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    /// No default: when Siri can't tell which, it asks, and never does another one instead.
    @Parameter(title: "Action", requestValueDialog: "Which one?") var move: CookMove

    init() {}
    init(_ move: CookMove) { self.move = move }

    static var parameterSummary: some ParameterSummary { Summary("\(\.$move)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let voice = CookVoice.shared
        let said = switch move {
        case .next: try await voice.next()
        case .again: try await voice.repeatStep()
        case .back: try await voice.back()
        case .stop: try await voice.stop()
        }
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}

/// How much of an ingredient, at the servings the recipe is set to.
struct HowMuchIntent: AppIntent {
    static let title: LocalizedStringResource = "How Much of an Ingredient"
    static let description = IntentDescription("Says how much of an ingredient the recipe you're cooking needs, at the servings you chose.", categoryName: "Cooking")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Ingredient", requestValueDialog: "Which ingredient?") var ingredient: IngredientEntity

    static var parameterSummary: some ParameterSummary { Summary("How much \(\.$ingredient)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await CookVoice.shared.amount(of: ingredient.id)
        return .result(value: said, dialog: "\(said)")
    }
}

enum TimerChoice: String, AppEnum {
    case start, pause, resume, addFive, stop, left

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Recipe Timer"
    static let caseDisplayRepresentations: [TimerChoice: DisplayRepresentation] = [
        .start: DisplayRepresentation(title: "Time this step", image: .init(systemName: "timer"), synonyms: ["Start timing", "Start the timer", "Start the step's timer"]),
        .pause: DisplayRepresentation(title: "Pause timing", image: .init(systemName: "pause"), synonyms: ["Pause the timer", "Pause timer"]),
        .resume: DisplayRepresentation(title: "Resume timing", image: .init(systemName: "play"), synonyms: ["Resume the timer", "Resume timer", "Continue the timer"]),
        .addFive: DisplayRepresentation(title: "More time", image: .init(systemName: "plus"), synonyms: ["Add five minutes", "Five more minutes", "Add 5 minutes"]),
        .stop: DisplayRepresentation(title: "Stop timing", image: .init(systemName: "stop"), synonyms: ["Stop the timer", "Stop timer", "Cancel the timer", "Turn off the timer"]),
        .left: DisplayRepresentation(title: "How long is left", image: .init(systemName: "hourglass"), synonyms: ["How much time is left", "Check my timers"]),
    ]

    /// Nil for how long is left, which changes nothing.
    var move: CookVoice.TimerMove? {
        switch self {
        case .start: .start
        case .pause: .pause
        case .resume: .resume
        case .addFive: .addFive
        case .stop: .stop
        case .left: nil
        }
    }
}

/// The step's own timer: start, pause, resume, five more minutes, stop.
struct RecipeTimerIntent: AppIntent {
    static let title: LocalizedStringResource = "Recipe Timer"
    static let description = IntentDescription("Starts the timer for the step you're on, or pauses, resumes, extends or stops a recipe timer.", categoryName: "Cooking")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    /// No default: when Siri can't tell which, it asks, and never does another one instead.
    @Parameter(title: "Action", requestValueDialog: "Which one?") var action: TimerChoice

    init() {}
    init(_ action: TimerChoice) { self.action = action }

    static var parameterSummary: some ParameterSummary { Summary("\(\.$action)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let voice = CookVoice.shared
        let said = if let move = action.move { try await voice.timer(move) } else { try voice.timeLeft() }
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}

struct TimeLeftIntent: AppIntent {
    static let title: LocalizedStringResource = "Time Left on Recipe Timers"
    static let description = IntentDescription("Says how long your recipe timers have left.", categoryName: "Cooking")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try CookVoice.shared.timeLeft()
        return .result(value: said, dialog: "\(said)")
    }
}

struct OpenRecipeIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Recipe"
    static let description = IntentDescription("Opens a recipe in your Cookbook.", categoryName: "Cookbook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Recipe", requestValueDialog: "Which recipe?") var target: RecipeEntity

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    @MainActor
    func perform() async throws -> some IntentResult {
        AppRouter.shared.open(.recipe(target.id))
        return .result()
    }
}

struct AddToShoppingListIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Recipe to Shopping List"
    static let description = IntentDescription("Adds a recipe's ingredients to Lima's shopping list, at the servings you chose.", categoryName: "Cookbook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Recipe", requestValueDialog: "Which recipe?") var recipe: RecipeEntity

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$recipe) to the shopping list") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try CookVoice.shared.addToShopping(recipe.id)
        return .result(value: said, dialog: "\(said)")
    }
}

/// Reads what's left to buy, and gives Shortcuts the lines (to put in Reminders, say).
struct ReadShoppingListIntent: AppIntent {
    static let title: LocalizedStringResource = "Read Shopping List"
    static let description = IntentDescription("Reads what's left to buy on Lima's shopping list.", categoryName: "Cookbook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<[String]> & ProvidesDialog {
        let lines = try await CookVoice.shared.shopping()
        let said = try await CookVoice.shared.sayShopping()
        return .result(value: lines, dialog: "\(said)")
    }
}

// MARK: The Notebook

struct NewNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "New Note"
    static let description = IntentDescription("Makes a note in Lima's Notebook.", categoryName: "Notebook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Text", inputOptions: .init(multiline: true), requestValueDialog: "What should it say?") var text: String

    static var parameterSummary: some ParameterSummary { Summary("Make a note: \(\.$text)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<NoteEntity> & ProvidesDialog {
        try CookVoice.shared.ready()
        let note = try NoteVoice.create(text, in: .shared)
        CookVoice.finishInBackground()
        return .result(value: NoteEntity(note), dialog: "Saved in your Notebook.")
    }
}

struct AddToNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Add to Note"
    static let description = IntentDescription("Adds a line to the end of a note.", categoryName: "Notebook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Text", inputOptions: .init(multiline: true), requestValueDialog: "What should I add?") var text: String
    @Parameter(title: "Note", requestValueDialog: "To which note?") var note: NoteEntity

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$text) to \(\.$note)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<NoteEntity> & ProvidesDialog {
        try CookVoice.shared.ready()
        let changed = try NoteVoice.append(text, to: note.id, in: .shared)
        CookVoice.finishInBackground()
        return .result(value: NoteEntity(changed), dialog: "Added to \(changed.title).")
    }
}

struct ReadNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Read Note"
    static let description = IntentDescription("Reads a note out, and gives Shortcuts its text. Locked notes stay locked.", categoryName: "Notebook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Note", requestValueDialog: "Which note?") var note: NoteEntity

    static var parameterSummary: some ParameterSummary { Summary("Read \(\.$note)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        try CookVoice.shared.ready()
        let text = try NoteVoice.text(of: note.id, in: .shared)
        return .result(value: text, dialog: "\(NoteVoice.spoken(text))")
    }
}

struct OpenNoteIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Note"
    static let description = IntentDescription("Opens a note in Lima's Notebook.", categoryName: "Notebook")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication

    @Parameter(title: "Note", requestValueDialog: "Which note?") var target: NoteEntity

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    @MainActor
    func perform() async throws -> some IntentResult {
        AppRouter.shared.open(.note(target.id))
        return .result()
    }
}

/// The Notebook by voice, on the store the app uses.
@MainActor
enum NoteVoice {
    static func create(_ text: String, in store: NotebookStore) throws -> Note {
        let words = clean(text)
        guard !words.isEmpty else { throw SiriFailure.other("There was nothing to write.") }
        return try store.create(markdown: words)
    }

    static func append(_ text: String, to id: String, in store: NotebookStore) throws -> Note {
        let words = clean(text)
        guard !words.isEmpty else { throw SiriFailure.other("There was nothing to add.") }
        // What's typed in an open editor first, so neither undoes the other.
        store.flush(id)
        let note = try open(id, in: store)
        let last = note.markdown.split(separator: "\n", omittingEmptySubsequences: true).last.map(String.init) ?? ""
        // A list goes on as a list; a checklist's new item isn't done.
        let marker = last.firstMatch(of: /^\s*[-*+]\s+(\[[ xX]\]\s+)?/).map { $0.1 == nil ? String($0.0) : String($0.0.prefix { $0 != "[" }) + "[ ] " } ?? ""
        let base = note.markdown.replacing(/\s+$/, with: "")
        try store.save(id, markdown: base.isEmpty ? words : "\(base)\n\(marker)\(words)")
        return try open(id, in: store)
    }

    static func text(of id: String, in store: NotebookStore) throws -> String {
        store.flush(id)
        return try open(id, in: store).markdown
    }

    /// Markdown's marks aren't read out.
    static func spoken(_ markdown: String) -> String {
        let lines = markdown.split(separator: "\n").map { line in
            line.replacing(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?)/, with: "").replacing(/[*_`~]/, with: "")
        }.filter { !$0.isEmpty }
        return lines.isEmpty ? "That note is empty." : lines.joined(separator: "\n")
    }

    private static func open(_ id: String, in store: NotebookStore) throws -> Note {
        guard let note = store.note(id), note.trashedAt == nil else { throw SiriFailure.other("That note isn't in your Notebook any more.") }
        guard !note.isLocked else { throw SiriFailure.other("That note is locked. Open it in Lima.") }
        guard note.kind == .classic else { throw SiriFailure.other("That note is a canvas. Open it in Lima on your Mac.") }
        return note
    }

    private static func clean(_ text: String) -> String {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return words.prefix(1).uppercased() + words.dropFirst()
    }
}

// MARK: The web

struct SearchInLimaIntent: AppIntent {
    static let title: LocalizedStringResource = "Search the Web in Lima"
    static let description = IntentDescription("Opens a web search or an address in Lima.", categoryName: "Browsing")
    static let openAppWhenRun = true

    @Parameter(title: "Search", requestValueDialog: "What do you want to search for?") var query: String

    static var parameterSummary: some ParameterSummary { Summary("Search for \(\.$query)") }

    @MainActor
    func perform() async throws -> some IntentResult {
        let router = AppRouter.shared
        guard let url = AddressInput.destination(for: query, engine: router.settings.searchEngine) else { throw SiriFailure.other("There was nothing to search for.") }
        router.page = .search
        Browser.shared.openFromAnotherApp(url, privately: false)
        return .result()
    }
}
