import Foundation

/// The app's five pages, in the tab bar's order. Shared with the widgets, which
/// open one by its link.
enum LimaPage: String, CaseIterable, Identifiable, Codable, Sendable {
    case search, youtube, notebook, cookbook, pages
    var id: String { rawValue }

    var title: String {
        switch self {
        case .search: "Search"
        case .youtube: "YouTube"
        case .notebook: "Notebook"
        case .cookbook: "Cookbook"
        case .pages: "Pages"
        }
    }

    var symbol: String {
        switch self {
        case .search: "magnifyingglass"
        case .youtube: "play.rectangle"
        case .notebook: "note.text"
        case .cookbook: "frying.pan"
        case .pages: "macbook.and.iphone"
        }
    }
}

/// A `lima://` link, as the widgets, the Control Center control and the alarms open
/// Lima (docs/architecture/phone.md, Widgets):
///
/// - `lima://open/<page>`: one of the five pages;
/// - `lima://note/new`: the Notebook with a quick note;
/// - `lima://note/<id>`: that note;
/// - `lima://recipe/<id>`: that Cookbook recipe.
///
/// Anything else isn't a Lima link, and opens nothing.
enum LimaLink: Equatable, Sendable {
    case page(LimaPage)
    case newNote
    case note(String)
    case recipe(String)

    static let scheme = "lima"

    init?(url: URL) {
        guard url.scheme?.lowercased() == Self.scheme, let host = url.host()?.lowercased() else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 1, let first = parts.first, !first.isEmpty else { return nil }
        switch host {
        case "open":
            guard let page = LimaPage(rawValue: first.lowercased()) else { return nil }
            self = .page(page)
        case "note":
            if first.lowercased() == "new" { self = .newNote; return }
            guard Self.safe(first) else { return nil }
            self = .note(first)
        case "recipe":
            guard Self.safe(first) else { return nil }
            self = .recipe(first)
        default:
            return nil
        }
    }

    var url: URL {
        switch self {
        case .page(let page): URL(string: "lima://open/\(page.rawValue)")!
        case .newNote: URL(string: "lima://note/new")!
        case .note(let id): URL(string: "lima://note/\(id)")!
        case .recipe(let id): URL(string: "lima://recipe/\(id)")!
        }
    }

    /// The page the link opens on.
    var page: LimaPage {
        switch self {
        case .page(let page): page
        case .newNote, .note: .notebook
        case .recipe: .cookbook
        }
    }

    /// Ids as the stores keep them: letters, digits, "-" and "_" (LocalFiles.safeID).
    private static func safe(_ id: String) -> Bool {
        (1...80).contains(id.utf8.count) && id.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_"
        }
    }
}
