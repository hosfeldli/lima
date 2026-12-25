import CryptoKit
import Foundation
import LimaRelay
import Testing
@testable import Lima

/// The phone's pages as a linked container on your Macs: its tree as the Macs'
/// RecordSync writes and reads it, which page is in front, and Take Over. A
/// "Mac" here writes to an in-memory relay exactly as LimaRuntime does.
@MainActor
struct PhoneTabsTests {
    static let code = SyncTests.code

    @Test func theRecordsKeyIsTheMacs() throws {
        // RecordSync.key in native/Sources/LimaRuntime/RecordSync.swift, and relay_crypto.py.
        let key = try PhoneTabs.recordsKey(Self.code)
        #expect(key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined() == "05211c601b964a594ab8fbffc6e2bd39c6881195b82312c561969880195fc2f6")
        let frames = PhoneTabs.frame(Data([1, 2, 3])) + PhoneTabs.frame(Data([4]))
        #expect(PhoneTabs.unframe(frames) == [Data([1, 2, 3]), Data([4])])
    }

    @Test func listsMergeAsOnTheMac() {
        func list(_ keys: [String], removed: [String] = []) -> JSON {
            ["items": .array(keys.map { ["key": .string($0)] }), "removed": .array(removed.map { .string($0) })]
        }
        let a: JSON = ["k": "containerTabs", "i": "c", "t": 100, "d": "A", "l": true, "v": list(["x", "y"])]
        let b: JSON = ["k": "containerTabs", "i": "c", "t": 200, "d": "B", "l": true, "v": list(["y", "z"])]
        #expect(PhoneTabs.merge(a, b)["v"]["items"].items.map(\.["key"].textValue) == ["y", "z", "x"])
        #expect(PhoneTabs.merge(b, a)["v"]["items"].items.map(\.["key"].textValue) == ["y", "z", "x"])
        var removing = b
        removing["v"] = list(["y", "z"], removed: ["x"])
        #expect(PhoneTabs.merge(a, removing)["v"]["items"].items.map(\.["key"].textValue) == ["y", "z"])
        let tombstone: JSON = ["k": "containerTabs", "i": "c", "t": 300, "d": "A", "l": true]
        #expect(PhoneTabs.merge(b, tombstone)["v"].isNull, "a tombstone wins like any later write")
    }

    @Test func theTreeIsLimasOwnWithTheMacsFoldersKept() async throws {
        let rows: [JSON] = [
            ["url": "https://example.org/a", "title": "A", "path": []],
            ["folder": true, "path": ["Read"]],
            ["url": "https://example.org/a", "title": "A again", "path": ["Read"]],
            ["url": "file:///etc/hosts", "title": "No", "path": []],
        ]
        let made = try await ModuleHost.shared.call("phone-tabs.js", "tree", [.array(rows)])
        #expect(made["keys"].items.map(\.string) == ["https://example.org/a", "\u{4}Read", "https://example.org/a\u{1}#2", nil])
        #expect(made["items"].items.count == 3)
        #expect(try await ModuleHost.shared.call("phone-tabs.js", "channel", ["36a96cd7204357673f3c"]) == .string("c:\u{2}phone\u{1}36a96cd7204357673f3c"))
        #expect(PhoneTabs.syncable("https://example.org") && !PhoneTabs.syncable("https://me:pw@example.org") && !PhoneTabs.syncable("about:blank"))
    }

    @Test func thePhonesPagesReachTheRelayAndAMacsChangesComeBack() async throws {
        let (relay, folder) = try await SyncTests.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(Self.code)
        let browser = Browser(restore: false)
        browser.newTab(url: URL(string: "https://example.org/one")!, select: true)
        browser.newTab(url: URL(string: "https://example.org/two")!, select: false)
        let tabs = PhoneTabs(sync: sync, file: folder.appendingPathComponent("tabs.json"))
        tabs.attach(browser, catchUp: false)
        tabs.setVisible(true)
        await tabs.publishTree(force: true)

        let credentials = try RelayCredentials(code: Self.code)
        let key = try PhoneTabs.recordsKey(Self.code)
        let channel = try #require(tabs.channel)
        let read = try await relay.read(credentials, channel: credentials.channel("records"), after: [:])
        let stream = try #require(read.streams.first { $0.device == credentials.handle(sync.device + ".tabs") })
        let record = try JSON.parse(ChaChaPoly.open(ChaChaPoly.SealedBox(combined: PhoneTabs.unframe(stream.frames).last!), using: key))
        #expect(record["k"] == "containerTabs" && record["i"] == .string(channel) && record["l"] == true && record["d"] == .string(sync.device))
        #expect(record["v"]["items"].items.map(\.["url"].textValue) == ["https://example.org/one", "https://example.org/two"])
        #expect(relay.everything.range(of: Data("example.org".utf8)) == nil, "the relay sees sealed bytes only")

        // A Mac opens a page in its iPhone container and closes "two".
        let mac: JSON = ["k": "containerTabs", "i": .string(channel), "t": .number((record["t"].number ?? 0) + 10), "d": "mac-1", "l": true, "v": [
            "items": [["key": "https://example.org/one", "url": "https://example.org/one", "title": "One", "path": []],
                      ["key": "https://example.org/from-mac", "url": "https://example.org/from-mac", "title": "From the Mac", "path": []]],
            "removed": ["https://example.org/two"]]]
        let frame = PhoneTabs.frame(try ChaChaPoly.seal(mac.data, using: key).combined)
        try await relay.append(credentials, channel: credentials.channel("records"), device: credentials.handle("mac-1"), generation: "g", frames: frame)
        await tabs.pull()
        let urls = browser.tabs.compactMap { $0.url?.absoluteString }
        #expect(urls.contains("https://example.org/from-mac"), "a page the Mac opened opens here: \(urls) \(tabs.log)")
        #expect(!urls.contains("https://example.org/two"), "a page the Mac closed closes here: \(urls)")
        #expect(browser.tabs.first { $0.url?.absoluteString == "https://example.org/from-mac" }?.displayTitle == "From the Mac")

        // Which page is in front goes in the tabs state, named iPhone, as a phone.
        await tabs.publishPresence()
        let states = try await relay.states(credentials, channel: credentials.channel("tabs"))
        let mine = try JSON.parse(#require(states.first { $0.device == sync.handle }.flatMap { RelayLive.open($0.data, credentials) }))
        #expect(mine["name"] == "iPhone" && mine["phone"] == true)
        #expect(mine["tabs"].items.first { $0["selected"] == true }?["url"] == "https://example.org/one")

        // Turned off: the tabs state goes and the tree becomes a tombstone.
        await tabs.setOn(false)
        #expect(try await relay.states(credentials, channel: credentials.channel("tabs")).first { $0.device == sync.handle } == nil)
        let after = try await relay.read(credentials, channel: credentials.channel("records"), after: [:])
        let last = try #require(after.streams.first { $0.device == credentials.handle(sync.device + ".tabs") }.flatMap { PhoneTabs.unframe($0.frames).last })
        #expect(try JSON.parse(ChaChaPoly.open(ChaChaPoly.SealedBox(combined: last), using: key))["v"].isNull)
    }

    @Test func aMacAskingForThePageInFrontGetsItsAddress() async throws {
        let (relay, folder) = try await SyncTests.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(Self.code)
        let browser = Browser(restore: false)
        browser.newTab(url: URL(string: "https://example.org/held")!, select: true)
        let tabs = PhoneTabs(sync: sync, file: folder.appendingPathComponent("tabs.json"))
        tabs.attach(browser, catchUp: false)
        tabs.setVisible(true)
        let credentials = try RelayCredentials(code: Self.code)
        let mac = credentials.handle("mac-1")
        let request: JSON = ["type": "takeover-request", "from": .string(mac), "name": "Studio", "body": ["key": "https://example.org/held", "url": "https://example.org/held"],
                             "at": .number(LocalFiles.now())]
        try await relay.send(credentials, to: try #require(sync.handle), data: RelayLive.seal(request.data, credentials))
        await tabs.readInbox()
        let answers = try await relay.inbox(credentials, device: mac)
        let answer = try JSON.parse(#require(answers.first.flatMap { RelayLive.open($0.data, credentials) }))
        #expect(answer["type"] == "takeover-state" && answer["name"] == "iPhone" && answer["from"] == .string(sync.handle ?? ""))
        #expect(answer["body"]["item"]["url"] == "https://example.org/held")
        // The phone stops claiming it: it's handed off.
        await tabs.publishPresence()
        let states = try await relay.states(credentials, channel: credentials.channel("tabs"))
        let mine = try JSON.parse(#require(states.first { $0.device == sync.handle }.flatMap { RelayLive.open($0.data, credentials) }))
        #expect(mine["tabs"].items.first?["selected"] == false, "a page handed to a Mac isn't claimed here until it comes to front again")
    }
}
