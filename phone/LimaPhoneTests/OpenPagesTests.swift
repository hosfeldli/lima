import Foundation
import Testing
@testable import Lima

/// The pages: closing with Undo, reopening, moving between them, which belong together, and search.
@MainActor
struct OpenPagesTests {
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

    @Test func linksStayWithThePageTheyCameFromAndAfterARelaunch() {
        let kept = defaults()
        let browser = browser(["a", "b"], defaults: kept)
        // "Open in New Page" from a, then from the page that made.
        _ = browser.tabs[0].openInNewTab?(URLRequest(url: URL(string: "https://example.org/a1")!), nil)
        let first = browser.tabs.first { $0.url?.lastPathComponent == "a1" }!
        _ = first.openInNewTab?(URLRequest(url: URL(string: "https://example.org/a2")!), nil)
        func groups(_ browser: Browser) -> [Set<String>] { PageGroup.of(browser.tabs).map { Set($0.tabs.map { $0.url!.lastPathComponent }) } }
        #expect(groups(browser) == [["a", "a1", "a2"], ["b"]])
        #expect(groups(Browser(defaults: kept)) == [["a", "a1", "a2"], ["b"]])

        // Closed and opened again, it goes back among them.
        browser.closeWithUndo([first], toast: LimaToast())
        browser.reopenClosed(browser.closed[0])
        #expect(groups(browser) == [["a", "a1", "a2"], ["b"]])
    }

    @Test func theGroupInFrontIsLastAndTheOneBeforeItNext() {
        let kept = defaults()
        kept.set([30.0, 10.0, 20.0], forKey: "browse.used")
        let browser = browser(["a", "b", "c"], defaults: kept)
        let order = PageGroup.byUse(browser.tabs, front: browser.tabs[1].id).map { $0.tabs[0].url!.lastPathComponent }
        #expect(order == ["c", "a", "b"])
    }

    @Test func neighboursStayAmongTheirOwnKind() {
        let browser = browser(["a", "b", "c"], defaults: defaults())
        browser.select(browser.tabs[1])
        #expect(browser.neighbour(-1)?.id == browser.tabs[0].id && browser.neighbour(1)?.id == browser.tabs[2].id)
        browser.newPrivateTab()
        #expect(browser.neighbour(-1) == nil && browser.neighbour(1) == nil)
    }

    @Test func aPageClosedAMomentAgoCannotComeToFront() {
        let browser = browser(["a", "b"], defaults: defaults())
        let gone = browser.tabs[1]
        browser.close(gone)
        browser.select(gone)
        #expect(browser.selectedID == browser.tabs[0].id)
    }

    @Test func aMacsPageOpensOnceAndNeverInAPrivatePage() {
        let browser = browser(["a"], defaults: defaults())
        let url = URL(string: "https://example.com/mac")!
        browser.newPrivateTab()
        let opened = browser.openFromMac(url)
        #expect(!opened.isPrivate && browser.selectedID == opened.id && browser.tabs.count == 2)
        browser.select(browser.tabs[0])
        #expect(browser.openFromMac(url).id == opened.id && browser.tabs.count == 2)
    }

    @Test func aSlidePicksTheRowAtTheFingersHeight() {
        let slide = PageSlide()
        let page = UUID(), scrolledAway = UUID()
        slide.list = CGRect(x: 0, y: 100, width: 300, height: 200)
        slide.rows = [.page(page): CGRect(x: 0, y: 240, width: 300, height: 50), .page(scrolledAway): CGRect(x: 0, y: 40, width: 300, height: 50),
                      .newPage: CGRect(x: 0, y: 310, width: 200, height: 44)]
        slide.move(to: CGPoint(x: 390, y: 250))
        #expect(slide.aim == .page(page))
        slide.move(to: CGPoint(x: 10, y: 60))
        #expect(slide.aim == nil, "a row scrolled out of sight can't be chosen")
        slide.move(to: CGPoint(x: 10, y: 320))
        #expect(slide.end() == .newPage && slide.aim == nil)
    }

    @Test func searchMatchesEveryWordInTitleOrAddress() {
        #expect(PagesPanel.matches("lima github", title: "Lima", address: "https://github.com/x"))
        #expect(!PagesPanel.matches("lima gitlab", title: "Lima", address: "https://github.com/x"))
    }

    @Test func closedPagesAreListedOnceAndOnlyWebPages() {
        let page = ClosedPage(url: "https://example.org", title: "", at: 1)
        #expect(ClosedPage.adding(page, to: [page]).count == 1)
        #expect(ClosedPage.adding(ClosedPage(url: "about:blank", title: "", at: 1), to: []).isEmpty)
    }
}
