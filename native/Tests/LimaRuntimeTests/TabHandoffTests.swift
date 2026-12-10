import CryptoKit
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// Events a HandoffService emitted, to wait on.
private actor Events {
    var list: [(String, JSONValue)] = []
    func add(_ name: String, _ data: JSONValue) { list.append((name, data)) }
    func first(_ name: String, timeout: Double = 5) async -> JSONValue? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = list.first(where: { $0.0 == name }) { return found.1 }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return nil
    }
}

/// The hub's transport, keeping what it sent (to replay or tamper with).
private final class Recording: HandoffTransport, @unchecked Sendable {
    let inner: HandoffTransport
    private let lock = NSLock()
    private var sent: [Data] = []
    init(_ inner: HandoffTransport) { self.inner = inner }
    func start(id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void) { inner.start(id: id, name: name, events: events) }
    func stop() { inner.stop() }
    func send(_ data: Data, to peer: String) throws { lock.withLock { sent.append(data) }; try inner.send(data, to: peer) }
    func last(_ type: String) -> Data? {
        lock.withLock { sent.last { (try? HandoffEnvelope.decode($0))?.type == type } }
    }
}

private func waitUntil(_ timeout: Double = 5, _ condition: () async -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return true }
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return false
}

private func nearbyIds(_ runtime: Runtime) async -> [String] {
    (await call(runtime, "handoff.status").result?["nearby"]?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
}

@Test func messagesHaveOneVersionedSignedFormat() throws {
    var envelope = HandoffEnvelope(type: "tabs", from: "A", to: "B", id: "m1", at: 1_700_000_000_000, name: "Studio", sealed: "abc")
    let key = Curve25519.Signing.PrivateKey()
    try HandoffCrypto.sign(&envelope, with: key)
    let decoded = try HandoffEnvelope.decode(try envelope.encoded())
    #expect(decoded == envelope)
    #expect(HandoffCrypto.verify(decoded, signingKey: key.publicKey.rawRepresentation))
    // Every field is signed: a changed recipient, time or payload fails.
    for change in [{ (e: inout HandoffEnvelope) in e.to = "C" }, { $0.at += 1 }, { $0.sealed = "abd" }, { $0.type = "hello" }] {
        var altered = decoded
        change(&altered)
        #expect(!HandoffCrypto.verify(altered, signingKey: key.publicKey.rawRepresentation))
    }
    #expect(!HandoffCrypto.verify(decoded, signingKey: Curve25519.Signing.PrivateKey().publicKey.rawRepresentation))
    var future = envelope
    future.v = 2
    #expect(throws: BridgeError.self) { try HandoffEnvelope.decode(try future.encoded()) }
    #expect(throws: BridgeError.self) { try HandoffEnvelope.decode(Data(count: HandoffTabs.maxMessageBytes + 1)) }
}

@Test func onlyWebPagesWithSaneStateAreSent() throws {
    let item = HandoffTabs.Item(url: "https://example.com/a", title: "A", scroll: "0,1200",
                                formdata: .object(["id": .object(["name": .string("Ada")])]), container: "Work")
    let tabs = try HandoffTabs(sender: "Mac", folder: "", items: [item]).validated()
    #expect(tabs.folder == nil && tabs.items[0].scroll == "0,1200" && tabs.items[0].container == "Work")
    var odd = item
    odd.scroll = "javascript:1"
    #expect(try HandoffTabs(sender: "Mac", items: [odd]).validated().items[0].scroll == nil)
    var local = item
    local.url = "file:///etc/passwd"
    #expect(throws: BridgeError.self) { try HandoffTabs(sender: "Mac", items: [local]).validated() }
    #expect(throws: BridgeError.self) { try HandoffTabs(sender: "Mac", items: []).validated() }
    #expect(throws: BridgeError.self) { try HandoffTabs(sender: "Mac", items: Array(repeating: item, count: 201)).validated() }
}

@Test func bothMacsWorkOutTheSamePairingCodeAndKey() throws {
    let a = HandoffIdentity.make(), b = HandoffIdentity.make(), c = HandoffIdentity.make()
    let keys = { (identity: HandoffIdentity) in ((try! identity.signingKey.publicKey.rawRepresentation), (try! identity.agreementKey.publicKey.rawRepresentation)) }
    let code = HandoffCrypto.pairingCode(keys(a), keys(b))
    #expect(code == HandoffCrypto.pairingCode(keys(b), keys(a)))
    #expect(code.range(of: #"^\d{3} \d{3}$"#, options: .regularExpression) != nil)
    #expect(code != HandoffCrypto.pairingCode(keys(a), keys(c)))
    let ab = try HandoffCrypto.sharedKey(mine: try a.agreementKey, theirs: keys(b).1, ids: (a.id, b.id))
    let ba = try HandoffCrypto.sharedKey(mine: try b.agreementKey, theirs: keys(a).1, ids: (b.id, a.id))
    let sealed = try HandoffCrypto.seal(Data("tabs".utf8), key: ab)
    #expect(try HandoffCrypto.open(sealed, key: ba) == Data("tabs".utf8))
    // A third Mac's key can't open it, and a changed byte fails.
    let ca = try HandoffCrypto.sharedKey(mine: try c.agreementKey, theirs: keys(a).1, ids: (c.id, a.id))
    #expect(throws: (any Error).self) { try HandoffCrypto.open(sealed, key: ca) }
    var bytes = Data(base64Encoded: sealed)!
    bytes[bytes.count / 2] ^= 0x01
    #expect(throws: (any Error).self) { try HandoffCrypto.open(bytes.base64EncodedString(), key: ba) }
}

@Test(.timeLimit(.minutes(2))) func twoRuntimesPairAndHandTabsOverTheLoopback() async throws {
    let hub = LoopbackHub()
    let (one, dirOne) = try await openRuntime()
    let (two, dirTwo) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dirOne); try? FileManager.default.removeItem(at: dirTwo) }
    let eventsOne = Events(), eventsTwo = Events()
    let wire = Recording(hub.transport())
    one.handoff = HandoffService(store: one.store, name: "Studio", makeTransport: { wire }) { name, data in Task { await eventsOne.add(name, data) } }
    two.handoff = HandoffService(store: two.store, name: "Liam's MacBook", makeTransport: hub.transport) { name, data in Task { await eventsTwo.add(name, data) } }
    // Off until you turn it on: nothing is visible before.
    #expect(await call(one, "handoff.status").result?["running"]?.boolValue == false)
    #expect(await call(one, "handoff.setEnabled", ["enabled": .bool(true)]).ok)
    #expect(await call(two, "handoff.setEnabled", ["enabled": .bool(true)]).ok)
    let idOne = try await one.handoff.me().id, idTwo = try await two.handoff.me().id
    let met = await waitUntil {
        let seenByOne = await nearbyIds(one), seenByTwo = await nearbyIds(two)
        return seenByOne.contains(idTwo) && seenByTwo.contains(idOne)
    }
    #expect(met)
    // Sending before pairing is refused.
    let tabs: JSONValue = .object(["sender": .string("x"), "folder": .string("Trip"), "items": .array([
        .object(["url": .string("https://example.com/form"), "title": .string("Form"), "scroll": .string("0,900"),
                 "formdata": .object(["id": .object(["name": .string("Ada")]), "url": .string("https://example.com/form")]), "container": .string("Work")]),
        .object(["url": .string("https://example.com/b"), "title": .string("B")]),
    ])])
    #expect(await call(one, "handoff.send", ["peer": .string(idTwo), "tabs": tabs]).error?.code == .badRequest)
    // Pairing: both Macs show the same code; the second Mac accepts.
    let code = try #require(await call(one, "handoff.pair", ["peer": .string(idTwo)]).result?["code"]?.stringValue)
    let request = try #require(await eventsTwo.first("handoff.pairRequest"))
    #expect(request["code"]?.stringValue == code && request["name"]?.stringValue == "Studio")
    #expect(await call(two, "handoff.answerPair", ["peer": .string(idOne), "accept": .bool(true)]).ok)
    #expect(await eventsOne.first("handoff.paired")?["name"]?.stringValue == "Liam's MacBook")
    // Kept with their public keys in the encrypted store.
    let pairedOne = try await one.handoff.paired()
    #expect(pairedOne.map(\.id) == [idTwo] && pairedOne[0].signingKey.count == 32)
    #expect(try await one.store.get([HandoffPeer].self, collection: HandoffService.collection, id: "peers")?.count == 1)
    #expect(try await two.handoff.paired().map(\.id) == [idOne])
    // Tabs arrive whole: scroll, form contents and container.
    #expect(await call(one, "handoff.send", ["peer": .string(idTwo), "tabs": tabs]).result?["sent"]?.doubleValue == 2)
    let received = try #require(await eventsTwo.first("handoff.received"))
    #expect(received["name"]?.stringValue == "Studio")
    let sent = try received["tabs"]!.decode(as: HandoffTabs.self)
    #expect(sent.folder == "Trip" && sent.sender == "Studio" && sent.items.count == 2)
    #expect(sent.items[0].scroll == "0,900" && sent.items[0].container == "Work" && sent.items[0].formdata?["id"]?["name"]?.stringValue == "Ada")
    // The same message again, or changed on the way, is refused.
    let message = try #require(wire.last("tabs"))
    await #expect(throws: BridgeError.self) { try await two.handoff.receive(message, from: idOne) }
    var tampered = try HandoffEnvelope.decode(message)
    tampered.id = UUID().uuidString
    await #expect(throws: BridgeError.self) { try await two.handoff.receive(try tampered.encoded(), from: idOne) }
    // A Mac that isn't paired can't send, even signing properly.
    let stranger = HandoffIdentity.make()
    var forged = HandoffEnvelope(type: "tabs", from: idOne, to: idTwo, id: UUID().uuidString, at: (Date().timeIntervalSince1970 * 1000).rounded(), sealed: "AAAA")
    try HandoffCrypto.sign(&forged, with: try stranger.signingKey)
    await #expect(throws: BridgeError.self) { try await two.handoff.receive(try forged.encoded(), from: idOne) }
    // Forgetting a Mac ends it.
    #expect(await call(two, "handoff.forget", ["peer": .string(idOne)]).ok)
    #expect(try await two.handoff.paired().isEmpty)
    // Only Lima's windows reach Handoff.
    #expect(await call(one, "handoff.send", ["peer": .string(idTwo), "tabs": tabs], origin: .mcp).error?.code == .notAuthorized)
    await one.handoff.stop()
    await two.handoff.stop()
}

@Test(.timeLimit(.minutes(1))) func theFolderStandInConnectsTwoTransports() async throws {
    let folder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-handoff-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let a = FolderLoopbackTransport(directory: folder), b = FolderLoopbackTransport(directory: folder)
    let got = Events()
    a.start(id: "A", name: "Mac A") { event in if case .found(let peer, _) = event { Task { await got.add("a-found", .string(peer)) } } }
    b.start(id: "B", name: "Mac B") { event in
        switch event {
        case .found(let peer, _): Task { await got.add("b-found", .string(peer)) }
        case .received(let data, let from): Task { await got.add("b-received", .string("\(from):\(String(decoding: data, as: UTF8.self))")) }
        default: break
        }
    }
    #expect(await got.first("a-found")?.stringValue == "B")
    #expect(await got.first("b-found")?.stringValue == "A")
    try a.send(Data("hello".utf8), to: "B")
    #expect(await got.first("b-received")?.stringValue == "A:hello")
    a.stop()
    b.stop()
}
