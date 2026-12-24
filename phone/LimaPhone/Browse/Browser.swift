import SwiftUI
import WebKit

/// The open pages in Search and browse, and which one is showing. The pages'
/// addresses are kept between launches; each one loads when you open it.
@MainActor
@Observable
final class Browser {
    private(set) var tabs: [BrowserTab] = []
    var selectedID: BrowserTab.ID?

    private static let savedKey = "browse.pages"
    private static let selectedKey = "browse.selected"

    init(restore: Bool = true) {
        let saved = restore ? (UserDefaults.standard.stringArray(forKey: Self.savedKey) ?? []) : []
        tabs = saved.compactMap { URL(string: $0) }.map { wire(BrowserTab(url: $0)) }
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

    func close(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tab.webView?.stopLoading()
        tabs.remove(at: index)
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        if selectedID == tab.id { selectedID = tabs[min(index, tabs.count - 1)].id }
        save()
    }

    func closeAll() {
        tabs = [wire(BrowserTab(url: nil))]
        selectedID = tabs[0].id
        save()
    }

    func select(_ tab: BrowserTab) {
        selectedID = tab.id
        save()
    }

    private func insert(_ tab: BrowserTab, select: Bool) {
        let after = tabs.firstIndex { $0.id == selectedID }.map { $0 + 1 } ?? tabs.count
        tabs.insert(tab, at: min(after, tabs.count))
        if select { selectedID = tab.id }
        save()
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
        tab.onChange = { [weak self] in self?.save() }
        return tab
    }

    private func save() {
        let urls = tabs.compactMap { $0.url?.absoluteString }
        UserDefaults.standard.set(urls, forKey: Self.savedKey)
        let selectedWithURL = tabs.filter { $0.url != nil }.firstIndex { $0.id == selectedID } ?? 0
        UserDefaults.standard.set(selectedWithURL, forKey: Self.selectedKey)
    }
}
