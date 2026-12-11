import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage
import MultipeerConnectivity

// MARK: Hand tabs between Macs, peer to peer
//
// Off until you turn it on (Settings → Browsing → Send Tabs to Your Macs).
// While it's on and Lima is open, this Mac is visible to your other Macs
// nearby over Multipeer Connectivity (Wi-Fi or peer-to-peer Wi-Fi and
// Bluetooth; no server and no account), whose session encryption is
// required. On top of that every message is signed with this Mac's own
// Ed25519 key, and tabs are sealed (ChaChaPoly) with a key agreed between
// the two Macs' X25519 keys, so only a paired Mac can read them or send them.
//
// Pairing happens once: the Mac that asks and the Mac that's asked both
// show the same six-digit code, worked out from both Macs' public keys, and
// you accept on the second Mac when the codes match. Each Mac then keeps the
// other's name and public keys in Lima's encrypted store; nothing goes in
// the Keychain. This Mac's private keys are in the encrypted store too.
//
// What's sent: each tab's address, title, scroll position and form
// contents (SessionStore's), and its container's name. The browser shows
// "Sam's MacBook sent 3 tabs" with Open (LimaTabHandoff).

/// What the transport reports.
enum HandoffTransportEvent: Sendable {
    case found(peer: String, name: String)
    case lost(peer: String)
    case received(Data, from: String)
}

/// Moves opaque messages between nearby Macs. `peer` is the other Mac's
/// device id (each transport advertises it).
protocol HandoffTransport: AnyObject, Sendable {
    func start(id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void)
    func stop()
    func send(_ data: Data, to peer: String) throws
}

// MARK: Wire format

/// One message, as JSON. Every message is signed by its sender over
/// `signedBytes`; `tabs` carry their payload sealed for the one recipient.
struct HandoffEnvelope: Codable, Equatable, Sendable {
    static let version = 1
    var v: Int = HandoffEnvelope.version
    /// "hello", "pair-request", "pair-accept", "pair-decline" or "tabs".
    var type: String
    var from: String
    var to: String?
    var id: String
    /// Milliseconds since 1970.
    var at: Double
    var name: String?
    var signingKey: String?
    var agreementKey: String?
    var sealed: String?
    var signature: String?

    var signedBytes: Data {
        let fields: [String] = ["lima-handoff", String(v), type, from, to ?? "", id, String(Int64(at)), name ?? "", signingKey ?? "", agreementKey ?? "", sealed ?? ""]
        return Data(fields.joined(separator: "\n").utf8)
    }

    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    static func decode(_ data: Data) throws -> HandoffEnvelope {
        guard data.count <= HandoffTabs.maxMessageBytes else { throw BridgeError(.badRequest, "That message is too large.") }
        let envelope = try JSONDecoder().decode(HandoffEnvelope.self, from: data)
        guard envelope.v == version else { throw BridgeError(.badRequest, "That Mac runs a different Lima.") }
        return envelope
    }
}

/// The sealed payload of a `tabs` message.
struct HandoffTabs: Codable, Equatable, Sendable {
    struct Item: Codable, Equatable, Sendable {
        var url: String
        var title: String
        /// SessionStore's "x,y".
        var scroll: String?
        /// SessionStore's form data ({ id, xpath, url }).
        var formdata: JSONValue?
        var container: String?
    }
    var sender: String
    var folder: String?
    var items: [Item]

    static let maxItems = 200
    static let maxMessageBytes = 4_000_000

    func validated() throws -> HandoffTabs {
        guard !items.isEmpty, items.count <= Self.maxItems else { throw BridgeError(.badRequest, "Send from 1 to \(Self.maxItems) tabs.") }
        var out = self
        out.sender = String(sender.prefix(80))
        out.folder = folder.map { String($0.prefix(120)) }.flatMap { $0.isEmpty ? nil : $0 }
        out.items = try items.map { item in
            guard let url = URL(string: item.url), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil, item.url.count <= 8_000 else {
                throw BridgeError(.badRequest, "Only web pages can be sent.")
            }
            var item = item
            item.title = String(item.title.prefix(300))
            item.container = item.container.map { String($0.prefix(60)) }
            if let scroll = item.scroll, scroll.range(of: #"^\d{1,7},\d{1,8}$"#, options: .regularExpression) == nil { item.scroll = nil }
            return item
        }
        return out
    }
}

/// A Mac's public half: its device id, name and keys.
struct HandoffPeer: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var signingKey: Data
    var agreementKey: Data
    var pairedAt: Double
}

/// This Mac's keys, kept in the encrypted store (never the Keychain).
struct HandoffIdentity: Codable, Sendable {
    var id: String
    var signing: Data
    var agreement: Data

    static func make() -> HandoffIdentity {
        HandoffIdentity(id: UUID().uuidString, signing: Curve25519.Signing.PrivateKey().rawRepresentation,
                        agreement: Curve25519.KeyAgreement.PrivateKey().rawRepresentation)
    }

    var signingKey: Curve25519.Signing.PrivateKey { get throws { try .init(rawRepresentation: signing) } }
    var agreementKey: Curve25519.KeyAgreement.PrivateKey { get throws { try .init(rawRepresentation: agreement) } }
}

enum HandoffCrypto {
    /// The six digits both Macs show while pairing: the same on both,
    /// from both Macs' public keys in a fixed order.
    static func pairingCode(_ a: (signing: Data, agreement: Data), _ b: (signing: Data, agreement: Data)) -> String {
        let one = a.signing + a.agreement, two = b.signing + b.agreement
        let ordered = one.lexicographicallyPrecedes(two) ? one + two : two + one
        let digest = Array(SHA256.hash(data: Data("lima-handoff-pair".utf8) + ordered))
        let number = (UInt32(digest[0]) << 24 | UInt32(digest[1]) << 16 | UInt32(digest[2]) << 8 | UInt32(digest[3])) % 1_000_000
        let digits = String(format: "%06u", number)
        return "\(digits.prefix(3)) \(digits.suffix(3))"
    }

    /// The key two Macs share: X25519, then HKDF-SHA256 bound to both ids.
    static func sharedKey(mine: Curve25519.KeyAgreement.PrivateKey, theirs: Data, ids: (String, String)) throws -> SymmetricKey {
        let secret = try mine.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: theirs))
        let info = [ids.0, ids.1].sorted().joined(separator: "|")
        return secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("lima-handoff-v1".utf8), sharedInfo: Data(info.utf8), outputByteCount: 32)
    }

    static func seal(_ payload: Data, key: SymmetricKey) throws -> String {
        try ChaChaPoly.seal(payload, using: key).combined.base64EncodedString()
    }

    static func open(_ sealed: String, key: SymmetricKey) throws -> Data {
        guard let data = Data(base64Encoded: sealed) else { throw BridgeError(.badRequest, "That message is damaged.") }
        return try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key)
    }

    static func sign(_ envelope: inout HandoffEnvelope, with key: Curve25519.Signing.PrivateKey) throws {
        envelope.signature = try key.signature(for: envelope.signedBytes).base64EncodedString()
    }

    static func verify(_ envelope: HandoffEnvelope, signingKey: Data) -> Bool {
        guard let signature = envelope.signature.flatMap({ Data(base64Encoded: $0) }),
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: signingKey) else { return false }
        return key.isValidSignature(signature, for: envelope.signedBytes)
    }
}

// MARK: Service

actor HandoffService {
    static let collection = "handoff"
    static let maxSkew: Double = 10 * 60 * 1000

    struct Nearby: Sendable {
        var name: String
        var signingKey: Data?
        var agreementKey: Data?
    }
    struct Pending: Sendable {
        var code: String
        var incoming: Bool
        var name: String
    }

    private let store: EncryptedStore
    private let name: String
    private let makeTransport: @Sendable () -> HandoffTransport
    private let emit: @Sendable (String, JSONValue) -> Void
    private var transport: HandoffTransport?
    private var identity: HandoffIdentity?
    private var nearby: [String: Nearby] = [:]
    private var pending: [String: Pending] = [:]
    private var seen: [String] = []

    init(store: EncryptedStore, name: String = HandoffService.computerName(),
         makeTransport: @escaping @Sendable () -> HandoffTransport = HandoffService.defaultTransport,
         emit: @escaping @Sendable (String, JSONValue) -> Void) {
        self.store = store
        self.name = name
        self.makeTransport = makeTransport
        self.emit = emit
    }

    /// This Mac's name, as other Macs see it ("Sam's MacBook").
    static func computerName() -> String {
        if let name = ProcessInfo.processInfo.environment["LIMA_HANDOFF_NAME"], !name.isEmpty { return String(name.prefix(80)) }
        return Host.current().localizedName ?? ProcessInfo.processInfo.hostName
    }

    /// Multipeer Connectivity, or a folder on this Mac standing in for it
    /// (`LIMA_HANDOFF_LOOPBACK`, for tests with two runtimes).
    static func defaultTransport() -> HandoffTransport {
        if let folder = ProcessInfo.processInfo.environment["LIMA_HANDOFF_LOOPBACK"], !folder.isEmpty {
            return FolderLoopbackTransport(directory: URL(fileURLWithPath: folder))
        }
        return MultipeerTransport()
    }

    // MARK: State

    func me() async throws -> HandoffIdentity {
        if let identity { return identity }
        if let saved = try await store.get(HandoffIdentity.self, collection: Self.collection, id: "identity") {
            identity = saved
            return saved
        }
        let made = HandoffIdentity.make()
        try await store.put(made, collection: Self.collection, id: "identity")
        identity = made
        return made
    }

    func paired() async throws -> [HandoffPeer] {
        try await store.get([HandoffPeer].self, collection: Self.collection, id: "peers") ?? []
    }

    private func savePaired(_ peers: [HandoffPeer]) async throws {
        try await store.put(peers, collection: Self.collection, id: "peers")
    }

    func enabled() async throws -> Bool {
        try await store.get(Bool.self, collection: Self.collection, id: "enabled") ?? false
    }

    var running: Bool { transport != nil }

    func setEnabled(_ on: Bool) async throws {
        try await store.put(on, collection: Self.collection, id: "enabled")
        if on { try await start() } else { stop() }
    }

    /// Starts the transport when Handoff is on (a window asked for status).
    func start() async throws {
        guard transport == nil, try await enabled() else { return }
        let me = try await me()
        let transport = makeTransport()
        self.transport = transport
        transport.start(id: me.id, name: name) { [weak self] event in
            Task { await self?.handle(event) }
        }
    }

    func stop() {
        transport?.stop()
        transport = nil
        nearby = [:]
        pending = [:]
    }

    func status() async throws -> JSONValue {
        let me = try await me()
        let paired = try await paired()
        let pairedIds = Set(paired.map(\.id))
        return .object([
            "enabled": .bool(try await enabled()),
            "running": .bool(transport != nil),
            "me": .object(["id": .string(me.id), "name": .string(name)]),
            "nearby": .array(nearby.filter { $0.value.signingKey != nil }.sorted { $0.value.name < $1.value.name }.map { id, peer in
                .object(["id": .string(id), "name": .string(peer.name), "paired": .bool(pairedIds.contains(id))]) }),
            "paired": .array(paired.map { .object(["id": .string($0.id), "name": .string($0.name), "pairedAt": .number($0.pairedAt),
                                                   "nearby": .bool(nearby[$0.id] != nil)]) }),
            "pending": .array(pending.map { .object(["peer": .string($0.key), "name": .string($0.value.name), "code": .string($0.value.code),
                                                     "incoming": .bool($0.value.incoming)]) }),
        ])
    }

    private func changed() async {
        if let status = try? await status() { emit("handoff.changed", status) }
    }

    // MARK: Sending

    private func envelope(_ type: String, to: String?) async throws -> HandoffEnvelope {
        let me = try await me()
        return HandoffEnvelope(type: type, from: me.id, to: to, id: UUID().uuidString, at: (Date().timeIntervalSince1970 * 1000).rounded(),
                               name: name)
    }

    private func sendSigned(_ envelope: HandoffEnvelope, to peer: String) async throws {
        guard let transport else { throw BridgeError(.badRequest, "Turn on Send Tabs to Your Macs first.") }
        var envelope = envelope
        try HandoffCrypto.sign(&envelope, with: try await me().signingKey)
        try transport.send(try envelope.encoded(), to: peer)
    }

    private func hello(to peer: String) async throws {
        let me = try await me()
        var message = try await envelope("hello", to: peer)
        message.signingKey = try me.signingKey.publicKey.rawRepresentation.base64EncodedString()
        message.agreementKey = try me.agreementKey.publicKey.rawRepresentation.base64EncodedString()
        try await sendSigned(message, to: peer)
    }

    private func myKeys() async throws -> (signing: Data, agreement: Data) {
        let me = try await me()
        return (try me.signingKey.publicKey.rawRepresentation, try me.agreementKey.publicKey.rawRepresentation)
    }

    /// Asks a nearby Mac to pair; both Macs show the returned code.
    func pair(_ peer: String) async throws -> String {
        guard let found = nearby[peer], let signing = found.signingKey, let agreement = found.agreementKey else {
            throw BridgeError(.badRequest, "That Mac isn't nearby.")
        }
        let code = HandoffCrypto.pairingCode(try await myKeys(), (signing, agreement))
        pending[peer] = Pending(code: code, incoming: false, name: found.name)
        try await sendSigned(try await envelope("pair-request", to: peer), to: peer)
        await changed()
        return code
    }

    /// You accepted (or declined) another Mac's request on this one.
    func answerPair(_ peer: String, accept: Bool) async throws -> Bool {
        guard let request = pending[peer], request.incoming, let found = nearby[peer], let signing = found.signingKey, let agreement = found.agreementKey else {
            throw BridgeError(.badRequest, "That Mac isn't asking to pair.")
        }
        pending[peer] = nil
        if accept {
            try await remember(HandoffPeer(id: peer, name: found.name, signingKey: signing, agreementKey: agreement, pairedAt: Date().timeIntervalSince1970 * 1000))
        }
        try await sendSigned(try await envelope(accept ? "pair-accept" : "pair-decline", to: peer), to: peer)
        await changed()
        return accept
    }

    private func remember(_ peer: HandoffPeer) async throws {
        var all = try await paired().filter { $0.id != peer.id }
        all.append(peer)
        try await savePaired(all)
        emit("handoff.paired", .object(["peer": .string(peer.id), "name": .string(peer.name)]))
    }

    func forget(_ peer: String) async throws {
        try await savePaired(try await paired().filter { $0.id != peer })
        await changed()
    }

    /// Seals `tabs` for a paired Mac and sends them.
    func send(_ tabs: HandoffTabs, to peer: String) async throws -> Int {
        guard let known = try await paired().first(where: { $0.id == peer }) else { throw BridgeError(.badRequest, "Pair with that Mac first.") }
        guard nearby[peer] != nil else { throw BridgeError(.badRequest, "\(known.name) isn't nearby. Open Lima on it, on the same network.") }
        var tabs = try tabs.validated()
        tabs.sender = name
        let me = try await me()
        let key = try HandoffCrypto.sharedKey(mine: try me.agreementKey, theirs: known.agreementKey, ids: (me.id, peer))
        var message = try await envelope("tabs", to: peer)
        message.sealed = try HandoffCrypto.seal(try JSONEncoder().encode(tabs), key: key)
        guard message.sealed!.utf8.count < HandoffTabs.maxMessageBytes - 4_096 else { throw BridgeError(.badRequest, "That's too much to send at once.") }
        try await sendSigned(message, to: peer)
        return tabs.items.count
    }

    // MARK: Receiving

    func handle(_ event: HandoffTransportEvent) async {
        switch event {
        case .found(let peer, let name):
            if nearby[peer] == nil { nearby[peer] = Nearby(name: String(name.prefix(80))) }
            try? await hello(to: peer)
            await changed()
        case .lost(let peer):
            nearby[peer] = nil
            pending[peer] = nil
            await changed()
        case .received(let data, let peer):
            do { try await receive(data, from: peer) } catch {
                emit("handoff.rejected", .object(["peer": .string(peer), "reason": .string(String(describing: error).prefix(200).description)]))
            }
        }
    }

    /// Checks and acts on one message. Throws for anything refused.
    func receive(_ data: Data, from peer: String) async throws {
        let message = try HandoffEnvelope.decode(data)
        let me = try await me()
        guard message.from == peer else { throw BridgeError(.notAuthorized, "sender mismatch") }
        guard message.to == nil || message.to == me.id else { throw BridgeError(.notAuthorized, "not for this Mac") }
        guard abs(Date().timeIntervalSince1970 * 1000 - message.at) <= Self.maxSkew else { throw BridgeError(.notAuthorized, "stale") }
        guard !seen.contains(message.id) else { throw BridgeError(.notAuthorized, "replayed") }
        let known = try await paired().first { $0.id == peer }
        switch message.type {
        case "hello":
            guard let signing = message.signingKey.flatMap({ Data(base64Encoded: $0) }),
                  let agreement = message.agreementKey.flatMap({ Data(base64Encoded: $0) }),
                  HandoffCrypto.verify(message, signingKey: signing) else { throw BridgeError(.notAuthorized, "bad hello") }
            // A paired Mac must keep its keys; another device can't take its place.
            if let known, known.signingKey != signing || known.agreementKey != agreement { throw BridgeError(.notAuthorized, "keys changed") }
            let first = nearby[peer]?.signingKey == nil
            nearby[peer] = Nearby(name: String((message.name ?? "A Mac").prefix(80)), signingKey: signing, agreementKey: agreement)
            // Each Mac says hello once it hears the other's.
            if first { try? await hello(to: peer) }
            await changed()
        case "pair-request", "pair-accept", "pair-decline":
            guard let found = nearby[peer], let signing = found.signingKey, let agreement = found.agreementKey,
                  HandoffCrypto.verify(message, signingKey: signing) else { throw BridgeError(.notAuthorized, "unknown Mac") }
            let code = HandoffCrypto.pairingCode(try await myKeys(), (signing, agreement))
            if message.type == "pair-request" {
                pending[peer] = Pending(code: code, incoming: true, name: found.name)
                emit("handoff.pairRequest", .object(["peer": .string(peer), "name": .string(found.name), "code": .string(code)]))
            } else {
                guard let asked = pending[peer], !asked.incoming else { throw BridgeError(.notAuthorized, "no request") }
                pending[peer] = nil
                if message.type == "pair-accept" {
                    try await remember(HandoffPeer(id: peer, name: found.name, signingKey: signing, agreementKey: agreement, pairedAt: Date().timeIntervalSince1970 * 1000))
                } else {
                    emit("handoff.pairDeclined", .object(["peer": .string(peer), "name": .string(found.name)]))
                }
            }
            await changed()
        case "tabs":
            guard let known else { throw BridgeError(.notAuthorized, "not paired") }
            guard HandoffCrypto.verify(message, signingKey: known.signingKey), let sealed = message.sealed else { throw BridgeError(.notAuthorized, "bad signature") }
            let key = try HandoffCrypto.sharedKey(mine: try me.agreementKey, theirs: known.agreementKey, ids: (me.id, peer))
            let tabs = try JSONDecoder().decode(HandoffTabs.self, from: try HandoffCrypto.open(sealed, key: key)).validated()
            emit("handoff.received", .object(["peer": .string(peer), "name": .string(known.name), "tabs": try JSONValue.from(tabs)]))
        default:
            throw BridgeError(.badRequest, "unknown message")
        }
        seen.append(message.id)
        if seen.count > 500 { seen.removeFirst(seen.count - 500) }
    }
}

// MARK: Transports

/// Multipeer Connectivity, encryption required. Each Mac advertises its
/// device id; the one with the smaller id invites, the other accepts. Who
/// may do what is decided above it (pairing and signatures), not here.
final class MultipeerTransport: NSObject, HandoffTransport, MCSessionDelegate, MCNearbyServiceAdvertiserDelegate, MCNearbyServiceBrowserDelegate,
                                @unchecked Sendable {
    static let serviceType = "lima-tabs"
    private let lock = NSLock()
    private var session: MCSession?
    private var advertiser: MCNearbyServiceAdvertiser?
    private var browser: MCNearbyServiceBrowser?
    private var ids: [MCPeerID: String] = [:]
    private var peers: [String: MCPeerID] = [:]
    private var myId = ""
    private var events: (@Sendable (HandoffTransportEvent) -> Void)?

    func start(id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void) {
        let me = MCPeerID(displayName: String(name.prefix(60)))
        let session = MCSession(peer: me, securityIdentity: nil, encryptionPreference: .required)
        session.delegate = self
        let advertiser = MCNearbyServiceAdvertiser(peer: me, discoveryInfo: ["id": id], serviceType: Self.serviceType)
        advertiser.delegate = self
        let browser = MCNearbyServiceBrowser(peer: me, serviceType: Self.serviceType)
        browser.delegate = self
        lock.withLock {
            self.myId = id
            self.events = events
            self.session = session
            self.advertiser = advertiser
            self.browser = browser
        }
        advertiser.startAdvertisingPeer()
        browser.startBrowsingForPeers()
    }

    func stop() {
        let (session, advertiser, browser) = lock.withLock { (self.session, self.advertiser, self.browser) }
        advertiser?.stopAdvertisingPeer()
        browser?.stopBrowsingForPeers()
        session?.disconnect()
        lock.withLock { self.session = nil; self.advertiser = nil; self.browser = nil; self.events = nil; ids = [:]; peers = [:] }
    }

    func send(_ data: Data, to peer: String) throws {
        let (session, target) = lock.withLock { (self.session, peers[peer]) }
        guard let session, let target else { throw BridgeError(.badRequest, "That Mac isn't nearby.") }
        try session.send(data, toPeers: [target], with: .reliable)
    }

    private func emit(_ event: HandoffTransportEvent) { lock.withLock { events }?(event) }

    func browser(_ browser: MCNearbyServiceBrowser, foundPeer peerID: MCPeerID, withDiscoveryInfo info: [String: String]?) {
        guard let id = info?["id"], !id.isEmpty else { return }
        let (mine, session) = lock.withLock { () -> (String, MCSession?) in ids[peerID] = id; return (myId, self.session) }
        guard id != mine, let session else { return }
        if mine < id { browser.invitePeer(peerID, to: session, withContext: Data(mine.utf8), timeout: 20) }
    }

    func browser(_ browser: MCNearbyServiceBrowser, lostPeer peerID: MCPeerID) {}

    func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peerID: MCPeerID, withContext context: Data?,
                    invitationHandler: @escaping (Bool, MCSession?) -> Void) {
        let session = lock.withLock { () -> MCSession? in
            if let context, let id = String(data: context, encoding: .utf8), !id.isEmpty { ids[peerID] = id }
            return self.session
        }
        invitationHandler(session != nil, session)
    }

    func session(_ session: MCSession, peer peerID: MCPeerID, didChange state: MCSessionState) {
        guard let id = lock.withLock({ ids[peerID] }) else { return }
        switch state {
        case .connected:
            lock.withLock { peers[id] = peerID }
            emit(.found(peer: id, name: peerID.displayName))
        case .notConnected:
            lock.withLock { peers[id] = nil }
            emit(.lost(peer: id))
        default: break
        }
    }

    func session(_ session: MCSession, didReceive data: Data, fromPeer peerID: MCPeerID) {
        guard let id = lock.withLock({ ids[peerID] }) else { return }
        emit(.received(data, from: id))
    }

    func session(_ session: MCSession, didReceive stream: InputStream, withName streamName: String, fromPeer peerID: MCPeerID) {}
    func session(_ session: MCSession, didStartReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, with progress: Progress) {}
    func session(_ session: MCSession, didFinishReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, at localURL: URL?, withError error: Error?) {}
}

/// Stands in for Multipeer between transports in one process (tests).
final class LoopbackHub: @unchecked Sendable {
    private let lock = NSLock()
    private var members: [String: (name: String, events: @Sendable (HandoffTransportEvent) -> Void)] = [:]

    func transport() -> HandoffTransport { LoopbackTransport(hub: self) }

    fileprivate func join(_ id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void) {
        let others = lock.withLock { () -> [(String, String, @Sendable (HandoffTransportEvent) -> Void)] in
            let others = members.map { ($0.key, $0.value.name, $0.value.events) }
            members[id] = (name, events)
            return others
        }
        for (other, otherName, otherEvents) in others {
            otherEvents(.found(peer: id, name: name))
            events(.found(peer: other, name: otherName))
        }
    }

    fileprivate func leave(_ id: String) {
        let others = lock.withLock { () -> [@Sendable (HandoffTransportEvent) -> Void] in
            members[id] = nil
            return members.values.map(\.events)
        }
        for events in others { events(.lost(peer: id)) }
    }

    fileprivate func deliver(_ data: Data, from: String, to: String) throws {
        guard let target = lock.withLock({ members[to]?.events }) else { throw BridgeError(.badRequest, "That Mac isn't nearby.") }
        target(.received(data, from: from))
    }
}

private final class LoopbackTransport: HandoffTransport, @unchecked Sendable {
    private let hub: LoopbackHub
    private var id = ""
    init(hub: LoopbackHub) { self.hub = hub }
    func start(id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void) { self.id = id; hub.join(id, name: name, events: events) }
    func stop() { hub.leave(id) }
    func send(_ data: Data, to peer: String) throws { try hub.deliver(data, from: id, to: peer) }
}

/// Stands in for Multipeer between processes on this Mac (packaged checks
/// with two runtimes, `LIMA_HANDOFF_LOOPBACK`): each runtime lists itself in
/// `peers/`, and messages are files dropped in the other's `inbox/`. It
/// watches both folders with the file system's events, never by polling.
final class FolderLoopbackTransport: HandoffTransport, @unchecked Sendable {
    private let directory: URL
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "lima.handoff.loopback")
    private var id = ""
    private var known: [String: String] = [:]
    private var sources: [any DispatchSourceProtocol] = []
    private var events: (@Sendable (HandoffTransportEvent) -> Void)?

    init(directory: URL) { self.directory = directory }

    private var peersFolder: URL { directory.appendingPathComponent("peers") }
    private func inbox(_ id: String) -> URL { directory.appendingPathComponent("inbox").appendingPathComponent(id) }

    func start(id: String, name: String, events: @escaping @Sendable (HandoffTransportEvent) -> Void) {
        let fm = FileManager.default
        try? fm.createDirectory(at: peersFolder, withIntermediateDirectories: true)
        try? fm.createDirectory(at: inbox(id), withIntermediateDirectories: true)
        lock.withLock { self.id = id; self.events = events }
        try? JSONEncoder().encode(["id": id, "name": name]).write(to: peersFolder.appendingPathComponent("\(id).json"), options: .atomic)
        for (folder, action) in [(peersFolder, scanPeers), (inbox(id), readInbox)] as [(URL, () -> Void)] {
            let descriptor = open(folder.path, O_EVTONLY)
            guard descriptor >= 0 else { continue }
            let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: [.write, .rename, .delete], queue: queue)
            source.setEventHandler(handler: action)
            source.setCancelHandler { close(descriptor) }
            source.resume()
            lock.withLock { sources.append(source) }
        }
        queue.async { self.scanPeers(); self.readInbox() }
        // File events can be missed on a busy Mac: look again twice a second too.
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
        timer.setEventHandler { [weak self] in self?.scanPeers(); self?.readInbox() }
        timer.resume()
        lock.withLock { sources.append(timer) }
    }

    func stop() {
        let (id, sources) = lock.withLock { (self.id, self.sources) }
        for source in sources { source.cancel() }
        try? FileManager.default.removeItem(at: peersFolder.appendingPathComponent("\(id).json"))
        lock.withLock { self.sources = []; self.events = nil }
    }

    func send(_ data: Data, to peer: String) throws {
        let folder = inbox(peer)
        guard FileManager.default.fileExists(atPath: folder.path) else { throw BridgeError(.badRequest, "That Mac isn't nearby.") }
        let wrapped = try JSONEncoder().encode(["from": lock.withLock { id }, "data": data.base64EncodedString()])
        let name = "\(Date().timeIntervalSince1970)-\(UUID().uuidString)"
        let temporary = directory.appendingPathComponent(".\(name).tmp")
        try wrapped.write(to: temporary)
        try FileManager.default.moveItem(at: temporary, to: folder.appendingPathComponent("\(name).msg"))
    }

    private func scanPeers() {
        let files = (try? FileManager.default.contentsOfDirectory(at: peersFolder, includingPropertiesForKeys: nil)) ?? []
        var now: [String: String] = [:]
        for file in files where file.pathExtension == "json" {
            guard let data = try? Data(contentsOf: file), let entry = try? JSONDecoder().decode([String: String].self, from: data),
                  let peer = entry["id"], let name = entry["name"] else { continue }
            now[peer] = name
        }
        let (mine, before, events) = lock.withLock { () -> (String, [String: String], (@Sendable (HandoffTransportEvent) -> Void)?) in
            let before = known
            now[id] = nil
            known = now
            return (id, before, self.events)
        }
        guard let events else { return }
        for (peer, name) in now where before[peer] == nil && peer != mine { events(.found(peer: peer, name: name)) }
        for peer in before.keys where now[peer] == nil { events(.lost(peer: peer)) }
    }

    private func readInbox() {
        let (mine, events) = lock.withLock { (id, self.events) }
        guard let events else { return }
        let files = ((try? FileManager.default.contentsOfDirectory(at: inbox(mine), includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "msg" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
        for file in files {
            defer { try? FileManager.default.removeItem(at: file) }
            guard let data = try? Data(contentsOf: file), let entry = try? JSONDecoder().decode([String: String].self, from: data),
                  let from = entry["from"], let body = entry["data"].flatMap({ Data(base64Encoded: $0) }) else { continue }
            events(.received(body, from: from))
        }
    }
}

// MARK: Bridge

extension Runtime {
    func registerHandoff() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can send tabs to your Macs.") }
        }
        register("handoff.status") { [unowned self] _, context in
            try userOnly(context)
            try await self.handoff.start()
            return try await self.handoff.status()
        }
        register("handoff.setEnabled") { [unowned self] params, context in
            try userOnly(context)
            try await self.handoff.setEnabled(params.bool("enabled", default: false))
            return try await self.handoff.status()
        }
        register("handoff.pair") { [unowned self] params, context in
            try userOnly(context)
            return .object(["code": .string(try await self.handoff.pair(try params.string("peer")))])
        }
        register("handoff.answerPair") { [unowned self] params, context in
            try userOnly(context)
            return .object(["paired": .bool(try await self.handoff.answerPair(try params.string("peer"), accept: params.bool("accept", default: false)))])
        }
        register("handoff.forget") { [unowned self] params, context in
            try userOnly(context)
            try await self.handoff.forget(try params.string("peer"))
            return try await self.handoff.status()
        }
        register("handoff.send") { [unowned self] params, context in
            try userOnly(context)
            let tabs = try params.decode("tabs", as: HandoffTabs.self)
            return .object(["sent": .number(Double(try await self.handoff.send(tabs, to: try params.string("peer"))))])
        }
    }
}

/// `lima-host handoff-peer`: a second Mac for packaged checks. A full
/// runtime on its own data (LIMA_DATA_DIR, LIMA_KEY_FILE) whose Handoff
/// uses the folder stand-in (LIMA_HANDOFF_LOOPBACK). It reads one JSON
/// request a line on stdin ({ "method", "params" }) and writes each answer
/// and each Handoff event as a JSON line on stdout.
public enum HandoffPeerFixture {
    public static func run() async {
        let environment = ProcessInfo.processInfo.environment
        guard environment["LIMA_DATA_DIR"] != nil, environment["LIMA_KEY_FILE"] != nil, environment["LIMA_HANDOFF_LOOPBACK"] != nil else {
            print("usage: LIMA_DATA_DIR=… LIMA_KEY_FILE=… LIMA_HANDOFF_LOOPBACK=… lima-host handoff-peer")
            exit(64)
        }
        let output = NSLock()
        @Sendable func write(_ value: JSONValue) {
            guard let data = try? JSONEncoder().encode(value) else { return }
            output.withLock { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
        }
        do {
            let runtime = try await Runtime.open()
            runtime.handoff = HandoffService(store: runtime.store) { event, data in
                runtime.broadcast(event, data)
                write(.object(["event": .string(event), "data": data]))
            }
            write(.object(["ready": .bool(true)]))
            while let line = readLine() {
                guard let request = try? JSONDecoder().decode([String: JSONValue].self, from: Data(line.utf8)),
                      let method = request["method"]?.stringValue else { continue }
                let response = await runtime.handle(BridgeRequest(id: request["id"]?.stringValue ?? "1", method: method, params: request["params"]),
                                                    context: CallContext(client: nil, origin: .browser))
                write(.object(["id": request["id"] ?? .null, "ok": .bool(response.ok), "result": response.result ?? .null,
                               "error": response.error.map { .string($0.message) } ?? .null]))
            }
            await runtime.handoff.stop()
        } catch {
            FileHandle.standardError.write(Data("handoff-peer: \(error)\n".utf8))
            exit(1)
        }
    }
}
