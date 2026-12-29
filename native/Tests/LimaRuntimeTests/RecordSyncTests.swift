import Foundation
import LimaProtocol
import LimaStorage
import Testing
@testable import LimaRuntime

/// Sync of the Cookbook, linked containers' live pages and the Sync Map,
/// and nothing else: two Macs with their own stores and one relay.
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
    return Mac(store: store, pairing: pairing, sync: RecordSync(store: store, pairing: pairing, journal: dir.appendingPathComponent("journal"),
        openPrivate: { try EncryptedStore(directory: dir.appendingPathComponent("private"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("private-key"))) }))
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

/// A Mac's record on the Sync Map.
private func named(_ name: String) -> JSONValue { .object(["name": .string(name), "containers": .array([])]) }

/// A link between two containers on the Sync Map.
private func link(_ a: String, _ b: String) -> JSONValue { .object(["a": .string(a), "b": .string(b), "on": .bool(true)]) }

private func list(_ keys: [String]) -> JSONValue { .object(["items": .array(keys.map { .object(["key": .string($0), "url": .string("https://\($0)/")]) })]) }

private func keys(_ value: JSONValue?) -> [String] { RecordSync.items(value).compactMap(RecordSync.itemKey) }

/// Pulls and acknowledges, returning the changes.
@discardableResult
private func exchange(_ mac: Mac) async throws -> [SyncItem] {
    let (changes, token) = try await mac.sync.pull()
    try await mac.sync.acknowledge(token)
    return changes
}

// MARK: Merging

@Test func theLaterWriteWinsAndATombstoneBeatsAnOlderCopy() {
    let old = SyncItem(k: "macs", i: "mac-a", v: named("Studio"), t: 100, d: "A")
    let new = SyncItem(k: "macs", i: "mac-a", v: named("Studio Mac"), t: 200, d: "B")
    #expect(RecordSync.merge(old, new) == new)
    #expect(RecordSync.merge(new, old) == new, "an older copy arriving later changes nothing")
    let gone = SyncItem(k: "macs", i: "mac-a", v: nil, t: 300, d: "A")
    #expect(RecordSync.merge(new, gone).v == nil)
    #expect(RecordSync.merge(gone, new).v == nil, "the deletion stays deleted")
    // The same time: the larger device id, on every Mac alike.
    let tie = SyncItem(k: "macs", i: "mac-a", v: named("Air"), t: 200, d: "C")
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

@Test func recordsAndTombstonesReachTheOtherMac() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)]) == 1)
    #expect(try await a.sync.publish(kind: "links", items: [("Work", link("a\u{1}container\u{1}Work", "b\u{1}container\u{1}Work"), false),
                                                           ("Recipes", link("a\u{1}container\u{1}Recipes", "b\u{1}container\u{1}Recipes"), false)]) == 2)
    // Publishing the same again sends nothing.
    #expect(try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)]) == 0)

    let received = try await exchange(b)
    #expect(Set(received.map(\.i)) == ["mac-a", "Work", "Recipes"])
    #expect(received.first { $0.i == "mac-a" }?.v == named("Studio"))
    // B now holds the same: publishing what it applied sends nothing back.
    #expect(try await b.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)]) == 0)
    #expect(try await exchange(b).isEmpty, "a pull is read once")

    // A removes a link: B gets a tombstone.
    #expect(try await a.sync.publish(kind: "links", items: [("Work", link("a\u{1}container\u{1}Work", "b\u{1}container\u{1}Work"), false)]) == 1)
    let deleted = try await exchange(b)
    #expect(deleted.count == 1 && deleted[0].i == "Recipes" && deleted[0].v == nil)

    // B changes a record; A gets it.
    try await Task.sleep(for: .milliseconds(5))
    #expect(try await b.sync.publish(kind: "macs", items: [("mac-a", named("Studio Mac"), false)]) == 1)
    #expect(try await exchange(a).map(\.v) == [named("Studio Mac")])

    // The relay holds no readable values, and nothing went to iCloud Drive.
    let relayed = TestRelays.memory(for: a.sync.folder).everything
    #expect(!relayed.isEmpty)
    #expect(relayed.range(of: Data("Studio".utf8)) == nil && relayed.range(of: Data("Recipes".utf8)) == nil, "the relay sees sealed bytes only")
    #expect(!FileManager.default.fileExists(atPath: a.sync.folder.path))
}

@Test func twoMacsChangingOneRecordAgreeOnTheLaterChange() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)], now: Date(timeIntervalSince1970: 1_000))
    try await b.sync.publish(kind: "macs", items: [("mac-a", named("Air"), false)], now: Date(timeIntervalSince1970: 2_000))
    let atA = try await exchange(a), atB = try await exchange(b)
    #expect(atA.map(\.v) == [named("Air")], "A takes B's later change")
    #expect(atB.isEmpty, "B keeps its own, the later")
    let tableA = try await a.sync.table(kind: "macs"), tableB = try await b.sync.table(kind: "macs")
    #expect(tableA.values.map(\.v) == tableB.values.map(\.v))
}

@Test func aChangeMadeHereBetweenAPullAndItsAcknowledgementIsKept() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)], now: Date(timeIntervalSince1970: 1_000))
    let (changes, token) = try await b.sync.pull()
    #expect(changes.map(\.v) == [named("Studio")])
    // You change it on B while A's change is being applied there.
    try await b.sync.publish(kind: "macs", items: [("mac-a", named("Air"), false)], now: Date(timeIntervalSince1970: 2_000))
    try await b.sync.acknowledge(token)
    #expect(try await b.sync.table(kind: "macs").values.map(\.v) == [named("Air")], "B keeps its later change")
    #expect(try await exchange(a).map(\.v) == [named("Air")], "and A takes it")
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
    await #expect(throws: NotebookSyncError.self) { try await lone.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)]) }
    _ = try await lone.pairing.pair(code: nil)
    try await lone.sync.setKind("containerTabs", on: false)
    #expect(try await lone.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)]) == 0)
    #expect(try await lone.sync.status()["kinds"]?["containerTabs"] == .bool(false))
    #expect(try await lone.sync.status()["kinds"]?["cookbook"] == .bool(true))
    #expect(try await lone.sync.status()["paired"] == .bool(true))
    // Pairing doesn't turn the Notebook's own sync on.
    #expect(try await lone.pairing.settings().enabled == false)
    await #expect(throws: BridgeError.self) { try await lone.sync.setKind("history", on: true) }
}

@Test func onlyTheseKindsHaveSwitchesAndNothingSwitchesOnEverything() async throws {
    #expect(RecordSync.kinds == ["cookbook", "containerTabs", "signIns", "passwords", "macs", "links"])
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let lone = try mac(root, "lone", folder: folder)
    _ = try await lone.pairing.pair(code: nil)
    for kind in ["settings", "learning", "containers", "cookies", "everything", "all", "*", ""] {
        await #expect(throws: BridgeError.self, "\(kind) has no switch") { try await lone.sync.setKind(kind, on: true) }
        await #expect(throws: BridgeError.self, "\(kind) isn't sent") { try await lone.sync.publish(kind: kind, items: [("x", .string("y"), false)]) }
    }
    let kinds = try #require(try await lone.sync.status()["kinds"]?.objectValue)
    #expect(Set(kinds.keys) == ["cookbook", "containerTabs", "signIns", "passwords", "macs", "links"])
    #expect(kinds["signIns"] == .bool(false) && kinds["passwords"] == .bool(false), "sharing sign-ins and passwords is off until you turn it on")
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

@Test(.timeLimit(.minutes(1))) func onlyLimaItselfCanSync() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    for method in ["sync.status", "sync.pair", "sync.publish", "sync.pull", "sync.ack", "sync.setKind", "sync.forget", "sync.unpair"] {
        #expect(await call(runtime, method, origin: .mcp).error != nil, "\(method) refuses connected apps")
    }
    #expect(await call(runtime, "sync.status").result?["paired"] == .bool(false))
    for kind in ["cookies", "signIns", "passwords"] {
        #expect(await call(runtime, "sync.records", ["kind": .string(kind)]).error != nil, "sign-ins and passwords aren't listed")
    }
    // Sharing them takes the unlock card: the browser's word isn't enough.
    for kind in ["signIns", "passwords"] {
        #expect(await call(runtime, "sync.setKind", ["kind": .string(kind), "on": .bool(true)]).error != nil)
        #expect(await call(runtime, "sync.setKind", ["kind": .string(kind), "on": .bool(true), "grant": .string(runtime.ownerChecks.grant(.settings))]).error != nil,
                "a confirmation for something else doesn't count")
        #expect(await call(runtime, "sync.setKind", ["kind": .string(kind), "on": .bool(true), "grant": .string(runtime.ownerChecks.grant(.sharing))]).result?["kinds"]?[kind] == .bool(true))
        #expect(await call(runtime, "sync.setKind", ["kind": .string(kind), "on": .bool(false)]).result?["kinds"]?[kind] == .bool(false), "off never asks")
    }
}

@Test func aMacThatJoinsLaterGetsEverythingFromTheFirstLog() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let a = try mac(root, "a", folder: folder)
    let code = try await a.pairing.pair(code: nil)
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)])
    try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)])
    let c = try mac(root, "c", folder: folder)
    _ = try await c.pairing.pair(code: code)
    #expect(Set(try await exchange(c).map(\.i)) == ["mac-a", "Work"])
}

@Test func turningSyncOffStopsItHereAndLeavesTheOtherMacsAsTheyAre() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let deviceA = try await a.pairing.deviceID()
    try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)])
    try await a.sync.publish(kind: "macs", items: [(deviceA, named("Studio"), false)])
    let deviceB = try await b.pairing.deviceID()
    try await b.sync.publish(kind: "macs", items: [(deviceB, named("Air"), false)])
    _ = try await exchange(b)
    #expect(Set(await b.sync.liveMacs(Array(try await b.sync.table(kind: "macs").values)).map(\.i)) == [deviceA, deviceB])

    try await a.sync.unpair()
    let status = try await a.sync.status()
    #expect(status["paired"] == .bool(false) && status["code"] == .null, "the code leaves this Mac")
    #expect(try await a.pairing.pairedCode() == nil)
    #expect(await a.pairing.relay.connected == false, "the push connection closes")
    #expect(try await a.sync.table().isEmpty, "what it knew of the other Macs is forgotten")
    await #expect(throws: NotebookSyncError.self) { try await a.sync.publish(kind: "containerTabs", items: [("Work", list(["calendar"]), true)]) }
    await #expect(throws: NotebookSyncError.self) { try await a.sync.pull() }

    // B keeps what it had, still syncs, and A leaves its map.
    #expect(keys(try await b.sync.table(kind: "containerTabs").values.first?.v) == ["mail"])
    #expect(await b.sync.liveMacs(Array(try await b.sync.table(kind: "macs").values)).map(\.i) == [deviceB], "a Mac that turned sync off leaves the map")
    #expect(try await b.sync.status()["paired"] == .bool(true))

    // Turning it on again with B's code brings it all back.
    let code = try #require(try await b.pairing.code())
    _ = try await a.pairing.pair(code: code)
    try await b.sync.publish(kind: "containerTabs", items: [("Home", list(["news"]), true)])
    #expect(Set(try await exchange(a).map(\.i)) == ["Work", "Home", deviceB], "B's containers and its place on the map")
}

@Test func turningSyncOffWhileTheServerIsAwayRemovesThisMacsCopyOnceItsBack() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let deviceA = try await a.pairing.deviceID()
    try await a.sync.publish(kind: "macs", items: [(deviceA, named("Studio"), false)])
    try await b.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)])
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
    try await b.sync.publish(kind: "containerTabs", items: [("Work", list(["mail"]), true)])
    // Many publishes in flight, and Turn Off in the middle of them.
    async let racing: Void = withTaskGroup(of: Void.self) { group in
        for n in 0..<20 { group.addTask { _ = try? await a.sync.publish(kind: "containerTabs", items: [("Work", list(["tab-\(n)"]), true)]) } }
    }
    try await a.sync.unpair()
    await racing
    #expect(try await a.sync.table().isEmpty, "nothing came back into this Mac's table")
    let credentials = try #require(try await b.pairing.credentials())
    let handles = try await b.pairing.relay.transport.devices(credentials).map(\.device)
    #expect(!handles.contains(credentials.handle(deviceA)), "nothing of A's is back on the server")
}

@Test func whatEarlierLimasSentOfTheMainSpaceSettingsHabitsContainersAndSignInsIsDropped() async throws {
    let retired = ["sidebar", "essentials", "folderRules", "folders", "pinned", "settings", "learning", "containers", "cookies"]
    for kind in retired {
        #expect(!RecordSync.kinds.contains(kind), "\(kind) is retired")
        #expect(RecordSync.retiredKinds.contains(kind))
    }

    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    for kind in retired {
        await #expect(throws: BridgeError.self) { try await a.sync.publish(kind: kind, items: [(kind, list(["x"]), true)]) }
        await #expect(throws: BridgeError.self) { try await a.sync.setKind(kind, on: true) }
    }
    // Records an older Mac left in the table are dropped at the next pull,
    // and never reach the browser.
    for kind in retired {
        try await b.store.put(SyncItem(k: kind, i: kind, v: list(["x"]), t: 1, d: "old", l: true), collection: RecordSync.collection, id: "\(kind)\u{1F}\(kind)")
    }
    // And what an older Lima sends of them now is never taken in: a 6.5.11
    // Mac's settings, learned habits, container setup and sign-ins.
    let code = try #require(try await a.pairing.pairedCode())
    let credentials = try RelayCredentials(code: code), key = try RecordSync.key(code)
    let old: [SyncItem] = [
        SyncItem(k: "settings", i: "lima.theme", v: .object(["type": .string("string"), "value": .string("dark")]), t: 5, d: "old-mac"),
        SyncItem(k: "learning", i: "command", v: .object(["items": .array([])]), t: 5, d: "old-mac", l: true),
        SyncItem(k: "containers", i: "Work", v: .object(["name": .string("Work"), "color": .string("blue")]), t: 5, d: "old-mac"),
        SyncItem(k: "cookies", i: "c:work\u{1}.example.com\u{1}/\u{1}sid\u{1}", v: .object(["host": .string(".example.com"), "name": .string("sid"), "value": .string("secret")]), t: 5, d: "old-mac"),
        SyncItem(k: "containerTabs", i: "c:work", v: list(["mail"]), t: 5, d: "old-mac", l: true),
    ]
    let frames = try old.map { NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode($0), key)) }
    _ = try await b.pairing.relay.appendFrames(credentials, channel: "records", device: "old-mac", generation: UUID().uuidString, frames: frames)
    let received = try await exchange(b)
    #expect(received.map(\.k) == ["containerTabs"], "only the linked container's live pages from the older Mac")
    for kind in retired { #expect(try await b.sync.table(kind: kind).isEmpty, "\(kind) is gone") }
    let status = try await b.sync.status()
    for kind in retired { #expect(status["kinds"]?[kind] == nil, "no switch for \(kind)") }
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
    #expect(Set(heard.events).isSuperset(of: ["records (catching up)", "notebook (catching up)", "tabs (catching up)", "message (catching up)", "view (catching up)"]))
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)])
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

// MARK: Sign-ins and passwords (PrivateRecords.swift)

private func cookie(_ value: String, expiry: Double = 4_000_000_000_000) -> JSONValue {
    .object(["host": .string(".bank.example"), "name": .string("sid"), "value": .string(value), "expiry": .number(expiry)])
}
private let sid = "c:work\u{3}.bank.example\u{1}/\u{1}sid"

@discardableResult
private func take(_ mac: Mac, linked: [String] = ["c:work"], hold: Set<String> = []) async throws -> (changes: [SyncItem], fresh: [String], had: Set<String>) {
    let answer = try await mac.sync.pull(linked: linked, hold: hold)
    try await mac.sync.acknowledge(answer.token)
    return (answer.changes.filter { RecordSync.privateKinds.contains($0.k) }, answer.fresh, answer.had)
}

/// Every private record in this Mac's own log on the relay, opened with the code.
private func inLog(of mac: Mac) async throws -> [SyncItem] {
    let code = try #require(try await mac.pairing.pairedCode())
    let credentials = try RelayCredentials(code: code), key = try RecordSync.key(code)
    let mine = credentials.handle(try await mac.pairing.deviceID())
    let streams = try await mac.pairing.relay.readAll(credentials, channel: "records", cursors: [:]).filter { $0.device == mine }
    return try streams.flatMap { NotebookSync.unframe($0.frames).records }
        .map { try JSONDecoder().decode(SyncItem.self, from: try NotebookSync.open($0, key)) }.filter { RecordSync.privateKinds.contains($0.k) }
}

@Test func signInsStayHereUntilBothMacsShareThem() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    #expect(try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), nil)]) == 0, "off: nothing is sent")
    #expect(try await inLog(of: a).isEmpty)
    await #expect(throws: BridgeError.self, "never through the ordinary way") { try await a.sync.publish(kind: "signIns", items: [(sid, cookie("one"), false)]) }

    try await a.sync.setKind("signIns", on: true)
    #expect(try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), nil)]) == 1)
    #expect(try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), nil)]) == 0, "the same again isn't sent")
    #expect(try await take(b).changes.isEmpty, "B's switch is off: B takes nothing in")
    #expect(try await b.sync.privateTable().isEmpty)

    // Turned on later, B still gets what A sent before.
    try await b.sync.setKind("signIns", on: true)
    #expect(try await take(b, linked: ["c:home"]).changes.isEmpty, "only for containers linked here")
    let got = try await take(b)
    #expect(got.changes.map(\.v) == [cookie("one")] && got.fresh == ["signIns\u{1F}c:work"] && got.had.isEmpty)
    #expect(try await take(b).fresh.isEmpty, "taken in once")

    // The relay and the store's file name nothing.
    let relayed = TestRelays.memory(for: a.sync.folder).everything
    #expect(relayed.range(of: Data("bank.example".utf8)) == nil)
    let rows = try await b.sync.privateStore().info(collection: RecordSync.collection).map(\.id)
    #expect(rows.count == 1 && !rows[0].contains("bank") && !rows[0].contains("signIns"))
    #expect(try await b.sync.table().values.allSatisfy { !RecordSync.privateKinds.contains($0.k) }, "never in the store Lima backs up")
}

@Test func aSignOutTravelsAndAnOlderChangeDoesntUndoIt() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    for mac in [a, b] { try await mac.sync.setKind("signIns", on: true) }
    let start = Date().timeIntervalSince1970 * 1000 - 60_000
    try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), start)])
    try await take(b)
    // Missing from what's sent isn't a sign-out; only `gone` is.
    #expect(try await b.sync.publishPrivate(kind: "signIns", items: []) == 0)
    #expect(try await b.sync.publishPrivate(kind: "signIns", items: [], gone: [(sid, start + 10_000), ("c:work\u{3}unknown", nil)]) == 1)
    // A changed it before B signed out, and sends that later.
    try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("two"), start + 5_000)])
    let atA = try await take(a)
    #expect(atA.changes.count == 1 && atA.changes[0].v == nil && atA.had.count == 1, "A signs out: it had shared this one")
    #expect(try await take(b).changes.isEmpty)
}

@Test func turningSharingOffOrUnlinkingClearsThisMacsCopyFromTheServer() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    for mac in [a, b] { for kind in ["signIns", "passwords"] { try await mac.sync.setKind(kind, on: true) } }
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)])
    try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), nil)])
    try await a.sync.publishPrivate(kind: "passwords", items: [("c:work\u{3}login", .object(["password": .string("pw")]), nil)])
    try await take(b)

    try await a.sync.setKind("signIns", on: false)
    #expect(try await inLog(of: a).map(\.k) == ["passwords"], "A's log on the relay no longer holds its sign-ins")
    let later = try await take(b)
    #expect(later.changes.isEmpty, "and nothing is removed on B")
    #expect(try await b.sync.privateTable().count == 2)

    // Unlinking the container does the same for its passwords.
    try await take(a, linked: [])
    #expect(try await inLog(of: a).isEmpty)
    #expect(try await take(b).changes.isEmpty)
    // B turns sync off: nothing is left in its store.
    try await b.sync.unpair()
    #expect(try await b.sync.privateStore().info(collection: RecordSync.collection).isEmpty)
    #expect(try await b.sync.isOn("signIns") == false, "and sharing is off when sync comes back")
}

@Test func aSwitchTurnedOffWhileTheServerIsAwayClearsItOnceItsBack() async throws {
    let (root, a, _) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    let relay = TestRelays.memory(for: root.appendingPathComponent("CloudDocs").appendingPathComponent("Lima Notebook Sync"))
    try await a.sync.setKind("signIns", on: true)
    try await a.sync.publish(kind: "macs", items: [("mac-a", named("Studio"), false)])
    relay.offline = true
    // A change made while the relay is away waits here…
    await #expect(throws: (any Error).self) { try await a.sync.publishPrivate(kind: "signIns", items: [(sid, cookie("one"), nil)]) }
    relay.offline = false
    // …and goes at the next sync.
    try await take(a)
    #expect(try await inLog(of: a).map(\.v) == [cookie("one")])
    relay.offline = true
    try await a.sync.setKind("signIns", on: false)
    relay.offline = false
    #expect(try await inLog(of: a).count == 1)
    try await take(a)
    #expect(try await inLog(of: a).isEmpty)
}

@Test func passwordsHeldWhileLockedComeLaterWithTheirRemovals() async throws {
    let (root, a, b) = try await paired()
    defer { try? FileManager.default.removeItem(at: root) }
    for mac in [a, b] { try await mac.sync.setKind("passwords", on: true) }
    let one = "c:work\u{3}one", two = "c:work\u{3}two", pw = JSONValue.object(["password": .string("pw")])
    try await a.sync.publishPrivate(kind: "passwords", items: [(one, pw, nil)])
    try await take(b)
    try await a.sync.publishPrivate(kind: "passwords", items: [(two, pw, nil)], gone: [(one, nil)])
    #expect(try await take(b, hold: ["passwords"]).changes.isEmpty, "B's Primary Password is locked")
    let unlocked = try await take(b)
    #expect(unlocked.changes.map(\.i) == [one, two] && unlocked.changes[0].v == nil)
    #expect(unlocked.had == ["passwords\u{1F}\(one)"])
}

// MARK: Lima for iPhone's tabs (phone/LimaPhone/Sync/PhoneTabs.swift)

@Test func theRecordsKeyIsTheOneThePhoneDerives() throws {
    // The same value as phone/LimaPhoneTests/PhoneTabsTests and phone/scripts/relay_crypto.py.
    let key = try RecordSync.key("7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a")
    #expect(key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined() == "05211c601b964a594ab8fbffc6e2bd39c6881195b82312c561969880195fc2f6")
}

@Test func aPhonesTreeInItsOwnLogReachesAMacAndItsTombstoneToo() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let a = try mac(root, "a", folder: folder)
    let code = try await a.pairing.pair(code: nil)
    let credentials = try RelayCredentials(code: code), key = try RecordSync.key(code)
    let relay = TestRelays.memory(for: a.sync.folder)
    let channel = "c:\u{2}phone\u{1}" + credentials.handle("iphone-1")
    let escaped = #"c:\u0002phone\u0001"# + credentials.handle("iphone-1")
    // As the phone writes it: its own JSON, sealed and framed, in the log for "<device>.tabs".
    func put(_ record: String) async throws {
        let frame = NotebookSync.frame(try NotebookSync.seal(Data(record.utf8), key))
        try await relay.append(credentials, channel: credentials.channel("records"), device: credentials.handle("iphone-1.tabs"), generation: "g1", frames: frame)
    }
    let tabs = #"{"items":[{"key":"https:\/\/example.org\/a","path":[],"title":"A","url":"https:\/\/example.org\/a"}],"removed":[]}"#
    try await put(#"{"d":"iphone-1","i":"\#(escaped)","k":"containerTabs","l":true,"t":1000,"v":\#(tabs)}"#)
    let changes = try await exchange(a)
    #expect(changes.count == 1 && changes[0].i == channel && keys(changes[0].v) == ["https://example.org/a"])
    try await put(#"{"d":"iphone-1","i":"\#(escaped)","k":"containerTabs","l":true,"t":2000}"#)
    let gone = try await exchange(a)
    #expect(gone.count == 1 && gone[0].v == nil, "the phone turning its tabs off reaches the Mac as a tombstone")
}

@Test func aPairedIPhoneCountsOnceAndApartFromMacs() throws {
    let credentials = try RelayCredentials(code: "7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a")
    let records = [
        SyncItem(k: "macs", i: "mac-a", v: .object(["device": .string("Mac")]), t: 1, d: "mac-a"),
        SyncItem(k: "macs", i: "mac-b", v: .object(["device": .string("Mac")]), t: 1, d: "mac-b"),
        SyncItem(k: "macs", i: "iphone-1", v: .object(["device": .string("iPhone")]), t: 1, d: "iphone-1"),
        SyncItem(k: "cookbook", i: "r1", v: nil, t: 1, d: "iphone-1"),
    ]
    let handles = ["mac-a", "mac-b", "iphone-1", "iphone-1.tabs"].map { credentials.handle($0) }
    let counted = RecordSync.countDevices(handles, mine: credentials.handle("mac-a"), devices: records, credentials)
    #expect(counted.macs == 1)
    #expect(counted.phones == 1)
}
