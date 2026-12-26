import Foundation

/// A page you closed, kept so you can open it again. Ordinary pages only, on this
/// phone only, never sent.
struct ClosedPage: Codable, Equatable, Identifiable {
    var id = UUID()
    var url: String
    var title: String
    var at: Double
    /// The pages it belonged with, to go back among them.
    var group: UUID? = nil

    static let limit = 40

    /// `page` put first; the same address is listed once, and only web pages are.
    static func adding(_ page: ClosedPage, to list: [ClosedPage]) -> [ClosedPage] {
        guard let scheme = URL(string: page.url)?.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return list }
        return Array(([page] + list.filter { $0.url != page.url }).prefix(limit))
    }
}
