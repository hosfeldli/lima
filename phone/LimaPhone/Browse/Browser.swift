import SwiftUI
import WebKit

/// The open pages in Search and browse, and which one is showing. The pages'
/// addresses are kept between launches; each one loads when you open it. Once
/// paired, they're also the phone's container on your Macs (Sync/PhoneTabs.swift).
@MainActor
@Observable
final class Browser {
    /// Search and browse's pages, which PhoneTabs shows on your Macs.
    static let shared = Browser()

    private(set) var tabs: [BrowserTab] = []
    var selectedID: BrowserTab.ID?
    /// Pages opened, closed, moved or given a new address or title (`true`:
    /// another page came to front).
    @ObservationIgnored var onTabsChanged: ((Bool) -> Void)?
    @ObservationIgnored private let persists: Bool

    private static let savedKey = "browse.pages"
    private static let titlesKey = "browse.titles"
    private static let selectedKey = "browse.selected"
    private static let usedKey = "browse.used"

    init(restore: Bool = true) {
        persists = restore
        let saved = restore ? (UserDefaults.standard.stringArray(forKey: Self.savedKey) ?? []) : []
        let titles = restore ? (UserDefaults.standard.stringArray(forKey: Self.titlesKey) ?? []) : []
        // When each page was last in front, for Clean Up; a page from before
        // Lima kept that counts from now, so nothing is put away at once.
        let used = restore ? (UserDefaults.standard.array(forKey: Self.usedKey) as? [Double] ?? []) : []
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        tabs = saved.enumerated().compactMap { index, text in
            URL(string: text).map { wire(BrowserTab(url: $0, title: titles.indices.contains(index) ? titles[index] : "",
                                                    used: used.indices.contains(index) && used[index] > 0 ? used[index] : now)) }
        }
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        let index = UserDefaults.standard.integer(forKey: Self.selectedKey)
        selectedID = tabs[min(max(index, 0), tabs.count - 1)].id
        #if DEBUG
        // For checking by hand: xcrun simctl launch <device> dev.lima.phone -LimaOpen <address>
        if let text = UserDefaults.standard.string(forKey: "LimaOpen"), let url = AddressInput.destination(for: text) {
            let tab = wire(BrowserTab(url: url))
            tabs.append(tab)
            selectedID = tab.id
        }
        #endif
    }

    var selected: BrowserTab {
        tabs.first { $0.id == selectedID } ?? tabs[0]
    }

    /// A new, empty page (the search screen), selected.
    @discardableResult
    func newTab(url: URL? = nil, select: Bool = true) -> BrowserTab {
        let tab = wire(BrowserTab(url: url))
        insert(tab, select: select)
        if url != nil { Task { await tab.start() } }
        return tab
    }

    // MARK: Clean Up and Send to Mac

    /// Takes pages away (Clean Up, Send to Mac) and returns them with where they
    /// were, for `putBack`. Your Macs see them go from the iPhone container.
    @discardableResult
    func putAway(_ ids: [BrowserTab.ID]) -> [(BrowserTab, Int)] {
        let wanted = Set(ids)
        let gone = tabs.enumerated().filter { wanted.contains($0.element.id) }.map { ($0.element, $0.offset) }
        guard !gone.isEmpty else { return [] }
        let wasFront = gone.contains { $0.0.id == selectedID }
        for (tab, _) in gone { tab.webView?.stopLoading() }
        tabs.removeAll { wanted.contains($0.id) }
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        if wasFront, let first = gone.first { selectedID = tabs[min(first.1, tabs.count - 1)].id }
        save(front: wasFront)
        return gone
    }

    /// Undo: pages back where they were.
    func putBack(_ entries: [(BrowserTab, Int)]) {
        // The empty search page a putting away left behind goes again.
        if tabs.count == 1, !tabs[0].hasPage { tabs = [] }
        for (tab, index) in entries.sorted(by: { $0.1 < $1.1 }) where !tabs.contains(where: { $0.id == tab.id }) {
            tabs.insert(tab, at: min(index, tabs.count))
        }
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        if !tabs.contains(where: { $0.id == selectedID }) { selectedID = tabs[0].id }
        save()
    }

    /// A put-away page opened again: at the end, unloaded, behind the one in front.
    @discardableResult
    func reopen(_ url: URL, title: String, used: Double) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, title: title, used: used))
        if tabs.count == 1, !tabs[0].hasPage, selectedID == tabs[0].id {
            tabs = [tab]
            selectedID = tab.id
        } else {
            tabs.append(tab)
        }
        save()
        return tab
    }

    func close(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tab.webView?.stopLoading()
        tabs.remove(at: index)
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        let wasFront = selectedID == tab.id
        if wasFront { selectedID = tabs[min(index, tabs.count - 1)].id }
        save(front: wasFront)
    }

    func closeAll() {
        tabs = [wire(BrowserTab(url: nil))]
        selectedID = tabs[0].id
        save(front: true)
    }

    func select(_ tab: BrowserTab) {
        selectedID = tab.id
        save(front: true)
    }

    // MARK: Your Macs' changes to the phone's container (PhoneTabs)

    /// A page a Mac opened in its iPhone container: at the end, unloaded, behind.
    @discardableResult
    func syncOpen(_ url: URL, title: String) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, title: title))
        // The empty search page you'd see first stays first only when it's alone.
        tabs.append(tab)
        save(notify: false)
        return tab
    }

    /// A page a Mac closed there.
    func syncClose(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tab.webView?.stopLoading()
        tabs.remove(at: index)
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        if selectedID == tab.id { selectedID = tabs[min(index, tabs.count - 1)].id }
        save(notify: false)
    }

    /// The synced pages in the container's order (`ids`); the rest after them, as they were.
    func syncOrder(_ ids: [BrowserTab.ID]) {
        let wanted = ids.compactMap { id in tabs.first { $0.id == id } }
        let rest = tabs.filter { tab in !ids.contains(tab.id) }
        let next = wanted + rest
        guard next.map(\.id) != tabs.map(\.id) else { return }
        tabs = next
        save(notify: false)
    }

    private func insert(_ tab: BrowserTab, select: Bool) {
        let after = tabs.firstIndex { $0.id == selectedID }.map { $0 + 1 } ?? tabs.count
        tabs.insert(tab, at: min(after, tabs.count))
        if select { selectedID = tab.id }
        save(front: select)
    }

    private func wire(_ tab: BrowserTab) -> BrowserTab {
        tab.openInNewTab = { [weak self, weak tab] request, config in
            guard let self else { return nil }
            if let config {
                // WebKit's own new window (a target=_blank link or window.open): it
                // must get a web view made from the configuration it gave.
                let view = WebViews.child(of: config)
                let child = self.wire(BrowserTab(child: view))
                self.insert(child, select: true)
                return view
            }
            // "Open in New Page" from a link's menu: behind this one, as in Safari.
            if let url = request?.url { _ = tab; self.newTab(url: url, select: false) }
            return nil
        }
        tab.onClose = { [weak self, weak tab] in
            guard let self, let tab else { return }
            self.close(tab)
        }
        tab.onChange = { [weak self, weak tab] in self?.save(front: tab?.id == self?.selectedID) }
        return tab
    }

    private func save(front: Bool = false, notify: Bool = true) {
        if persists {
            let kept = tabs.filter { $0.url != nil }
            UserDefaults.standard.set(kept.compactMap { $0.url?.absoluteString }, forKey: Self.savedKey)
            UserDefaults.standard.set(kept.map(\.syncTitle), forKey: Self.titlesKey)
            UserDefaults.standard.set(kept.map(\.lastUsed), forKey: Self.usedKey)
            let selectedWithURL = kept.firstIndex { $0.id == selectedID } ?? 0
            UserDefaults.standard.set(selectedWithURL, forKey: Self.selectedKey)
        }
        if front { selected.used() }
        if notify { onTabsChanged?(front) }
    }
}
