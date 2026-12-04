import AppKit
import CoreSpotlight
import Foundation
import UniformTypeIdentifiers

/// Spotlight's side of "Show in Spotlight", in Lima's helper app.
///
/// `lima-helper.app … spotlight` reads one batch of changes from the runtime
/// (`SpotlightChange` in LimaRuntime/Spotlight.swift) on standard input and
/// applies it to Core Spotlight, so the items belong to the helper. When you
/// open a result, macOS starts the helper with Spotlight's activity and the
/// helper asks Lima to open the note.
enum SpotlightHost {
    static let domain = "notes"

    struct Item: Decodable {
        var id: String
        var title: String
        var text: String
        var tags: [String]
    }

    struct Change: Decodable {
        var add: [Item]
        var remove: [String]
        var removeAll: Bool
    }

    /// Text for Spotlight: the note's Markdown without its markup.
    static func plain(_ markdown: String) -> String {
        markdown
            .replacingOccurrences(of: #"!\[[^\]]*\]\([^)]*\)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"[*_`~]{1,3}"#, with: "", options: .regularExpression)
    }

    static func searchable(_ item: Item) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: .text)
        let text = plain(item.text)
        attributes.title = item.title
        attributes.displayName = item.title
        attributes.contentDescription = String(text.prefix(300))
        attributes.textContent = text
        attributes.keywords = item.tags
        let searchable = CSSearchableItem(uniqueIdentifier: item.id, domainIdentifier: domain, attributeSet: attributes)
        searchable.expirationDate = .distantFuture
        return searchable
    }

    /// `lima-host spotlight`: one batch from standard input, then exit.
    static func runCommand() async -> Never {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        guard let change = try? JSONDecoder().decode(Change.self, from: input) else {
            FileHandle.standardError.write(Data("usage: lima-host spotlight < change.json\n".utf8)); exit(64)
        }
        let index = CSSearchableIndex.default()
        do {
            if change.removeAll { try await index.deleteSearchableItems(withDomainIdentifiers: [domain]) }
            if !change.remove.isEmpty { try await index.deleteSearchableItems(withIdentifiers: change.remove) }
            if !change.add.isEmpty { try await index.indexSearchableItems(change.add.map(searchable)) }
            exit(0)
        } catch {
            FileHandle.standardError.write(Data("lima-host spotlight: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    /// The note a Spotlight result stands for, if `activity` is one.
    static func noteID(_ activity: NSUserActivity) -> String? {
        guard activity.activityType == CSSearchableItemActionType,
              let id = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
              id.range(of: #"^[A-Za-z0-9._:-]{1,120}$"#, options: .regularExpression) != nil else { return nil }
        return id
    }
}

/// The helper app's delegate: Spotlight results open their note in Lima.
final class HelperAppDelegate: NSObject, NSApplicationDelegate {
    func application(_ application: NSApplication, willContinueUserActivityWithType userActivityType: String) -> Bool {
        userActivityType == CSSearchableItemActionType
    }

    func application(_ application: NSApplication, continue userActivity: NSUserActivity,
                     restorationHandler: @escaping ([any NSUserActivityRestoring]) -> Void) -> Bool {
        guard let id = SpotlightHost.noteID(userActivity) else { return false }
        Task {
            ShortcutsHost.activity.begin()
            defer { ShortcutsHost.activity.end() }
            _ = try? await ShortcutsHost.perform("openNote", ["id": id])
        }
        return true
    }
}
