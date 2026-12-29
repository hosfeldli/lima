import CryptoKit
import Foundation
import LimaRelay
import Testing
import UIKit
@testable import Lima

private func temporaryFolder() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("lima-features-\(UUID().uuidString)", isDirectory: true)
}

/// A Mac's tabs state as LimaTabHandoff puts it (with `device` and `connected`, as PhoneTabs reads it).
private func mac(_ device: String, name: String, at: Double, active: Bool = false, connected: Bool = true,
                 front: (url: String, title: String, since: Double)?, others: [String] = []) -> JSON {
    var tabs: [JSON] = []
    if let front {
        tabs.append(["key": .string(front.url), "url": .string(front.url), "title": .string(front.title), "selected": true,
                     "used": .number(front.since), "since": .number(front.since), "took": 0, "viewing": false])
    }
    for (index, url) in others.enumerated() {
        tabs.append(["key": .string(url), "url": .string(url), "title": .string("Page \(index)"), "selected": false,
                     "used": .number(at - Double(index + 1) * 1000), "since": 0, "took": 0, "viewing": false])
    }
    return ["device": .string(device), "name": .string(name), "tabs": .array(tabs), "at": .number(at), "active": .bool(active), "connected": .bool(connected)]
}

/// Search: your own things above the web, grouped like ⌘K.
@MainActor
struct SearchGroupsTests {
    @Test func notesRecipesAndYourMacsPagesComeBackInTheirOwnGroups() async throws {
        let now = LocalFiles.now()
        let request: JSON = [
            "query": "cast iron", "now": .number(now), "lessons": [],
            "notes": [["id": "n1", "title": "Cast iron care", "text": "Season after washing.", "modifiedAt": .number(now)],
                      ["id": "n2", "title": "Groceries", "text": "eggs", "modifiedAt": .number(now)]],
            "recipes": [],
            "tabs": [
                ["device": "m1", "mac": "MacBook Air", "key": "https://www.seriouseats.com/cast-iron", "url": "https://www.seriouseats.com/cast-iron",
                 "title": "Cast iron skillet care", "used": .number(now - 60_000)],
                // The same page open on a second Mac is one row.
                ["device": "m2", "mac": "Studio", "key": "https://www.seriouseats.com/cast-iron", "url": "https://www.seriouseats.com/cast-iron",
                 "title": "Cast iron skillet care", "used": .number(now - 120_000)],
                ["device": "m1", "mac": "MacBook Air", "key": "https://example.org/weather", "url": "https://example.org/weather", "title": "Weather", "used": .number(now)],
            ],
        ]
        let result = try await ModuleHost.shared.call("phone-search.js", "rank", [request])
        #expect(result["notes"].items.map(\.["id"].textValue) == ["n1"])
        let pages = result["pages"].items
        #expect(pages.count == 1, "\(pages)")
        #expect(pages.first?["url"] == "https://www.seriouseats.com/cast-iron")
        #expect(pages.first?["kind"] == "tab" && pages.first?["teachable"] == false)
        #expect(pages.first?["mac"] == "MacBook Air")
    }

    @Test func eachMacListsItsOwnPagesWithTheFrontOneFirst() {
        let states: [JSON] = [
            ["device": "b", "name": "Studio", "at": 5, "connected": true, "tabs": [
                ["key": "1", "url": "https://example.com/1", "title": "One", "used": 9],
                ["key": "2", "url": "https://example.com/2", "title": "Two", "used": 3, "selected": true]]],
            ["device": "a", "name": "Air", "at": 2, "tabs": []],
            ["device": "c", "name": "Phone", "phone": true, "tabs": []],
        ]
        let macs = MacPages.macs(states)
        #expect(macs.map(\.name) == ["Air", "Studio"])
        #expect(macs[0].pages.isEmpty && !macs[0].connected && macs[1].connected)
        #expect(macs[1].pages.map(\.title) == ["Two", "One"])
        #expect(macs[1].pages.map(\.front) == [true, false])
    }

    @Test func theMacsPagesLeaveOutPhonesAndThePhonesOwnPages() {
        let now = LocalFiles.now()
        var phone = mac("p1", name: "iPhone", at: now, front: ("https://example.org/on-phone", "Phone", now))
        phone["phone"] = true
        let macs = [mac("m1", name: "Studio", at: now, front: ("https://example.org/a", "A", now), others: ["https://example.org/mine", "about:blank"]), phone]
        let pages = MacPages.pages(macs, excluding: ["https://example.org/mine"])
        #expect(pages.map(\.url) == ["https://example.org/a"])
        #expect(pages.first?.name == "Studio" && pages.first?.site == "example.org")
    }
}

/// Continue from your Mac: one card, fresh, from the right Mac, gone once opened.
@MainActor
struct ContinueFromMacTests {
    let now = LocalFiles.now()

    @Test func aPageInFrontAMinuteAgoIsTheCard() throws {
        let macs = [mac("m1", name: "MacBook Air", at: now - 60_000, front: ("https://www.seriouseats.com/cast-iron", "Cast iron care", now - 300_000))]
        let card = try #require(MacPages.continueCard(macs, now: now))
        #expect(card.name == "MacBook Air" && card.title == "Cast iron care" && card.site == "seriouseats.com")
        #expect(card.url == "https://www.seriouseats.com/cast-iron" && !card.now)
        #expect(card.expires == now - 60_000 + MacPages.freshFor)
    }

    @Test func aPageOlderThanTenMinutesIsntOfferedUnlessThatMacIsInUseNow() {
        let stale = mac("m1", name: "Studio", at: now - 11 * 60_000, front: ("https://example.org/old", "Old", now - 3_600_000))
        #expect(MacPages.continueCard([stale], now: now) == nil)
        // Lima is the app in front on a connected Mac: it's in use now, however long ago it last changed.
        let inUse = mac("m1", name: "Studio", at: now - 30 * 60_000, active: true, front: ("https://example.org/reading", "Reading", now - 3_600_000))
        #expect(MacPages.continueCard([inUse], now: now)?.now == true)
        // In front but disconnected (asleep): the time it last spoke counts.
        let asleep = mac("m1", name: "Studio", at: now - 30 * 60_000, active: true, connected: false, front: ("https://example.org/reading", "Reading", now - 3_600_000))
        #expect(MacPages.continueCard([asleep], now: now) == nil)
    }

    @Test func ofTwoMacsTheOneUsedLastWinsAndTheSamePageIsOneCard() throws {
        let home = mac("m1", name: "Studio", at: now - 50 * 60_000, active: true, front: ("https://example.org/left-open", "Left open", now - 7_200_000))
        let laptop = mac("m2", name: "MacBook Air", at: now - 90_000, front: ("https://example.org/just-read", "Just read", now - 400_000))
        #expect(try #require(MacPages.continueCard([home, laptop], now: now)).name == "MacBook Air")
        #expect(try #require(MacPages.continueCard([laptop, home], now: now)).name == "MacBook Air")
        let same = mac("m3", name: "Mini", at: now - 30_000, front: ("https://example.org/just-read", "Just read", now - 40_000))
        let card = try #require(MacPages.continueCard([laptop, same], now: now))
        #expect(card.name == "Mini", "one card for the page, from the Mac that had it last")
    }

    @Test func itHidesOnceOpenedOrWhenThePhoneShowsThatPage() throws {
        let macs = [mac("m1", name: "Studio", at: now - 60_000, front: ("https://example.org/page#part", "Page", now - 70_000))]
        let card = try #require(MacPages.continueCard(macs, now: now))
        #expect(card.key == "https://example.org/page", "a page's key has no fragment")
        #expect(MacPages.continueCard(macs, phoneFront: "https://example.org/page", now: now) == nil)
        #expect(MacPages.continueCard(macs, dismissed: [card.id], now: now) == nil)
        // The page coming to front on the Mac again is a new card.
        let again = [mac("m1", name: "Studio", at: now, front: ("https://example.org/page", "Page", now - 5_000))]
        #expect(MacPages.continueCard(again, dismissed: [card.id], now: now) != nil)
    }

    @Test func phonesAndPagesThatArentWebPagesAreLeftOut() {
        var phone = mac("p1", name: "iPhone", at: now, front: ("https://example.org/x", "X", now))
        phone["phone"] = true
        let lima = mac("m1", name: "Studio", at: now, front: ("about:lima?view=notes", "Notes", now))
        #expect(MacPages.continueCard([phone, lima], now: now) == nil)
    }

    @Test func theMacsScrollPositionIsReadAsSessionStoreKeepsIt() {
        #expect(MacPages.scroll("0,1840") == ["scroll": ["x": 0, "y": 1840]])
        #expect(MacPages.scroll("0,0") == nil && MacPages.scroll("nonsense") == nil && MacPages.scroll(nil) == nil)
    }

    @Test func openingTheCardLoadsTheExactPageAndHidesIt() async throws {
        let (relay, folder) = try await SyncTests.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(SyncTests.code)
        let browser = Browser(restore: false)
        let tabs = PhoneTabs(sync: sync, file: folder.appendingPathComponent("tabs.json"))
        tabs.attach(browser, catchUp: false)
        tabs.setVisible(true)
        // The Mac puts its tabs state, as LimaTabHandoff does through the runtime.
        let credentials = try RelayCredentials(code: SyncTests.code)
        let state: JSON = ["name": "MacBook Air", "at": .number(now - 30_000), "active": false, "tabs": [
            ["key": "https://example.org/article?id=7", "url": "https://example.org/article?id=7#comments", "title": "The article", "selected": true,
             "used": .number(now - 200_000), "since": .number(now - 200_000), "took": 0, "viewing": false]]]
        try await relay.putState(credentials, channel: credentials.channel("tabs"), device: credentials.handle("mac-1"),
                                 data: RelayLive.seal(state.data, credentials), ttl: 3600)
        await tabs.refreshOthers()
        let card = try #require(tabs.continueCard)
        #expect(card.name == "MacBook Air" && card.title == "The article")
        let tab = try #require(tabs.continueReading(card))
        #expect(tab.url?.absoluteString == "https://example.org/article?id=7#comments", "the exact page, fragment and all")
        #expect(browser.tabs.count == 1, "the empty search page took it, no second page")
        #expect(tabs.continueCard == nil, "hidden once opened")
        // Reading it again on the phone opens the same tab, not a new one.
        browser.newTab()
        #expect(tabs.continueReading(card)?.id == tab.id)
    }
}

/// Play Next: what you chose plays before YouTube's own Up Next.
@MainActor
struct PlayNextTests {
    let a = YouTubePlayer.Video(id: "aaaaaaaaaaa", title: "A")
    let b = YouTubePlayer.Video(id: "bbbbbbbbbbb", title: "B")
    let c = YouTubePlayer.Video(id: "ccccccccccc", title: "C")

    @Test func playNextGoesFirstAndPlayLastAfterTheOthers() {
        var queue = YouTubePlayer.PlayQueue()
        queue.playLast(a)
        queue.playLast(b)
        queue.playNext(c)
        #expect(queue.videos.map(\.id) == [c.id, a.id, b.id])
        // Choosing one again moves it, never twice.
        queue.playNext(b)
        #expect(queue.videos.map(\.id) == [b.id, c.id, a.id])
        #expect(queue.next()?.id == b.id)
        #expect(queue.next()?.id == c.id)
        queue.started(a.id)
        #expect(queue.next() == nil, "an empty queue plays YouTube's own next")
    }

    @Test func reorderingAndRemovingKeepTheRest() {
        var queue = YouTubePlayer.PlayQueue()
        for video in [a, b, c] { queue.playLast(video) }
        queue.move(from: [2], to: 0)
        #expect(queue.videos.map(\.id) == [c.id, a.id, b.id])
        queue.move(from: [0], to: 3)
        #expect(queue.videos.map(\.id) == [a.id, b.id, c.id])
        queue.remove(b.id)
        #expect(queue.videos.map(\.id) == [a.id, c.id])
    }

    @Test func carPlayShowsPlayNextAboveUpNext() {
        let up = [YouTubePlayer.Video(id: "ddddddddddd", title: "D"), a]
        let shelves = CarPlaySceneDelegate.shelves(queue: [a, b], upNext: up, watching: true, limit: 3)
        #expect(shelves.map(\.header) == ["Play Next", "Up Next"])
        #expect(shelves[0].videos.map(\.id) == [a.id, b.id])
        #expect(shelves[1].videos.map(\.id) == ["ddddddddddd"], "a chosen video isn't listed twice, and the car's limit holds")
        #expect(CarPlaySceneDelegate.shelves(queue: [], upNext: up, watching: false, limit: 12).map(\.header) == ["From YouTube"])
    }

    @Test func carPlaysLineUnderTheTitleNamesTheChannelFirst() throws {
        let video = try #require(YouTubePlayer.Video(["id": "wpnb9mJ83SU", "title": "Treasure", "channel": "Nintendo UK", "length": "8:01", "views": "15M views"]))
        #expect(video.detail == "Nintendo UK · 8:01 · 15M views")
    }

    @Test func theCarPlaysOnFromWhereTheLastVideoWas() {
        let video = YouTubePlayer.Video(id: "wpnb9mJ83SU", title: "Treasure")
        let link = { (position: Double, duration: Double) in
            YouTubePlayer.LastPlayed(video: video, position: position, duration: duration).link?.absoluteString
        }
        #expect(link(125.7, 600) == "https://m.youtube.com/watch?v=wpnb9mJ83SU&t=125s")
        #expect(link(2, 600) == "https://m.youtube.com/watch?v=wpnb9mJ83SU", "its first seconds play from the start")
        #expect(link(595, 600) == "https://m.youtube.com/watch?v=wpnb9mJ83SU", "nearly over: from the start, not its last seconds")
        #expect(link(90, 0) == "https://m.youtube.com/watch?v=wpnb9mJ83SU&t=90s", "a length not known yet")
    }
}

/// Clean Up for the iPhone's pages: two days unopened, one toast, Undo, nothing deleted.
@MainActor
struct PageCleanupTests {
    @Test func onlyWebPagesUnopenedForTwoDaysAreChosen() {
        let now = LocalFiles.now(), day = 86_400_000.0
        let ids = (0..<6).map { _ in UUID() }
        let tabs: [PutAwayPages.Candidate] = [
            .init(id: ids[0], url: URL(string: "https://example.org/old"), used: now - 3 * day),
            .init(id: ids[1], url: URL(string: "https://example.org/new"), used: now - day),
            .init(id: ids[2], url: URL(string: "https://example.org/showing"), used: now - 5 * day),
            .init(id: ids[3], url: URL(string: "https://example.org/call"), used: now - 5 * day, inCall: true),
            .init(id: ids[4], url: nil, used: now - 5 * day),
            .init(id: ids[5], url: URL(string: "https://example.org/edge"), used: now - 2 * day),
        ]
        #expect(PutAwayPages.stale(tabs, selected: ids[2], now: now) == [ids[0], ids[5]])
    }

    @Test func cleanUpPutsThemAwayWithOneToastAndUndoBringsThemBack() throws {
        let now = LocalFiles.now(), day = 86_400_000.0
        let browser = Browser(restore: false)
        let front = browser.selected
        front.load(URL(string: "https://example.org/today")!)
        browser.reopen(URL(string: "https://example.org/monday")!, title: "Monday", used: now - 4 * day)
        browser.reopen(URL(string: "https://example.org/yesterday")!, title: "Yesterday", used: now - day / 2)
        browser.reopen(URL(string: "https://example.org/last-week")!, title: "Last week", used: now - 7 * day)
        let before = browser.tabs.map(\.id)
        let pages = PutAwayPages(file: temporaryFolder().appendingPathComponent("put-away.json"), browser: browser)
        let toast = LimaToast()
        #expect(pages.cleanUp(now: now, toast: toast) == 2)
        #expect(browser.tabs.compactMap { $0.url?.absoluteString } == ["https://example.org/today", "https://example.org/yesterday"])
        #expect(Set(pages.pages.map(\.title)) == ["Monday", "Last week"])
        #expect(toast.current?.text == "2 pages put away" && toast.current?.canUndo == true)
        toast.performUndo()
        #expect(browser.tabs.map(\.id) == before, "Undo puts them back where they were")
        #expect(pages.pages.isEmpty)

        pages.cleanUp(now: now, toast: toast)
        let monday = try #require(pages.pages.first { $0.title == "Monday" })
        // Put Away survives a restart, and restoring one opens it again.
        let again = PutAwayPages(file: pages.file, browser: browser)
        #expect(again.pages.count == 2)
        let tab = try #require(again.restore(monday))
        #expect(tab.url?.absoluteString == "https://example.org/monday" && browser.tabs.last?.id == tab.id)
        #expect(again.pages.map(\.title) == ["Last week"])
    }
}

/// Send to your Mac: the page joins the phone's synced tree (so each Mac opens
/// it in its iPhone container) without staying open on the phone.
@MainActor
struct SendToMacTests {
    @Test func aSentPageIsInTheTreeNotOpenHereAndLeavesOnceTheMacClosesIt() async throws {
        let (relay, folder) = try await SyncTests.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(SyncTests.code)
        let browser = Browser(restore: false)
        let page = browser.newTab(url: URL(string: "https://example.org/read-later")!, select: true)
        browser.newTab(url: URL(string: "https://example.org/keep")!, select: true)
        let tabs = PhoneTabs(sync: sync, file: folder.appendingPathComponent("tabs.json"))
        tabs.attach(browser, catchUp: false)
        tabs.setVisible(true)

        tabs.send(page.url!, title: "Read later", closing: page)
        #expect(!browser.tabs.contains { $0.id == page.id }, "the phone doesn't keep it open")
        await tabs.publishTree(force: true)

        let credentials = try RelayCredentials(code: SyncTests.code)
        let key = try PhoneTabs.recordsKey(SyncTests.code)
        let channel = try #require(tabs.channel)
        func published() async throws -> JSON {
            let read = try await relay.read(credentials, channel: credentials.channel("records"), after: [:])
            let stream = try #require(read.streams.first { $0.device == credentials.handle(sync.device + ".tabs") })
            return try JSON.parse(ChaChaPoly.open(ChaChaPoly.SealedBox(combined: PhoneTabs.unframe(stream.frames).last!), using: key))
        }
        let record = try await published()
        // Exactly a linked container's record, as the Macs' RecordSync reads it.
        #expect(record["k"] == "containerTabs" && record["i"] == .string(channel) && record["l"] == true)
        let items = record["v"]["items"].items
        #expect(items.map(\.["url"].textValue).sorted() == ["https://example.org/keep", "https://example.org/read-later"])
        let sent = try #require(items.first { $0["url"] == "https://example.org/read-later" })
        #expect(sent["key"] == "https://example.org/read-later" && sent["title"] == "Read later" && sent["path"] == [])
        #expect(Set(sent.objectValue?.keys.map { $0 } ?? []) == ["key", "url", "title", "path"], "no new fields: Macs open it as any page in the container")

        // A pull doesn't open it here.
        await tabs.pull()
        #expect(!browser.tabs.contains { $0.url?.absoluteString == "https://example.org/read-later" })

        // The Mac opens it and later closes it: it leaves the tree for good.
        let mac: JSON = ["k": "containerTabs", "i": .string(channel), "t": .number(max(record["t"].number ?? 0, LocalFiles.now()) + 10_000), "d": "mac-1", "l": true, "v": [
            "items": [["key": "https://example.org/keep", "url": "https://example.org/keep", "title": "Keep", "path": []]],
            "removed": ["https://example.org/read-later"]]]
        try await relay.append(credentials, channel: credentials.channel("records"), device: credentials.handle("mac-1"), generation: "g",
                               frames: PhoneTabs.frame(try ChaChaPoly.seal(mac.data, using: key).combined))
        await tabs.pull()
        #expect(tabs.sentToMac.isEmpty, "\(tabs.log)")
        #expect(!browser.tabs.contains { $0.url?.absoluteString == "https://example.org/read-later" })
    }
}

/// Locked notes behind one row: one Face ID opens them all.
@MainActor
struct LockedNotesRowTests {
    @Test func oneFaceIDOpensEveryLockedNoteAndBackgroundingForgetsThem() async throws {
        let store = NotebookStore(root: temporaryFolder())
        let keys = TestNoteKeys()
        store.makeKeys = { _ in keys }
        let first = try store.create(markdown: "# Bank\n\nsort code")
        let second = try store.create(markdown: "# Passport\n\nnumber")
        try store.lock(first.id)
        try store.lock(second.id)
        let locked = LockedNotes(store: store)
        try await locked.open()
        #expect(keys.asked == 1, "one Face ID for all of them")
        let key = try #require(locked.key(for: second.id))
        #expect(try store.open(second.id, key: key).markdown == "# Passport\n\nnumber")
        #expect(locked.key(for: first.id) != nil)
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        try await Task.sleep(for: .milliseconds(100))
        #expect(!locked.isOpen && locked.key(for: first.id) == nil, "leaving Lima locks them again")
    }

    @Test func keepingThemLockedOpensNothing() async throws {
        let store = NotebookStore(root: temporaryFolder())
        let keys = TestNoteKeys()
        keys.allow = false
        store.makeKeys = { _ in keys }
        let note = try store.create(markdown: "secret")
        try store.lock(note.id)
        let locked = LockedNotes(store: store)
        await #expect(throws: NoteLockError.cancelled) { try await locked.open() }
        #expect(!locked.isOpen && locked.key(for: note.id) == nil)
    }
}

/// Quick note: saved as an ordinary note at once, with Undo.
@MainActor
struct QuickNoteTests {
    @Test func savingMakesTheNoteAndUndoMovesItToRecentlyDeleted() throws {
        let store = NotebookStore(root: temporaryFolder())
        let toast = LimaToast()
        let note = try #require(QuickNote.save("  Call the plumber\nabout the sink ", store: store, toast: toast))
        #expect(store.note(note.id)?.markdown == "Call the plumber\nabout the sink")
        #expect(store.list.map(\.id) == [note.id])
        #expect(toast.current?.text == "Saved to Notebook" && toast.current?.canUndo == true)
        toast.performUndo()
        #expect(store.list.isEmpty && store.note(note.id)?.trashedAt != nil, "Undo moves it to Recently Deleted; nothing is lost")
        #expect(QuickNote.save("   ", store: store, toast: toast) == nil)
    }

    @Test func theRouterOpensTheSheet() {
        let router = AppRouter(file: FileManager.default.temporaryDirectory.appendingPathComponent("router-\(UUID().uuidString).json"))
        router.newQuickNote()
        #expect(router.showQuickNote)
    }
}
