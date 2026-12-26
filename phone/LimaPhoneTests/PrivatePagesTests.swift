import CryptoKit
import Foundation
import LimaRelay
import Testing
import WebKit
@testable import Lima

/// Private pages in Search and browse: kept apart from the ordinary ones, never
/// saved or restored, never on your Macs, in a store that lives in memory only.
@MainActor
struct PrivatePagesTests {
    private func freshDefaults() -> UserDefaults {
        let name = "lima.private-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func privatePagesAreNeverSavedAndARelaunchStartsWithoutThem() throws {
        let defaults = freshDefaults()
        let browser = Browser(defaults: defaults)
        browser.newTab(url: URL(string: "https://example.org/kept")!, select: true)
        let ordinary = browser.selected
        let secret = browser.newPrivateTab(url: URL(string: "https://example.org/secret")!)
        #expect(secret.isPrivate && browser.selected.id == secret.id)
        #expect(browser.privateTabs.map(\.id) == [secret.id])
        #expect(!browser.tabs.contains { $0.id == secret.id }, "private pages aren't among the ordinary ones")
        #expect(browser.frontPage == nil, "nothing ordinary is in front while a private page is")

        let saved = defaults.stringArray(forKey: "browse.pages") ?? []
        #expect(saved == ["https://example.org/kept"])
        #expect(!(defaults.stringArray(forKey: "browse.titles") ?? []).joined().contains("secret"))
        #expect(!defaults.dictionaryRepresentation().description.contains("secret"), "no private address anywhere in the saved settings")

        // A relaunch: the ordinary page, in front, and no private ones.
        let again = Browser(defaults: defaults)
        #expect(again.privateTabs.isEmpty)
        #expect(again.tabs.compactMap { $0.url?.absoluteString } == ["https://example.org/kept"])
        #expect(again.selected.url == ordinary.url)
    }

    @Test func closingTheLastPrivatePageGoesBackToTheOrdinaryOneAndDropsTheStore() async throws {
        let browser = Browser(restore: false)
        browser.newTab(url: URL(string: "https://example.org/ordinary")!, select: true)
        let ordinary = browser.selected
        let first = browser.newPrivateTab()
        let second = browser.newPrivateTab()
        #expect(browser.privateTabs.count == 2)
        let store = try #require(browser.privateStore)
        browser.close(second)
        #expect(browser.selected.id == first.id, "another private page comes to front")
        #expect(browser.privateStore === store, "private pages share one store while any is open")
        browser.close(first)
        #expect(browser.privateTabs.isEmpty && browser.privateStore == nil, "the store goes with the last private page")
        #expect(browser.selected.id == ordinary.id)

        // Close All for private pages leaves the ordinary ones.
        browser.newPrivateTab()
        browser.newPrivateTab()
        browser.closeAllPrivate()
        #expect(browser.privateTabs.isEmpty && browser.privateStore == nil)
        #expect(browser.tabs.map(\.id).contains(ordinary.id) && browser.selected.id == ordinary.id)
    }

    @Test func privatePagesUseANonPersistentStoreWithoutLivePages() async throws {
        let browser = Browser(restore: false)
        let ordinary = browser.selected
        let one = browser.newPrivateTab()
        let two = browser.newPrivateTab()
        await one.start()
        await two.start()
        await ordinary.start()
        let oneStore = try #require(one.webView?.configuration.websiteDataStore)
        #expect(!oneStore.isPersistent, "a private page's cookies and sign-ins live in memory only")
        #expect(oneStore === browser.privateStore && two.webView?.configuration.websiteDataStore === oneStore)
        #expect(ordinary.webView?.configuration.websiteDataStore.isPersistent == true)
        // Ad blocking (content rules) is in; live pages' script isn't.
        let privateScripts = one.webView?.configuration.userContentController.userScripts.map(\.source) ?? []
        let ordinaryScripts = ordinary.webView?.configuration.userContentController.userScripts.map(\.source) ?? []
        #expect(privateScripts.count < ordinaryScripts.count, "live pages' script is only in ordinary pages")

        // Once every private page is closed, the next one gets a new, empty store.
        browser.closeAllPrivate()
        let next = browser.newPrivateTab()
        await next.start()
        #expect(next.webView?.configuration.websiteDataStore !== oneStore)
        #expect(next.webView?.configuration.websiteDataStore.isPersistent == false)
    }

    @Test func yourMacsSeeOnlyTheOrdinaryPages() async throws {
        let (relay, folder) = try await SyncTests.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(PhoneTabsTests.code)
        let browser = Browser(restore: false)
        browser.newTab(url: URL(string: "https://example.org/one")!, select: true)
        let tabs = PhoneTabs(sync: sync, file: folder.appendingPathComponent("tabs.json"))
        tabs.attach(browser, catchUp: false)
        tabs.setVisible(true)
        browser.newPrivateTab(url: URL(string: "https://example.org/secret")!)
        await tabs.publishTree(force: true)
        await tabs.publishPresence()

        let credentials = try RelayCredentials(code: PhoneTabsTests.code)
        let key = try PhoneTabs.recordsKey(PhoneTabsTests.code)
        let read = try await relay.read(credentials, channel: credentials.channel("records"), after: [:])
        let stream = try #require(read.streams.first { $0.device == credentials.handle(sync.device + ".tabs") })
        for frame in PhoneTabs.unframe(stream.frames) {
            let record = try JSON.parse(ChaChaPoly.open(ChaChaPoly.SealedBox(combined: frame), using: key))
            #expect(!record.text.contains("secret"), "a private page never reaches the container")
        }
        let last = try JSON.parse(ChaChaPoly.open(ChaChaPoly.SealedBox(combined: PhoneTabs.unframe(stream.frames).last!), using: key))
        #expect(last["v"]["items"].items.map(\.["url"].textValue) == ["https://example.org/one"])

        // The tabs state lists the ordinary page, not in front: the private one is.
        let states = try await relay.states(credentials, channel: credentials.channel("tabs"))
        let mine = try JSON.parse(#require(states.first { $0.device == sync.handle }.flatMap { RelayLive.open($0.data, credentials) }))
        #expect(!mine.text.contains("secret"))
        #expect(mine["tabs"].items.map(\.["url"].textValue) == ["https://example.org/one"])
        #expect(mine["tabs"].items.allSatisfy { $0["selected"] != true }, "a private page in front claims nothing on your Macs")
        // Search's Macs' pages leave out only the phone's ordinary pages.
        #expect(!SearchModel.macTabs().description.contains("secret"))
    }
}
