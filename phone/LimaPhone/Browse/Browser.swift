import SwiftUI
import WebKit

/// The open pages in Search and browse, and which one is showing. The pages'
/// addresses are kept between launches; each one loads when you open it. Once
/// paired, they're also the phone's container on your Macs (Sync/PhoneTabs.swift).
/// Private pages are kept apart, in `privateTabs`: never saved, never on your
/// Macs, and sharing one website data store that goes with the last of them.
@MainActor
@Observable
final class Browser {
    /// Search and browse's pages, which PhoneTabs shows on your Macs.
    static let shared = Browser()

    private(set) var tabs: [BrowserTab] = []
    /// Private pages, as in Safari: in memory only, so a relaunch starts without them.
    private(set) var privateTabs: [BrowserTab] = []
    /// The private pages' cookies, storage and sign-ins, in memory only; made for
    /// the first private page and dropped (emptied) when the last one closes.
    @ObservationIgnored private(set) var privateStore: WKWebsiteDataStore?
    /// The ordinary page that was in front before a private one, to go back to.
    @ObservationIgnored private var lastOrdinaryID: BrowserTab.ID?
    var selectedID: BrowserTab.ID?
    /// Goes up each time a page is gone to (not when one only comes to front
    /// because another closed): the list over the pages closes then.
    private(set) var visits = 0
    /// Pages you closed, newest first, to open again.
    private(set) var closed: [ClosedPage] = []
    /// Pages opened, closed, moved or given a new address or title (`true`:
    /// another page came to front).
    @ObservationIgnored var onTabsChanged: ((Bool) -> Void)?
    @ObservationIgnored private let persists: Bool
    @ObservationIgnored private let defaults: UserDefaults

    private static let savedKey = "browse.pages"
    private static let titlesKey = "browse.titles"
    private static let selectedKey = "browse.selected"
    private static let usedKey = "browse.used"
    private static let groupsKey = "browse.groups"
    private static let closedKey = "browse.closed"

    /// `defaults`: where the pages are kept (another suite in tests).
    init(restore: Bool = true, defaults: UserDefaults = .standard) {
        persists = restore
        self.defaults = defaults
        let saved = restore ? (defaults.stringArray(forKey: Self.savedKey) ?? []) : []
        let titles = restore ? (defaults.stringArray(forKey: Self.titlesKey) ?? []) : []
        // When each page was last in front, for Clean Up; a page from before
        // Lima kept that counts from now, so nothing is put away at once.
        let used = restore ? (defaults.array(forKey: Self.usedKey) as? [Double] ?? []) : []
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        tabs = saved.enumerated().compactMap { index, text in
            URL(string: text).map { wire(BrowserTab(url: $0, title: titles.indices.contains(index) ? titles[index] : "",
                                                    used: used.indices.contains(index) && used[index] > 0 ? used[index] : now)) }
        }
        // Which pages belong together; ones from before Lima kept that stand alone.
        let groups = restore ? (defaults.stringArray(forKey: Self.groupsKey) ?? []) : []
        if groups.count == tabs.count, tabs.count == saved.count {
            for (tab, text) in zip(tabs, groups) { if let group = UUID(uuidString: text) { tab.group = group } }
        }
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        if restore, let data = defaults.data(forKey: Self.closedKey) {
            closed = (try? JSONDecoder().decode([ClosedPage].self, from: data)) ?? []
        }
        let index = defaults.integer(forKey: Self.selectedKey)
        selectedID = tabs[min(max(index, 0), tabs.count - 1)].id
        #if DEBUG
        // For checking by hand: xcrun simctl launch <device> dev.lima.phone -LimaOpen <address>
        if let text = UserDefaults.standard.string(forKey: "LimaOpen"), let url = AddressInput.destination(for: text) {
            let tab = wire(BrowserTab(url: url))
            tabs.append(tab)
            selectedID = tab.id
        }
        // -LimaOpenPrivate YES: opens on an empty private page.
        if UserDefaults.standard.bool(forKey: "LimaOpenPrivate") {
            let made = Task { @MainActor [weak self] in self?.newPrivateTab() }
            _ = made
        }
        #endif
    }

    var selected: BrowserTab {
        privateTabs.first { $0.id == selectedID } ?? tabs.first { $0.id == selectedID } ?? tabs[0]
    }

    /// The page in front when it's an ordinary one: what your Macs may see. Nil
    /// while a private page is in front.
    var frontPage: BrowserTab? {
        let tab = selected
        return tab.isPrivate ? nil : tab
    }

    /// A new private page (the search screen unless `url`), selected.
    @discardableResult
    func newPrivateTab(url: URL? = nil) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, privateStore: privateDataStore()))
        insertPrivate(tab, select: true)
        if url != nil { Task { await tab.start() } }
        return tab
    }

    /// Closes every private page; their cookies and sign-ins go with them.
    func closeAllPrivate() {
        guard !privateTabs.isEmpty else { return }
        let wasFront = selected.isPrivate
        for tab in privateTabs { tab.webView?.stopLoading() }
        privateTabs = []
        dropPrivateStore()
        if wasFront { selectedID = ordinaryToShow(near: nil) }
        save(front: wasFront)
    }

    private func privateDataStore() -> WKWebsiteDataStore {
        if let privateStore { return privateStore }
        let store = WKWebsiteDataStore.nonPersistent()
        privateStore = store
        return store
    }

    private func dropPrivateStore() {
        guard let store = privateStore else { return }
        privateStore = nil
        // Non-persistent already; emptied too, in case a web view lingers a moment.
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
    }

    /// The ordinary page to show when private ones are gone.
    private func ordinaryToShow(near index: Int?) -> BrowserTab.ID {
        if let lastOrdinaryID, tabs.contains(where: { $0.id == lastOrdinaryID }) { return lastOrdinaryID }
        return tabs[min(index ?? 0, tabs.count - 1)].id
    }

    private func insertPrivate(_ tab: BrowserTab, select: Bool) {
        if !selected.isPrivate { lastOrdinaryID = selectedID }
        let after = privateTabs.firstIndex { $0.id == selectedID }.map { $0 + 1 } ?? privateTabs.count
        privateTabs.insert(tab, at: min(after, privateTabs.count))
        if select { selectedID = tab.id }
        save(front: select)
    }

    /// A new, empty page (the search screen), selected.
    @discardableResult
    func newTab(url: URL? = nil, title: String = "", select: Bool = true, group: UUID? = nil) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, title: title))
        if let group { tab.group = group }
        insert(tab, select: select)
        if url != nil { Task { await tab.start() } }
        return tab
    }

    // MARK: Closing with Undo, reopening and moving between pages

    /// The pages beside the one in front: private ones when it's private.
    /// Pages that belong together are beside each other.
    var siblings: [BrowserTab] { PageGroup.of(selected.isPrivate ? privateTabs : tabs).flatMap(\.tabs) }

    /// The page `offset` places along from the one in front.
    func neighbour(_ offset: Int) -> BrowserTab? {
        guard let index = siblings.firstIndex(where: { $0.id == selectedID }), siblings.indices.contains(index + offset) else { return nil }
        return siblings[index + offset]
    }

    /// Closes pages you chose to close, with a toast whose Undo puts them back as
    /// they were, still loaded. A private page just goes: nothing of it is kept.
    func closeWithUndo(_ closing: [BrowserTab], toast: LimaToast = .shared) {
        for tab in closing where tab.isPrivate { close(tab) }
        let front = selectedID
        let before = closed
        let gone = putAway(closing.filter { !$0.isPrivate }.map(\.id))
        let pages = gone.filter { $0.0.hasPage }
        guard !pages.isEmpty else { return }
        for (tab, _) in pages.reversed() {
            guard let url = tab.url else { continue }
            closed = ClosedPage.adding(ClosedPage(url: url.absoluteString, title: tab.syncTitle, at: LocalFiles.now(), group: tab.group), to: closed)
        }
        saveClosed()
        toast.show(pages.count == 1 ? "Page closed" : "\(pages.count) pages closed",
                   detail: pages.count == 1 ? pages[0].0.displayTitle : nil) { [weak self] in
            guard let self else { return }
            self.putBack(gone)
            if let front, self.tabs.contains(where: { $0.id == front }) { self.selectedID = front; self.save(front: true) }
            self.closed = before
            self.saveClosed()
        }
    }

    /// Opens a page you closed again, in front.
    func reopenClosed(_ page: ClosedPage) {
        guard let url = URL(string: page.url) else { return }
        closed.removeAll { $0.id == page.id }
        saveClosed()
        select(reopen(url, title: page.title, used: LocalFiles.now(), group: page.group))
    }

    func forgetClosed() {
        closed = []
        saveClosed()
    }

    private func saveClosed() {
        guard persists, let data = try? JSONEncoder().encode(closed) else { return }
        defaults.set(data, forKey: Self.closedKey)
    }

    /// A page open on one of your Macs, here and in front: the page that has it
    /// already, else the empty page in front, else one of its own. Never a private one.
    @discardableResult
    func openFromMac(_ url: URL) -> BrowserTab {
        if let key = PhoneTabs.pageKey(url), let open = tabs.first(where: { PhoneTabs.pageKey($0.url) == key }) {
            select(open)
            return open
        }
        if let front = frontPage, !front.hasPage {
            front.load(url)
            save(front: true)
            return front
        }
        // Its title on the Mac, until it has loaded here.
        return newTab(url: url, title: MacPages.pages(PhoneTabs.shared.macs).first { $0.url == url.absoluteString }?.title ?? "")
    }

    /// A link from another app (Lima as your default browser): straight to the
    /// address, in front. The empty search page in front takes it; otherwise it
    /// gets a page of its own, ordinary or private.
    @discardableResult
    func openFromAnotherApp(_ url: URL, privately: Bool) -> BrowserTab {
        visits += 1
        let front = selected
        if front.isPrivate == privately, !front.hasPage {
            front.load(url)
            save(front: true)
            return front
        }
        return privately ? newPrivateTab(url: url) : newTab(url: url)
    }

    /// Settings' Block Ads and Trackers, on the pages already open: the lists
    /// leave or join their web views at once, and each page reloads to show it.
    func setBlocking(_ on: Bool) async {
        for tab in tabs + privateTabs {
            guard let view = tab.webView else { continue }
            let controller = view.configuration.userContentController
            if on { await ContentBlocker.shared.add(to: controller) } else { controller.removeAllContentRuleLists() }
            if view.url != nil { view.reload() }
        }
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
        if !tabs.contains(where: { $0.id == selectedID }), !privateTabs.contains(where: { $0.id == selectedID }) { selectedID = tabs[0].id }
        save()
    }

    /// A put-away page opened again: at the end, unloaded, behind the one in front.
    @discardableResult
    func reopen(_ url: URL, title: String, used: Double, group: UUID? = nil) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, title: title, used: used))
        if let group { tab.group = group }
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
        if tab.isPrivate { closePrivate(tab); return }
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tab.webView?.stopLoading()
        tabs.remove(at: index)
        if tabs.isEmpty { tabs = [wire(BrowserTab(url: nil))] }
        let wasFront = selectedID == tab.id
        if wasFront { selectedID = tabs[min(index, tabs.count - 1)].id }
        save(front: wasFront)
    }

    /// Closes every ordinary page (private ones have their own Close All).
    func closeAll() {
        tabs = [wire(BrowserTab(url: nil))]
        lastOrdinaryID = nil
        if !selected.isPrivate || privateTabs.isEmpty { selectedID = tabs[0].id }
        save(front: true)
    }

    func select(_ tab: BrowserTab) {
        // One closed a moment ago can't come to front.
        guard (tabs + privateTabs).contains(where: { $0.id == tab.id }) else { return }
        if tab.isPrivate, !selected.isPrivate { lastOrdinaryID = selectedID }
        visits += 1
        selectedID = tab.id
        save(front: true)
    }

    private func closePrivate(_ tab: BrowserTab) {
        guard let index = privateTabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tab.webView?.stopLoading()
        privateTabs.remove(at: index)
        let wasFront = selectedID == tab.id
        if privateTabs.isEmpty {
            dropPrivateStore()
            if wasFront { selectedID = ordinaryToShow(near: nil) }
        } else if wasFront {
            selectedID = privateTabs[min(index, privateTabs.count - 1)].id
        }
        save(front: wasFront)
    }

    // MARK: Your Macs' changes to the phone's container (PhoneTabs)

    /// A page a Mac opened in its iPhone container: at the end, unloaded, behind.
    @discardableResult
    func syncOpen(_ url: URL, title: String) -> BrowserTab {
        let tab = wire(BrowserTab(url: url, title: title))
        tab.follow(url, title: title)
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
        let isPrivate = tab.isPrivate
        tab.openInNewTab = { [weak self, weak tab] request, config in
            guard let self else { return nil }
            // A page opened from another belongs with it.
            let group = tab?.group ?? UUID()
            if let config {
                // WebKit's own new window (a target=_blank link or window.open): it
                // must get a web view made from the configuration it gave (a
                // private page's has the private store, so its child is private too).
                let view = WebViews.child(of: config)
                let child = self.wire(BrowserTab(child: view, isPrivate: isPrivate))
                child.group = group
                if isPrivate { self.insertPrivate(child, select: true) } else { self.insert(child, select: true) }
                return view
            }
            // "Open in New Page" from a link's menu: behind this one, as in Safari.
            guard let url = request?.url else { return nil }
            if isPrivate {
                let next = self.wire(BrowserTab(url: url, privateStore: self.privateDataStore()))
                next.group = group
                self.insertPrivate(next, select: false)
                Task { await next.start() }
            } else {
                self.newTab(url: url, select: false, group: group)
            }
            return nil
        }
        tab.onClose = { [weak self, weak tab] in
            guard let self, let tab else { return }
            self.close(tab)
        }
        // A private page's addresses and titles are never saved or sent.
        tab.onChange = isPrivate ? nil : { [weak self, weak tab] in self?.save(front: tab?.id == self?.selectedID) }
        return tab
    }

    private func save(front: Bool = false, notify: Bool = true) {
        if persists {
            let kept = tabs.filter { $0.url != nil }
            defaults.set(kept.compactMap { $0.url?.absoluteString }, forKey: Self.savedKey)
            defaults.set(kept.map(\.syncTitle), forKey: Self.titlesKey)
            defaults.set(kept.map(\.lastUsed), forKey: Self.usedKey)
            defaults.set(kept.map(\.group.uuidString), forKey: Self.groupsKey)
            // With a private page in front, the ordinary one before it is kept.
            let front = selected.isPrivate ? lastOrdinaryID : selectedID
            let selectedWithURL = kept.firstIndex { $0.id == front } ?? 0
            defaults.set(selectedWithURL, forKey: Self.selectedKey)
        }
        if front { selected.used() }
        if notify { onTabsChanged?(front) }
    }
}
