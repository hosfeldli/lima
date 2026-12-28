import AppIntents
import Foundation
import Observation

/// What works by saying it to Siri, once iOS's "Turn on Lima shortcuts with Siri?" is
/// answered with Turn On (it asks the first time): ten at most, and every
/// phrase has the app's name in it, both Apple's rules. Siri learns an action by its
/// title, not its synonyms, so another way to say one is a phrase of its own here. The other actions
/// (SiriIntents.swift) are in the Shortcuts app.
///
/// The words were chosen by giving them to Siri on an iPhone (iOS 27.2.1), so try any
/// change there. "Timer", "note" and "shopping list" make Siri offer Clock, Notes or
/// Reminders; "Pause the video" as an action's whole title isn't told from the others,
/// while "Pause" in a phrase about the video is; and an action's default is what runs when
/// Siri can't tell, so only the video's has one.
struct LimaShortcuts: AppShortcutsProvider {
    static let shortcutTileColor = ShortcutTileColor.lime

    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CookRecipeIntent(), phrases: [
            "Cook \(\.$recipe) in \(.applicationName)",
            "Cook \(\.$recipe) with \(.applicationName)",
            "Make \(\.$recipe) with \(.applicationName)",
            "Start cooking in \(.applicationName)",
            "Cook a recipe in \(.applicationName)",
            "Cook with \(.applicationName)",
        ], shortTitle: "Cook a Recipe", systemImageName: "frying.pan")
        AppShortcut(intent: CookMoveIntent(), phrases: [
            "\(\.$move) in \(.applicationName)",
            "\(.applicationName) \(\.$move)",
        ], shortTitle: "Cook Along", systemImageName: "repeat")
        AppShortcut(intent: HowMuchIntent(), phrases: [
            "How much \(\.$ingredient) in \(.applicationName)",
            "How many \(\.$ingredient) in \(.applicationName)",
            "How much \(\.$ingredient) do I need in \(.applicationName)",
            "Ask \(.applicationName) how much \(\.$ingredient)",
            "How much do I need in \(.applicationName)",
        ], shortTitle: "How Much", systemImageName: "scalemass")
        AppShortcut(intent: RecipeTimerIntent(), phrases: [
            "\(\.$action) in \(.applicationName)",
            "\(.applicationName) \(\.$action)",
        ], shortTitle: "Recipe Timer", systemImageName: "timer")
        AppShortcut(intent: AddToShoppingListIntent(), phrases: [
            "Shop for \(\.$recipe) in \(.applicationName)",
            "Buy what I need for \(\.$recipe) in \(.applicationName)",
            "Get the ingredients for \(\.$recipe) in \(.applicationName)",
        ], shortTitle: "Add to Shopping List", systemImageName: "cart.badge.plus")
        AppShortcut(intent: ReadShoppingListIntent(), phrases: [
            "What do I need to buy in \(.applicationName)",
            "What's left to buy in \(.applicationName)",
        ], shortTitle: "Shopping List", systemImageName: "cart")
        AppShortcut(intent: NewNoteIntent(), phrases: [
            "Quick note in \(.applicationName)",
            "Write something down in \(.applicationName)",
        ], shortTitle: "New Note", systemImageName: "square.and.pencil")
        AppShortcut(intent: PlayVideoIntent(), phrases: [
            "Play number \(\.$number) in \(.applicationName)",
            "Play video \(\.$number) in \(.applicationName)",
            "Play the \(\.$number) video in \(.applicationName)",
            "Pick number \(\.$number) in \(.applicationName)",
            "Choose number \(\.$number) in \(.applicationName)",
            "\(.applicationName) number \(\.$number)",
            "Pick a video in \(.applicationName)",
            "Choose a video in \(.applicationName)",
            "Find a video in \(.applicationName)",
        ], shortTitle: "Play a Video", systemImageName: "play.rectangle")
        AppShortcut(intent: VideoMoveIntent(), phrases: [
            "\(\.$move) the video in \(.applicationName)",
            "\(\.$move) video in \(.applicationName)",
            "\(\.$move) in \(.applicationName)",
            "Next video in \(.applicationName)",
            "Play the next video in \(.applicationName)",
            "Skip this video in \(.applicationName)",
        ], shortTitle: "Control the Video", systemImageName: "forward.end")
        AppShortcut(intent: SearchInLimaIntent(), phrases: [
            "Search in \(.applicationName)",
            "Search the web in \(.applicationName)",
        ], shortTitle: "Search", systemImageName: "magnifyingglass")
    }
}

/// Keeps Siri's names up to date: your recipes, and the ingredients of the one
/// you're cooking. Siri is told only when they change.
@MainActor
final class SiriWords {
    static let shared = SiriWords()
    private var watching = false
    private var told: [String] = []

    /// Starts following the Cookbook and Cook along (once the stores are read).
    func watch() {
        guard !watching else { return refresh() }
        watching = true
        follow()
    }

    private func follow() {
        withObservationTracking {
            _ = CookbookStore.shared.records
            _ = CookTimers.shared.runs
            _ = CookTimers.shared.localRuns
        } onChange: {
            Task { @MainActor in self.follow() }
        }
        refresh()
    }

    func refresh() {
        let words = CookbookStore.shared.newestFirst.prefix(RecipeQuery.learned).map { $0["title"].textValue }.sorted()
            + [CookVoice.shared.cookingID ?? ""]
        guard words != told else { return }
        told = words
        LimaShortcuts.updateAppShortcutParameters()
    }
}
