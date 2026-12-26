import Foundation
import Observation

/// Clean Up for the iPhone's pages, as Cleanup on the Mac: pages not opened in
/// two days are put away, with one toast and Undo. Nothing is deleted: each
/// put-away page is kept in Put Away (Application Support/Lima/Pages/put-away.json)
/// until you open it again or clear it. Putting a page away closes it, so it
/// leaves the iPhone container on your Macs too; opening it again brings it back.
@Observable
@MainActor
final class PutAwayPages {
    static let shared = PutAwayPages(file: LocalFiles.root.appendingPathComponent("Pages/put-away.json"), browser: .shared)

    /// Pages not in front for this long are put away.
    static let after: Double = 2 * 86_400_000
    static let limit = 500

    struct Page: Codable, Identifiable, Equatable {
        var id = UUID()
        var url: String
        var title: String
        /// When it was last in front.
        var used: Double
        /// When it was put away.
        var at: Double
        var site: String { MacPages.site(url) }
    }

    /// One open page, as Clean Up looks at it.
    struct Candidate {
        var id: UUID
        var url: URL?
        var used: Double
        var inCall = false
    }

    private(set) var pages: [Page]
    /// Settings' Put Pages Away After.
    private var age: AppSettings.CleanUpAge { AppRouter.shared.settings.cleanUpAfter }
    @ObservationIgnored let file: URL
    @ObservationIgnored let browser: Browser

    init(file: URL, browser: Browser) {
        self.file = file
        self.browser = browser
        pages = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([Page].self, from: $0) } ?? []
    }

    /// Which pages Clean Up puts away: web pages not in front for two days (or as Settings says),
    /// never the one showing and never one in a call.
    static func stale(_ tabs: [Candidate], selected: UUID?, now: Double, after: Double = after) -> [UUID] {
        tabs.filter { tab in
            guard tab.id != selected, !tab.inCall, let url = tab.url, url.scheme == "http" || url.scheme == "https" else { return false }
            return now - tab.used >= after
        }.map(\.id)
    }

    /// How many pages Clean Up would put away now.
    func staleCount(now: Double = LocalFiles.now()) -> Int { staleIDs(now: now).count }

    func staleIDs(now: Double = LocalFiles.now()) -> [UUID] {
        Self.stale(browser.tabs.map { Candidate(id: $0.id, url: $0.url, used: $0.lastUsed, inCall: $0.inCall) },
                   selected: browser.selectedID, now: now, after: age.milliseconds)
    }

    /// Puts the stale pages away and says so, with Undo. Returns how many.
    @discardableResult
    func cleanUp(now: Double = LocalFiles.now(), toast: LimaToast = .shared) -> Int {
        let ids = staleIDs(now: now)
        guard !ids.isEmpty else {
            toast.show("Nothing to put away", detail: "Every page here was opened in the last \(age.title.lowercased()).")
            return 0
        }
        let gone = browser.putAway(ids)
        let added = gone.compactMap { tab, _ in
            tab.url.map { Page(url: $0.absoluteString, title: tab.syncTitle, used: tab.lastUsed, at: now) }
        }
        pages = Array((added + pages).prefix(Self.limit))
        save()
        let addedIDs = Set(added.map(\.id))
        toast.show(gone.count == 1 ? "1 page put away" : "\(gone.count) pages put away", detail: "Not opened in \(age.title.lowercased()). They're in Put Away.") { [weak self] in
            guard let self else { return }
            self.pages.removeAll { addedIDs.contains($0.id) }
            self.save()
            self.browser.putBack(gone)
        }
        return gone.count
    }

    /// Opens a put-away page again, behind the one in front.
    @discardableResult
    func restore(_ page: Page) -> BrowserTab? {
        guard let url = URL(string: page.url) else { return nil }
        pages.removeAll { $0.id == page.id }
        save()
        return browser.reopen(url, title: page.title, used: LocalFiles.now())
    }

    func restoreAll() {
        for page in pages.reversed() { restore(page) }
    }

    func forget(_ page: Page) {
        pages.removeAll { $0.id == page.id }
        save()
    }

    func forgetAll() {
        pages = []
        save()
    }

    private func save() {
        try? LocalFiles.write(try JSONEncoder().encode(pages), to: file)
    }
}
