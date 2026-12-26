import Foundation

/// Pages that belong together: one, and those opened from its links.
struct PageGroup: Identifiable {
    let id: UUID
    var tabs: [BrowserTab]

    /// The pages in their groups, each group where its first page is.
    @MainActor
    static func of(_ tabs: [BrowserTab]) -> [PageGroup] {
        var groups: [PageGroup] = []
        var place: [UUID: Int] = [:]
        for tab in tabs {
            if let index = place[tab.group] {
                groups[index].tabs.append(tab)
            } else {
                place[tab.group] = groups.count
                groups.append(PageGroup(id: tab.group, tabs: [tab]))
            }
        }
        return groups
    }

    /// The groups, the one you used last at the end; the one in front is always last.
    @MainActor
    static func byUse(_ tabs: [BrowserTab], front: UUID?) -> [PageGroup] {
        func used(_ group: PageGroup) -> Double {
            group.tabs.contains { $0.id == front } ? .infinity : group.tabs.map(\.lastUsed).max() ?? 0
        }
        return of(tabs).enumerated().sorted { a, b in
            let (x, y) = (used(a.element), used(b.element))
            return x == y ? a.offset < b.offset : x < y
        }.map(\.element)
    }
}
