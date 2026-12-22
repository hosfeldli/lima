import Foundation
import LimaLearning
import LimaProtocol
import LimaStorage
import Testing
@testable import LimaRuntime

/// Sync of the sidebar, Essentials, rules, settings, habits and containers:
/// two Macs with their own stores and one relay.
private struct Mac {
    let store: EncryptedStore
    let pairing: NotebookSync
    let sync: RecordSync
}

private func mac(_ root: URL, _ name: String, folder: URL) throws -> Mac {
    let dir = root.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    let pairing = NotebookSync(store: store, folder: folder, journal: dir.appendingPathComponent("journal"), relay: TestRelays.relay(for: folder))
    return Mac(store: store, pairing: pairing, sync: RecordSync(store: store, pairing: pairing, journal: dir.appendingPathComponent("journal")))
}

private func sandbox() throws -> (root: URL, folder: URL) {
    let root = TestEnvironment.freshDirectory()
    let drive = root.appendingPathComponent("CloudDocs")
    try FileManager.default.createDirectory(at: drive, withIntermediateDirectories: true)
    return (root, drive.appendingPathComponent("Lima Notebook Sync"))
}

private func paired() async throws -> (root: URL, a: Mac, b: Mac) {
    let (root, folder) = try sandbox()
    let a = try mac(root, "a", folder: folder), b = try mac(root, "b", folder: folder)
    let code = try await a.pairing.pair(code: nil)
    _ = try await b.pairing.pair(code: code)
    return (root, a, b)
}

private func setting(_ value: String) -> JSONValue { .object(["type": .string("string"), "value": .string(value)]) }

private func list(_ keys: [String]) -> JSONValue { .object(["items": .array(keys.map { .object(["key": .string($0), "url": .string("https://\($0)/")]) })]) }

private func keys(_ value: JSONValue?) -> [String] { RecordSync.items(value).compactMap(RecordSync.itemKey) }

/// The sidebar's record id (sync-kinds.sys.mjs SIDEBAR_ID).
private enum SidebarID { static let id = "\u{2}sidebar" }

/// Pulls and acknowledges, returning the changes.
@discardableResult
private func exchange(_ mac: Mac, learning: LearningEngine? = nil) async throws -> [SyncItem] {
    let (changes, token) = try await mac.sync.pull()
    _ = try await mac.sync.acknowledge(token, learning: learning)
    return changes
}

// MARK: Merging

@Test func theLaterWriteWinsAndATombstoneBeatsAnOlderCopy() {
    let old = SyncItem(k: "settings", i: "lima.theme", v: .string("light"), t: 100, d: "A")
    let new = SyncItem(k: "settings", i: "lima.theme", v: .string("dark"), t: 200, d: "B")
    #expect(RecordSync.merge(old, new) == new)
    #expect(RecordSync.merge(new, old) == new, "an older copy arriving later changes nothing")
    let gone = SyncItem(k: "folders", i: "Work", v: nil, t: 300, d: "A")
    #expect(RecordSync.merge(new, gone).v == nil)
    #expect(RecordSync.merge(gone, new).v == nil, "the deletion stays deleted")
    // The same time: the larger device id, on every Mac alike.
    let tie = SyncItem(k: "settings", i: "lima.theme", v: .string("system"), t: 200, d: "C")
    #expect(RecordSync.merge(new, tie) == tie && RecordSync.merge(tie, new) == tie)
}

@Test func listsMergeKeepingBothMacsItemsUnlessOneRemovedThem() {
    let a = SyncItem(k: "containerTabs", i: "Work", v: list(["x", "y"]), t: 100, d: "A", l: true)
    var b = SyncItem(k: "containerTabs", i: "Work", v: list(["y", "z"]), t: 200, d: "B", l: true)
    #expect(keys(RecordSync.merge(a, b).v) == ["y", "z", "x"])
    #expect(keys(RecordSync.merge(b, a).v) == ["y", "z", "x"], "both Macs end with the same list")
    // B removed x on purpose: it doesn't come back from A's older list.
    b.v = .object(["items": list(["y", "z"])["items"]!, "removed": .array([.string("x")])])
    #expect(keys(RecordSync.merge(a, b).v) == ["y", "z"])
    // Items with a time keep the newer copy.
    let older = JSONValue.object(["items": .array([.object(["key": .string("k"), "u": .number(5), "w": .number(1)])])])
    let newer = JSONValue.object(["items": .array([.object(["key": .string("k"), "u": .number(9), "w": .number(7)])])])
    #expect(RecordSync.mergeLists(older, newer)["items"]?.arrayValue?.first?["w"] == .number(7))
}

// MARK: Two Macs

@Test func settingsRulesAndTombstonesReachTheOtherMac() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false), ("lima.tabs.height", setting("28"), false)]) == 2)
    #expect(try await a.sync.publish(kind: "containers", items: [("Work", .object(["color": .string("blue")]), false),
                                                                ("Recipes", .object(["color": .string("green")]), false)]) == 2)
    // Publishing the same again sends nothing.
    #expect(try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false), ("lima.tabs.height", setting("28"), false)]) == 0)

    let received = try await exchange(b)
    #expect(Set(received.map(\.i)) == ["lima.theme", "lima.tabs.height", "Work", "Recipes"])
    #expect(received.first { $0.i == "lima.theme" }?.v == setting("dark"))
    // B now holds the same: publishing what it applied sends nothing back.
    #expect(try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false), ("lima.tabs.height", setting("28"), false)]) == 0)
    #expect(try await exchange(b).isEmpty, "a pull is read once")

    // A deletes a container: B gets a tombstone.
    #expect(try await a.sync.publish(kind: "containers", items: [("Work", .object(["color": .string("blue")]), false)]) == 1)
    let deleted = try await exchange(b)
    #expect(deleted.count == 1 && deleted[0].i == "Recipes" && deleted[0].v == nil)

    // B changes a setting; A gets it.
    try await Task.sleep(for: .milliseconds(5))
    #expect(try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("light"), false), ("lima.tabs.height", setting("28"), false)]) == 1)
    #expect(try await exchange(a).map(\.v) == [setting("light")])

    // The relay holds no readable values, and nothing went to iCloud Drive.
    let relayed = TestRelays.memory(for: a.sync.folder).everything
    #expect(!relayed.isEmpty)
    #expect(relayed.range(of: Data("lima.theme".utf8)) == nil && relayed.range(of: Data("Recipes".utf8)) == nil, "the relay sees sealed bytes only")
    #expect(!FileManager.default.fileExists(atPath: a.sync.folder.path))
}

@Test func twoMacsChangingOneRecordAgreeOnTheLaterChange() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)], now: Date(timeIntervalSince1970: 1_000))
    try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("light"), false)], now: Date(timeIntervalSince1970: 2_000))
    let atA = try await exchange(a), atB = try await exchange(b)
    #expect(atA.map(\.v) == [setting("light")], "A takes B's later change")
    #expect(atB.isEmpty, "B keeps its own, the later")
    let tableA = try await a.sync.table(kind: "settings"), tableB = try await b.sync.table(kind: "settings")
    #expect(tableA.values.map(\.v) == tableB.values.map(\.v))
}

@Test func aChangeMadeHereBetweenAPullAndItsAcknowledgementIsKept() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)], now: Date(timeIntervalSince1970: 1_000))
    let (changes, token) = try await b.sync.pull()
    #expect(changes.map(\.v) == [setting("dark")])
    // You change it on B while A's change is being applied there.
    try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("light"), false)], now: Date(timeIntervalSince1970: 2_000))
    _ = try await b.sync.acknowledge(token, learning: nil)
    #expect(try await b.sync.table(kind: "settings").values.map(\.v) == [setting("light")], "B keeps its later change")
    #expect(try await exchange(a).map(\.v) == [setting("light")], "and A takes it")
}

@Test func aLinkedContainersTabsMergeBetweenMacsAndARemovalTravels() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["mail", "calendar"]), true)], now: Date(timeIntervalSince1970: 1_000))
    try await b.sync.publish(kind: "containerTabs", items: [("Work", list(["calendar", "music"]), true)], now: Date(timeIntervalSince1970: 2_000))
    let atA = try await exchange(a)
    #expect(keys(atA.first?.v) == ["calendar", "music", "mail"])
    let atB = try await exchange(b)
    #expect(keys(atB.first?.v) == ["calendar", "music", "mail"], "both end with every tab")
    // A applies the merged list, then removes "mail".
    try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["calendar", "music", "mail"]), true)], now: Date(timeIntervalSince1970: 3_000))
    try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["calendar", "music"]), true)], now: Date(timeIntervalSince1970: 4_000))
    let removed = try await exchange(b)
    let last = try #require(removed.last)
    #expect(keys(last.v) == ["calendar", "music"])
    #expect(RecordSync.removed(last.v) == ["mail"])
}

@Test func aKindSwitchedOffIsNotSentAndPairingIsNeeded() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let lone = try mac(root, "lone", folder: folder)
    await #expect(throws: NotebookSyncError.self) { try await lone.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)]) }
    _ = try await lone.pairing.pair(code: nil)
    try await lone.sync.setKind("settings", on: false)
    #expect(try await lone.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)]) == 0)
    #expect(try await lone.sync.status()["kinds"]?["settings"] == .bool(false))
    #expect(try await lone.sync.status()["paired"] == .bool(true))
    // Pairing doesn't turn the Notebook's own sync on.
    #expect(try await lone.pairing.settings().enabled == false)
    await #expect(throws: BridgeError.self) { try await lone.sync.setKind("passwords", on: true) }
}

@Test func theSyncMapsKindsAreAlwaysOnAndNamedForThisMac() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let lone = try mac(root, "lone", folder: folder)
    _ = try await lone.pairing.pair(code: nil)
    let status = try await lone.sync.status()
    #expect(status["kinds"]?["macs"] == .bool(true))
    #expect(status["kinds"]?["links"] == .bool(true))
    #expect(status["mac"] == .string(try await lone.pairing.deviceID()))
    #expect(status["macName"]?.stringValue?.isEmpty == false)
    // There's no switch for them: they hold no browsing, only what connects to what.
    await #expect(throws: BridgeError.self) { try await lone.sync.setKind("links", on: false) }
    #expect(try await lone.sync.isOn("macs"))
}

@Test func learnedHabitsTravelAndFolderPlacementsFindTheFolderByName() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let learnA = LearningEngine(), learnB = LearningEngine()
    learnA.setEnabled(true); learnB.setEnabled(true)
    learnA.fileTab(url: "https://github.com/lima/issues", title: "Issues", folder: "folder-123", folderName: "Work")
    learnA.chooseResult(query: "release notes", key: "note:abc", title: "Release notes")
    try await a.sync.publish(kind: "learning", items: RecordSync.learningRecords(learnA.current))
    let (_, token) = try await b.sync.pull()
    let adopted = try await b.sync.acknowledge(token, learning: learnB)
    #expect(adopted > 0)
    #expect(learnB.searchBoost(words: "release notes", key: "note:abc") > 0)
    // B's folder of the same name has another id; the placement finds it.
    let placements = learnB.placements([(id: "t1", url: "https://github.com/lima/pulls", title: "Pulls")], folders: ["folder-999": "Work"])
    #expect(placements["t1"]?.label == "folder-999" || placements.isEmpty, "a placement, if confident, names B's folder")
    #expect(learnB.current.tables["placement"]?.values.contains { $0.keys.contains("@work") } == true)
    // A Mac with learning off takes nothing.
    let off = LearningEngine()
    let (_, again) = try await b.sync.pull()
    _ = try await b.sync.acknowledge(again, learning: off)
    #expect(off.current.tables.isEmpty)
}

@Test(.timeLimit(.minutes(1))) func onlyLimaItselfCanSync() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    for method in ["sync.status", "sync.pair", "sync.publish", "sync.pull", "sync.ack", "sync.setKind", "sync.forget", "sync.unpair"] {
        #expect(await call(runtime, method, origin: .mcp).error != nil, "\(method) refuses connected apps")
    }
    #expect(await call(runtime, "sync.status").result?["paired"] == .bool(false))
}

@Test func signInsStayOffUntilTurnedOnAndContainerTabsAreAKind() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(try await a.sync.isOn("cookies") == false, "sign-ins never travel until you turn them on")
    #expect(try await a.sync.isOn("containerTabs"))
    let cookie: JSONValue = .object(["host": .string(".example.com"), "name": .string("sid"), "value": .string("secret-session")])
    #expect(try await a.sync.publish(kind: "cookies", items: [("work\u{1}.example.com\u{1}/\u{1}sid", cookie, false)]) == 0)
    try await a.sync.setKind("cookies", on: true)
    try await b.sync.setKind("cookies", on: true)
    #expect(try await a.sync.publish(kind: "cookies", items: [("work\u{1}.example.com\u{1}/\u{1}sid", cookie, false)]) == 1)
    #expect(try await exchange(b).first?.v == cookie)
    #expect(TestRelays.memory(for: a.sync.folder).everything.range(of: Data("secret-session".utf8)) == nil)
}

@Test func aMacThatJoinsLaterGetsEverythingFromTheFirstLog() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let a = try mac(root, "a", folder: folder)
    let code = try await a.pairing.pair(code: nil)
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    try await a.sync.publish(kind: "containers", items: [("Work", .object(["color": .string("blue")]), false)])
    let c = try mac(root, "c", folder: folder)
    _ = try await c.pairing.pair(code: code)
    #expect(Set(try await exchange(c).map(\.i)) == ["lima.theme", "Work"])
}

@Test func turningSyncOffStopsItHereAndLeavesTheOtherMacsAsTheyAre() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let deviceA = try await a.pairing.deviceID()
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    try await a.sync.publish(kind: "macs", items: [(deviceA, .object(["name": .string("Studio"), "containers": .array([])]), false)])
    let deviceB = try await b.pairing.deviceID()
    try await b.sync.publish(kind: "macs", items: [(deviceB, .object(["name": .string("Air"), "containers": .array([])]), false)])
    _ = try await exchange(b)
    #expect(Set(await b.sync.liveMacs(Array(try await b.sync.table(kind: "macs").values)).map(\.i)) == [deviceA, deviceB])

    try await a.sync.unpair()
    let status = try await a.sync.status()
    #expect(status["paired"] == .bool(false) && status["code"] == .null, "the code leaves this Mac")
    #expect(try await a.pairing.pairedCode() == nil)
    #expect(await a.pairing.relay.connected == false, "the push connection closes")
    #expect(try await a.sync.table().isEmpty, "what it knew of the other Macs is forgotten")
    await #expect(throws: NotebookSyncError.self) { try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("light"), false)]) }
    await #expect(throws: NotebookSyncError.self) { try await a.sync.pull() }

    // B keeps what it had, still syncs, and A leaves its map.
    #expect(try await b.sync.table(kind: "settings").values.first?.v == setting("dark"))
    #expect(await b.sync.liveMacs(Array(try await b.sync.table(kind: "macs").values)).map(\.i) == [deviceB], "a Mac that turned sync off leaves the map")
    #expect(try await b.sync.status()["paired"] == .bool(true))

    // Turning it on again with B's code brings it all back.
    let code = try #require(try await b.pairing.code())
    _ = try await a.pairing.pair(code: code)
    try await b.sync.publish(kind: "settings", items: [("lima.tabs.height", setting("30"), false)])
    #expect(Set(try await exchange(a).map(\.i)) == ["lima.theme", "lima.tabs.height", deviceB], "B's settings and its place on the map")
}

@Test func turningSyncOffWhileTheServerIsAwayRemovesThisMacsCopyOnceItsBack() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let deviceA = try await a.pairing.deviceID()
    try await a.sync.publish(kind: "macs", items: [(deviceA, .object(["name": .string("Studio"), "containers": .array([])]), false)])
    try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    let folder = root.appendingPathComponent("CloudDocs").appendingPathComponent("Lima Notebook Sync")
    TestRelays.memory(for: folder).offline = true
    try await a.sync.unpair()
    #expect(try await a.pairing.pairedCode() == nil, "off here at once, even with the server away")
    #expect(try await a.pairing.hasLeftover(), "and it remembers to remove its copy there")
    TestRelays.memory(for: folder).offline = false
    try await a.pairing.removeLeftover(now: true)
    #expect(try await a.pairing.hasLeftover() == false)
    let credentials = try #require(try await b.pairing.credentials())
    let handles = try await b.pairing.relay.transport.devices(credentials).map(\.device)
    #expect(!handles.contains(credentials.handle(deviceA)), "A's copy left the server once it was back")
    #expect(try await b.sync.status()["paired"] == .bool(true), "B is still paired")
}

@Test func aPublishUnderWayWhenSyncTurnsOffDoesntPutItsCopyBack() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let deviceA = try await a.pairing.deviceID()
    try await b.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    // Many publishes in flight, and Turn Off in the middle of them.
    async let racing: Void = withTaskGroup(of: Void.self) { group in
        for n in 0..<20 { group.addTask { _ = try? await a.sync.publish(kind: "settings", items: [("lima.tabs.height", setting("\(n)"), false)]) } }
    }
    try await a.sync.unpair()
    await racing
    #expect(try await a.sync.table().isEmpty, "nothing came back into this Mac's table")
    let credentials = try #require(try await b.pairing.credentials())
    let handles = try await b.pairing.relay.transport.devices(credentials).map(\.device)
    #expect(!handles.contains(credentials.handle(deviceA)), "nothing of A's is back on the server")
}

@Test func theMainSpaceNeverSyncsAndWhatEarlierLimasSentOfItIsDropped() async throws {
    for kind in ["sidebar", "essentials", "folderRules", "folders", "pinned"] {
        #expect(!RecordSync.kinds.contains(kind), "\(kind) is retired")
        #expect(RecordSync.retiredKinds.contains(kind))
    }

    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    for kind in ["sidebar", "essentials", "folderRules", "pinned"] {
        await #expect(throws: BridgeError.self) { try await a.sync.publish(kind: kind, items: [(kind, list(["x"]), true)]) }
        await #expect(throws: BridgeError.self) { try await a.sync.setKind(kind, on: true) }
    }
    // Records a 6.5.4 Mac left in the table are dropped at the next pull,
    // and never reach the browser.
    for (kind, id) in [("sidebar", SidebarID.id), ("essentials", "essentials"), ("folderRules", "Home\u{1}Work"), ("pinned", "Home")] {
        try await b.store.put(SyncItem(k: kind, i: id, v: list(["x"]), t: 1, d: "old", l: true), collection: RecordSync.collection, id: "\(kind)\u{1F}\(id)")
    }
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    let received = try await exchange(b)
    #expect(received.map(\.k) == ["settings"])
    for kind in ["sidebar", "essentials", "folderRules", "pinned"] { #expect(try await b.sync.table(kind: kind).isEmpty) }
    let status = try await b.sync.status()
    for kind in ["sidebar", "essentials", "folderRules"] { #expect(status["kinds"]?[kind] == nil, "no switch for \(kind)") }
}

@Test func whatAPushSaysChangedReachesTheBrowser() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let heard = Heard()
    let dir = root.appendingPathComponent("b")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let a = try mac(root, "a", folder: folder)
    let code = try await a.pairing.pair(code: nil)
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    let relay = SyncRelay(transport: TestRelays.memory(for: folder)) { event, data in heard.add(event, data) }
    let pairing = NotebookSync(store: store, folder: folder, journal: dir.appendingPathComponent("journal"), relay: relay)
    _ = try await pairing.pair(code: code)
    for _ in 0..<40 where !heard.events.contains("records (catching up)") { try await Task.sleep(for: .milliseconds(50)) }
    // The connection opening reads what came while it was down…
    #expect(Set(heard.events).isSuperset(of: ["records (catching up)", "notebook (catching up)", "tabs (catching up)", "message (catching up)"]))
    try await a.sync.publish(kind: "settings", items: [("lima.theme", setting("dark"), false)])
    for _ in 0..<40 where !heard.events.contains("records") { try await Task.sleep(for: .milliseconds(50)) }
    // …and a change is heard as it's made.
    #expect(heard.events.contains("records"))
    await relay.disconnect()
}

final class Heard: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [String] = []
    var events: [String] { lock.withLock { list } }
    func add(_ event: String, _ data: JSONValue) {
        guard event == "sync.remote", let what = data["what"]?.stringValue else { return }
        lock.withLock { list.append(data["catchUp"]?.boolValue == true ? "\(what) (catching up)" : what) }
    }
}
