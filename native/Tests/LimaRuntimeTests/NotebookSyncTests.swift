import Foundation
import LimaProtocol
import LimaStorage
import Testing
@testable import LimaRuntime

/// Two Macs: their own stores, one shared "iCloud Drive" folder.
private func mac(_ root: URL, _ name: String, folder: URL, account: String = "same-account") throws -> NotebookSync {
    let dir = root.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    return NotebookSync(store: store, folder: folder, relay: TestRelays.relay(for: folder, account: account))
}

private func sandbox() throws -> (root: URL, folder: URL) {
    let root = TestEnvironment.freshDirectory()
    // The parent stands in for iCloud Drive itself; the sync folder is made on enable.
    let drive = root.appendingPathComponent("CloudDocs")
    try FileManager.default.createDirectory(at: drive, withIntermediateDirectories: true)
    return (root, drive.appendingPathComponent("Lima Notebook Sync"))
}

private func record(_ note: String, _ update: String, title: String? = nil) -> SyncRecord {
    SyncRecord(n: note, u: update, t: title, a: 0, d: "")
}

@Test func syncCodesAreReadForgivinglyAndDeriveOneKey() throws {
    let code = NotebookSync.newCode()
    #expect(code.count == 26 + 5)
    #expect(try NotebookSync.normalize(code.lowercased().replacingOccurrences(of: "-", with: " ")) == code.replacingOccurrences(of: "-", with: ""))
    // O for 0 and I or L for 1, as people misread them.
    #expect(try NotebookSync.normalize("0000011111" + String(repeating: "A", count: 16)) == NotebookSync.normalize("OOOOOILIIL" + String(repeating: "a", count: 16)))
    #expect(throws: NotebookSyncError.self) { try NotebookSync.normalize("too short") }
    let sealed = try NotebookSync.seal(Data("hello".utf8), NotebookSync.key(code))
    #expect(try NotebookSync.open(sealed, NotebookSync.key(code.lowercased())) == Data("hello".utf8))
    #expect(throws: (any Error).self) { try NotebookSync.open(sealed, NotebookSync.key(NotebookSync.newCode())) }
}

@Test func aSecondMacJoinsOnlyWithTheFirstMacsCodeAndTheSameICloudAccount() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let first = try mac(root, "first", folder: folder), second = try mac(root, "second", folder: folder)
    let stranger = try mac(root, "stranger", folder: folder, account: "someone-else")
    let code = try await first.enable(code: nil)
    // Turning it on again keeps the same code.
    #expect(try await first.enable(code: nil) == code)
    await #expect(throws: NotebookSyncError.wrongCode) { _ = try await second.enable(code: NotebookSync.newCode()) }
    await #expect(throws: NotebookSyncError.otherAccount) { _ = try await stranger.enable(code: code) }
    #expect(try await second.enable(code: code.lowercased()) == code)
    // The relay holds nothing readable: not the key check, not the account.
    let relayed = TestRelays.memory(for: folder).everything
    #expect(relayed.range(of: Data("Lima sync pairing".utf8)) == nil && relayed.range(of: Data("same-account".utf8)) == nil)
    #expect(!FileManager.default.fileExists(atPath: folder.path), "nothing goes to iCloud Drive")
}

@Test func withoutAnICloudAccountAMacCantPair() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = try EncryptedStore(directory: root.appendingPathComponent("s"), keyProvider: FileKeyProvider(url: root.appendingPathComponent("k")))
    let signedOut = NotebookSync(store: store, folder: folder, relay: SyncRelay(transport: TestRelays.memory(for: folder), account: FixedICloudAccount(answer: .signedOut)))
    await #expect(throws: NotebookSyncError.noAccount) { _ = try await signedOut.enable(code: nil) }
    let unchecked = NotebookSync(store: store, folder: folder, relay: SyncRelay(transport: TestRelays.memory(for: folder),
                                                                                  account: FixedICloudAccount(answer: .unavailable("no entitlement"))))
    await #expect(throws: NotebookSyncError.accountUnchecked("no entitlement")) { _ = try await unchecked.enable(code: nil) }
}

@Test func whatOneMacPushesTheOtherPullsOnceAcknowledged() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    let first = try mac(root, "first", folder: folder), second = try mac(root, "second", folder: folder)
    let code = try await first.enable(code: nil)
    _ = try await second.enable(code: code)
    try await first.push([record("n1", "AQID", title: "Lisbon itinerary"), record("n2", "BAUG")])
    let mine = try await first.pull()
    #expect(mine.records.isEmpty, "a Mac never reads its own log")
    let pulled = try await second.pull()
    #expect(pulled.records.map(\.n) == ["n1", "n2"])
    #expect(pulled.records.first?.t == "Lisbon itinerary")
    // Until acknowledged, the same records come again (a failed merge loses nothing).
    #expect(try await second.pull().records.count == 2)
    try await second.acknowledge(pulled.cursors)
    #expect(try await second.pull().records.isEmpty)
    try await first.push([record("n1", "BwgJ")])
    #expect(try await second.pull().records.map(\.u) == ["BwgJ"])
    // The relay holds only sealed bytes.
    let relayed = TestRelays.memory(for: folder).everything
    #expect(relayed.range(of: Data("Lisbon".utf8)) == nil && relayed.range(of: Data("AQID".utf8)) == nil)
    // Compacted: a new generation, read from the start (Yjs ignores what it has).
    try await second.acknowledge(try await second.pull().cursors)
    try await first.compact([record("n1", "AwQ")])
    #expect(try await second.pull().records.map(\.u) == ["AwQ"])
    // The relay unreachable: a push fails plainly, and nothing is lost.
    TestRelays.memory(for: folder).offline = true
    await #expect(throws: NotebookSyncError.self) { try await first.push([record("n3", "CQ")]) }
    TestRelays.memory(for: folder).offline = false
}

/// A Mac's iCloud Drive log, as Lima 6.4 wrote it.
private func legacyLog(_ records: [SyncRecord], code: String, generation: String = "gen-legacy") throws -> Data {
    var data = NotebookSync.header(generation: generation)
    for record in records { data += NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode(record), NotebookSync.key(code))) }
    return data
}

@Test func macsPairedThroughICloudDriveMoveToTheRelayAndReadWhatsLeftThere() async throws {
    let (root, folder) = try sandbox()
    defer { try? FileManager.default.removeItem(at: root) }
    // Lima 6.4: two Macs paired through iCloud Drive; "old" hasn't updated yet.
    let code = NotebookSync.newCode()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try NotebookSync.seal(NotebookSync.checkText, try NotebookSync.key(code)).write(to: folder.appendingPathComponent("key.check"))
    let whole = try legacyLog([record("n1", "AQ"), record("n1", "Ag")], code: code)
    let oldLog = folder.appendingPathComponent("OLD-MAC.limasync")
    // iCloud has delivered only part of the second record.
    try whole.prefix(whole.count - 5).write(to: oldLog)
    let dir = root.appendingPathComponent("updated")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    var saved = NotebookSyncSettings(enabled: true, code: code)
    saved.cursors = [:]
    try await store.put(saved, collection: "settings", id: NotebookSync.settingsID)
    let updated = NotebookSync(store: store, folder: folder, relay: TestRelays.relay(for: folder))
    // The first pull moves the pairing to the relay, and reads the old Mac's log up to its last whole record.
    let partial = try await updated.pull()
    #expect(partial.records.map(\.u) == ["AQ"])
    #expect(try await updated.settings().relayPaired)
    try await updated.acknowledge(partial.cursors)
    try whole.write(to: oldLog)
    let rest = try await updated.pull()
    #expect(rest.records.map(\.u) == ["Ag"])
    try await updated.acknowledge(rest.cursors)
    // The old Mac updates: it joins the relay pairing with the same code.
    let old = try mac(root, "old", folder: folder)
    #expect(try await old.enable(code: code) == code)
    try await old.push([record("n2", "Aw")])
    // Every Mac moved: its iCloud Drive log is read no more, and the old files go.
    try FileManager.default.removeItem(at: oldLog)
    #expect(try await updated.pull().records.map(\.u) == ["Aw"])
    #expect(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("key.check").path))
}

@Test func exportsOpenOnlyWithTheirCode() throws {
    let root = TestEnvironment.freshDirectory()
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let file = root.appendingPathComponent("Notebook.limanotebook")
    let code = NotebookSync.newCode()
    try NotebookSync.export([record("n1", "AQID", title: "One"), record("n2", "BAUG", title: "Two")], code: code, to: file)
    #expect(try NotebookSync.importFile(file, code: code).map(\.t) == ["One", "Two"])
    #expect(throws: (any Error).self) { try NotebookSync.importFile(file, code: NotebookSync.newCode()) }
}

@Test(.timeLimit(.minutes(1))) func theJournalAndSyncAnswerOnlyLimaItself() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await runtime.notes.create(title: "Plan", kind: .classic, markdown: "One")
    #expect(await call(runtime, "notes.crdt.get", ["id": .string(note.id)]).result == .null)
    #expect(await call(runtime, "notes.crdt.append", ["id": .string(note.id), "update": .string("AQ")]).result?["count"]?.doubleValue == 1)
    #expect(await call(runtime, "notes.crdt.append", ["id": .string(note.id), "update": .string("Ag")]).result?["count"]?.doubleValue == 2)
    #expect(await call(runtime, "notes.crdt.get", ["id": .string(note.id)]).result?["updates"]?.arrayValue?.count == 2)
    // The editor's unsaved edits wait as pending until their save lands.
    #expect(await call(runtime, "notes.crdt.append", ["id": .string(note.id), "update": .string("Bw"), "pending": .bool(true)]).ok)
    #expect(await call(runtime, "notes.crdt.append", ["id": .string(note.id), "update": .string("Cw"), "pending": .bool(true)]).ok)
    #expect(await call(runtime, "notes.crdt.get", ["id": .string(note.id)]).result?["pending"]?.arrayValue?.count == 2)
    #expect(await call(runtime, "notes.crdt.commit", ["id": .string(note.id), "updates": .array([.string("Bw"), .string("Zz")]), "revision": .number(3)]).ok)
    // Committing twice is harmless.
    #expect(await call(runtime, "notes.crdt.commit", ["id": .string(note.id), "updates": .array([.string("Bw")])]).ok)
    var journal = await call(runtime, "notes.crdt.get", ["id": .string(note.id)]).result
    #expect(journal?["updates"]?.arrayValue == [.string("AQ"), .string("Ag"), .string("Bw")])
    #expect(journal?["pending"]?.arrayValue == [.string("Cw")] && journal?["revision"]?.doubleValue == 3)
    #expect(await call(runtime, "notes.crdt.replace", ["id": .string(note.id), "state": .string("Aw"), "pushed": .string("AA")]).ok)
    journal = await call(runtime, "notes.crdt.get", ["id": .string(note.id)]).result
    #expect(journal?["updates"]?.arrayValue == [.string("Aw")] && journal?["pushed"]?.stringValue == "AA")
    #expect(journal?["pending"]?.arrayValue == [.string("Cw")], "compacting keeps unsaved edits")
    // Connected apps and Shortcuts never reach the journal or sync.
    for method in ["notes.crdt.get", "notes.crdt.append", "notes.sync.status", "notes.sync.enable", "notes.sync.pull", "notes.sync.code"] {
        #expect(await call(runtime, method, ["id": .string(note.id), "update": .string("AQ")], origin: .mcp).error?.code == .notAuthorized, "\(method)")
    }
    // Sync is off until you turn it on.
    #expect(await call(runtime, "notes.sync.status").result?["enabled"]?.boolValue == false)
    #expect(await call(runtime, "notes.sync.push", ["records": .array([.object(["n": .string(note.id), "u": .string("AQ")])])]).error != nil)
    // A note another Mac made keeps its id here.
    let adopted = await call(runtime, "notes.sync.adopt", ["id": .string("remote-1"), "title": .string("From the other Mac"), "markdown": .string("Hi")])
    #expect(adopted.result?["id"]?.stringValue == "remote-1")
    #expect(try await runtime.notes.get("remote-1").markdown == "Hi")
}
