import Foundation
import Testing
@testable import Lima

/// Settings on the phone and Lima as the default browser: the search engine, the
/// settings file from older versions, and links from other apps.
@MainActor
struct SettingsAndDefaultBrowserTests {
    private func freshDefaults() -> UserDefaults {
        let name = "lima.settings-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    private func routerFile() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("settings-\(UUID().uuidString).json")
    }

    @Test(arguments: [
        (SearchEngine.google, "https://www.google.com/search?q=c%2B%2B%20tips"),
        (.duckDuckGo, "https://duckduckgo.com/?q=c%2B%2B%20tips"),
        (.bing, "https://www.bing.com/search?q=c%2B%2B%20tips"),
        (.ecosia, "https://www.ecosia.org/search?q=c%2B%2B%20tips"),
        (.brave, "https://search.brave.com/search?q=c%2B%2B%20tips"),
    ])
    func searchesGoToTheChosenEngine(engine: SearchEngine, expected: String) {
        #expect(AddressInput.destination(for: "c++ tips", engine: engine)?.absoluteString == expected)
        #expect(AddressInput.destination(for: "lima.dev", engine: engine)?.absoluteString == "https://lima.dev", "an address still opens directly")
    }

    @Test func anOlderSettingsFileKeepsItsPageAndGetsTheDefaults() throws {
        let file = routerFile()
        try Data(#"{"startPage":"cookbook"}"#.utf8).write(to: file)
        let settings = AppSettings.load(from: file)
        #expect(settings.startPage == .cookbook)
        #expect(settings.searchEngine == .google && settings.blockAds && settings.skipSponsors && settings.playInCar)
        #expect(settings.linksOpenIn == .newPage)
        #expect(settings.appearance == .system && settings.cleanUpAfter == .twoDays)
    }

    @Test func changedSettingsAreKeptForTheNextLaunch() {
        let file = routerFile()
        let router = AppRouter(file: file)
        router.update {
            $0.searchEngine = .duckDuckGo
            $0.blockAds = false
            $0.linksOpenIn = .privatePage
            $0.skipSponsors = false
            $0.playInCar = false
            $0.appearance = .dark
            $0.cleanUpAfter = .week
        }
        let again = AppRouter(file: file).settings
        #expect(again.searchEngine == .duckDuckGo && !again.blockAds && !again.skipSponsors && !again.playInCar)
        #expect(again.linksOpenIn == .privatePage)
        #expect(again.appearance == .dark && again.cleanUpAfter == .week)
    }

    @Test func aLinkFromAnotherAppOpensInSearchStraightToItsAddress() {
        let router = AppRouter(file: routerFile())
        let browser = Browser(defaults: freshDefaults())
        router.page = .notebook
        let link = URL(string: "https://example.org/article")!
        #expect(router.openWeb(link, in: browser))
        #expect(router.page == .search)
        #expect(browser.selected.url == link && !browser.selected.isPrivate)
        #expect(browser.tabs.count == 1, "the empty search page in front took it")

        // A second link gets a page of its own; the first stays.
        let other = URL(string: "https://example.org/other")!
        router.openWeb(other, in: browser)
        #expect(browser.tabs.map(\.url) == [link, other] && browser.selected.url == other)
    }

    @Test func linksCanOpenInPrivatePages() {
        let router = AppRouter(file: routerFile())
        router.update { $0.linksOpenIn = .privatePage }
        let browser = Browser(defaults: freshDefaults())
        let link = URL(string: "https://example.org/secret")!
        router.openWeb(link, in: browser)
        #expect(browser.selected.isPrivate && browser.selected.url == link)
        #expect(!browser.tabs.contains { $0.url == link }, "never among the pages your Macs see")
    }

    @Test(arguments: ["lima://note/new", "mailto:someone@example.org", "https:///nohost", "file:///etc/hosts"])
    func onlyWebAddressesOpenAsPages(text: String) throws {
        let router = AppRouter(file: routerFile())
        let browser = Browser(defaults: freshDefaults())
        #expect(!router.openWeb(try #require(URL(string: text)), in: browser))
        #expect(!browser.selected.hasPage)
    }
}
