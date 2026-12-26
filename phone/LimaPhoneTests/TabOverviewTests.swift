import Foundation
import Testing
@testable import Lima

/// The pages: closing with Undo, reopening, moving between them, their order and search.
@MainActor
struct TabOverviewTests {
    private func defaults() -> UserDefaults {
        let name = "lima.overview-tests.\(UUID().uuidString)"
        let made = UserDefaults(suiteName: name)!
        made.removePersistentDomain(forName: name)
        return made
    }

    private func browser(_ names: [String], defaults: UserDefaults) -> Browser {
        defaults.set(names.map { "https://example.org/\($0)" }, forKey: "browse.pages")
        return Browser(defaults: defaults)
    }

    private func paths(_ browser: Browser) -> [String] { browser.tabs.map { $0.url?.lastPathComponent ?? "" } }

    @Test func undoPutsClosedPagesBackInPlaceAndInFront() {
        let browser = browser(["a", "b", "c"], defaults: defaults())
        browser.select(browser.tabs[1])
        let front = browser.selectedID
        let toast = LimaToast()
        browser.closeWithUndo([browser.tabs[1]], toast: toast)
        #expect(paths(browser) == ["a", "c"] && browser.closed.map(\.url) == ["https://example.org/b"])
        toast.performUndo()
        #expect(paths(browser) == ["a", "b", "c"] && browser.selectedID == front && browser.closed.isEmpty)

        browser.closeWithUndo(browser.tabs, toast: toast)
        #expect(browser.tabs.count == 1 && !browser.tabs[0].hasPage)
        toast.performUndo()
        #expect(paths(browser) == ["a", "b", "c"] && browser.selectedID == front)
    }

    @Test func aClosedPageIsKeptForTheNextLaunchAndOpensInFront() {
        let kept = defaults()
        let first = browser(["a", "b"], defaults: kept)
        first.closeWithUndo([first.tabs[0]], toast: LimaToast())
        let again = Browser(defaults: kept)
        #expect(again.closed.count == 1)
        again.reopenClosed(again.closed[0])
        #expect(again.selected.url?.lastPathComponent == "a" && again.closed.isEmpty)
    }

    @Test func aPrivatePageLeavesNothingBehind() {
        let kept = defaults()
        let browser = browser(["a"], defaults: kept)
        let toast = LimaToast()
        browser.closeWithUndo([browser.newPrivateTab(url: URL(string: "https://example.org/secret")!)], toast: toast)
        #expect(browser.privateTabs.isEmpty && browser.closed.isEmpty && toast.current == nil)
        #expect(kept.data(forKey: "browse.closed") == nil)
    }

    @Test func pagesMoveAndNeighboursStayAmongTheirOwnKind() {
        let browser = browser(["a", "b", "c"], defaults: defaults())
        browser.move(browser.tabs[0].id, to: browser.tabs[2].id)
        #expect(paths(browser) == ["b", "c", "a"])
        browser.select(browser.tabs[1])
        #expect(browser.neighbour(-1)?.id == browser.tabs[0].id && browser.neighbour(1)?.id == browser.tabs[2].id)
        let secret = browser.newPrivateTab()
        #expect(browser.neighbour(-1) == nil && browser.neighbour(1) == nil)
        browser.move(secret.id, to: browser.tabs[0].id)
        #expect(paths(browser) == ["b", "c", "a"])
    }

    @Test func searchMatchesEveryWordInTitleOrAddress() {
        #expect(TabOverview.matches("lima github", title: "Lima", address: "https://github.com/x"))
        #expect(!TabOverview.matches("lima gitlab", title: "Lima", address: "https://github.com/x"))
    }

    @Test func closedPagesAreListedOnceAndOnlyWebPages() {
        let page = ClosedPage(url: "https://example.org", title: "", at: 1)
        #expect(ClosedPage.adding(page, to: [page]).count == 1)
        #expect(ClosedPage.adding(ClosedPage(url: "about:blank", title: "", at: 1), to: []).isEmpty)
    }
}
