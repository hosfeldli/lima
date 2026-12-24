import CryptoKit
import Foundation
import Network
import LimaProtocol

// MARK: Lima's sync relay: the transport between your Macs
//
// Sync (Notebook and records), shared container tabs and sign-ins, and which
// tabs are open on which Mac go through Lima's own small relay
// (services/sync-relay) instead of iCloud Drive. Everything is sealed here,
// on the Mac, before it leaves: the relay stores and forwards bytes it can't
// open. From the pairing code (which never leaves your Macs) this derives,
// each on its own HKDF branch:
//
//   - the group: an opaque id for this set of Macs;
//   - the token the relay checks (it keeps only its SHA-256);
//   - opaque ids for each channel and each Mac;
//   - the pairing record's key. The records keep their own keys
//     (NotebookSync.key, RecordSync.key) as before.
//
// Pairing needs only the code: a Mac that has it can join, and nothing
// else (no Apple Account, no iCloud) is checked or sent.
//
// While a Lima window is open and your Macs are paired, the runtime keeps
// one server-sent-events connection to the relay, so changes arrive in about
// a second; nothing runs while Lima is closed, and nothing polls.
// docs/architecture/sync-relay.md has the protocol and the threat model.

/// What a pairing code opens on the relay.
struct RelayCredentials: Sendable, Equatable {
    let group: String
    let token: Data
    let pairingKey: SymmetricKey
    let liveKey: SymmetricKey
    private let root: SymmetricKey

    init(code: String) throws {
        let root = SymmetricKey(data: Data(try NotebookSync.normalize(code).utf8))
        self.root = root
        group = Self.hex(Self.derive(root, "group", 16))
        token = Self.derive(root, "auth", 32).withUnsafeBytes { Data($0) }
        pairingKey = Self.derive(root, "pairing", 32)
        liveKey = Self.derive(root, "live", 32)
    }

    private static func derive(_ root: SymmetricKey, _ info: String, _ count: Int) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: root, salt: Data("Lima Relay v1".utf8), info: Data(info.utf8), outputByteCount: count)
    }

    static func == (lhs: RelayCredentials, rhs: RelayCredentials) -> Bool { lhs.group == rhs.group }

    private func derive(_ info: String, _ count: Int) -> SymmetricKey { Self.derive(root, info, count) }

    static func hex(_ key: SymmetricKey) -> String { key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined() }

    /// A channel's opaque id ("notebook", "records", "tabs", "view").
    func channel(_ name: String) -> String { Self.hex(derive("channel:\(name)", 8)) }

    /// A Mac's opaque handle on the relay, from its device id.
    func handle(_ device: String) -> String { Self.hex(derive("device:\(device)", 10)) }

    var bearer: String { "Bearer " + token.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
}

/// The pairing record: sealed with the pairing key, stored once per group.
struct RelayPairing: Codable, Equatable, Sendable {
    static let check = "Lima sync pairing v1"
    var check: String = RelayPairing.check
    var made: Double
}

struct RelayCursor: Sendable, Equatable {
    var generation: String
    var next: Int
    var text: String { "\(generation):\(next)" }

    init(generation: String, next: Int) { self.generation = generation; self.next = next }
    init?(_ text: String) {
        let parts = text.split(separator: ":")
        guard parts.count == 2, let next = Int(parts[1]) else { return nil }
        self.init(generation: String(parts[0]), next: next)
    }
}

struct RelayStream: Sendable, Equatable {
    var device: String
    var generation: String
    var next: Int
    /// Length-prefixed sealed records (NotebookSync.frame), as appended.
    var frames: Data
}

struct RelayState: Sendable, Equatable {
    var device: String
    var data: Data
    var at: Double
}

struct RelayMessage: Sendable, Equatable {
    var id: String
    var data: Data
}

enum RelayPairingResult: Sendable { case made, same, other }

/// What the relay pushes: which channel of which Mac changed.
struct RelayEvent: Sendable, Equatable {
    /// "stream", "state", "mail", "away" or "left"; "open" when this Mac's
    /// connection is up (what came while it was down is read then).
    var kind: String
    var channel: String?
    var device: String?
}

enum RelayError: Error, CustomStringConvertible, Equatable {
    case unreachable, full, refused(Int), notFound
    var description: String {
        switch self {
        case .unreachable: "Lima couldn't reach its sync server. Your changes wait on this Mac and go when it's back."
        case .full: "Your Macs' sync space on Lima's server is full. Turn sync off and on again on one Mac to start it afresh."
        case .refused(let status): "Lima's sync server said no (\(status))."
        case .notFound: "That pairing isn't on Lima's sync server."
        }
    }
}

/// Moves sealed bytes through the relay (or a stand-in in tests).
protocol RelayTransport: Sendable {
    func putPairing(_ credentials: RelayCredentials, _ sealed: Data) async throws -> RelayPairingResult
    /// The sealed pairing record, or nil when no group answers to these credentials.
    func pairing(_ credentials: RelayCredentials) async throws -> Data?
    func append(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: Data) async throws
    /// Every Mac's batches after `after`, and whether there's more to read.
    func read(_ credentials: RelayCredentials, channel: String, after: [String: RelayCursor]) async throws -> (streams: [RelayStream], more: Bool)
    func putState(_ credentials: RelayCredentials, channel: String, device: String, data: Data, ttl: Int) async throws
    func states(_ credentials: RelayCredentials, channel: String) async throws -> [RelayState]
    func send(_ credentials: RelayCredentials, to device: String, data: Data) async throws
    func inbox(_ credentials: RelayCredentials, device: String) async throws -> [RelayMessage]
    func acknowledge(_ credentials: RelayCredentials, device: String, message: String) async throws
    /// The Macs the relay knows in this group, and whether each is connected now.
    func devices(_ credentials: RelayCredentials) async throws -> [(device: String, connected: Bool)]
    func forget(_ credentials: RelayCredentials, device: String) async throws
    /// Hears pushed changes until the returned task is cancelled or the
    /// connection ends (the task then finishes; the caller reconnects).
    func listen(_ credentials: RelayCredentials, device: String, events: @escaping @Sendable (RelayEvent) -> Void) async throws
}

// MARK: The relay over HTTPS

struct HTTPRelayTransport: RelayTransport {
    /// Lima's relay (services/sync-relay/deploy.sh).
    static let defaultURL = URL(string: "https://sync.lima.liamhosfeld.com")!

    let base: URL
    let session: URLSession

    init(base: URL = HTTPRelayTransport.defaultURL) {
        self.base = base
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.httpAdditionalHeaders = ["User-Agent": "Lima"]
        session = URLSession(configuration: configuration)
    }

    private func url(_ path: String, _ query: [String: String] = [:]) -> URL {
        var components = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) } }
        return components.url!
    }

    private func request(_ method: String, _ path: String, _ credentials: RelayCredentials, query: [String: String] = [:], body: Data? = nil,
                         allow: Set<Int> = [200]) async throws -> (Int, Data) {
        var request = URLRequest(url: url(path, query))
        request.httpMethod = method
        request.setValue(credentials.bearer, forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = body
            request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) } catch { throw RelayError.unreachable }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard allow.contains(status) else {
            if status == 404 { throw RelayError.notFound }
            if status == 507 { throw RelayError.full }
            throw RelayError.refused(status)
        }
        return (status, data)
    }

    private func json(_ data: Data) -> JSONValue { (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null }

    func putPairing(_ credentials: RelayCredentials, _ sealed: Data) async throws -> RelayPairingResult {
        let (status, _) = try await request("PUT", "v1/g/\(credentials.group)/pairing", credentials, body: sealed, allow: [200, 201, 409])
        return status == 201 ? .made : status == 200 ? .same : .other
    }

    func pairing(_ credentials: RelayCredentials) async throws -> Data? {
        do { return try await request("GET", "v1/g/\(credentials.group)/pairing", credentials).1 } catch RelayError.notFound { return nil }
    }

    func append(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: Data) async throws {
        _ = try await request("POST", "v1/g/\(credentials.group)/s/\(channel)/\(device)", credentials, query: ["generation": generation], body: frames)
    }

    func read(_ credentials: RelayCredentials, channel: String, after: [String: RelayCursor]) async throws -> (streams: [RelayStream], more: Bool) {
        let cursors = after.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value.text)" }.joined(separator: ",")
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/s/\(channel)", credentials, query: ["after": cursors]).1)
        let streams = (answer["streams"]?.arrayValue ?? []).compactMap { item -> RelayStream? in
            guard let device = item["d"]?.stringValue, let generation = item["g"]?.stringValue, let next = item["next"]?.intValue,
                  let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayStream(device: device, generation: generation, next: next, frames: data)
        }
        return (streams, answer["more"]?.boolValue == true)
    }

    func putState(_ credentials: RelayCredentials, channel: String, device: String, data: Data, ttl: Int) async throws {
        _ = try await request("PUT", "v1/g/\(credentials.group)/state/\(channel)/\(device)", credentials, query: ["ttl": String(ttl)], body: data)
    }

    func states(_ credentials: RelayCredentials, channel: String) async throws -> [RelayState] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/state/\(channel)", credentials).1)
        return (answer["states"]?.arrayValue ?? []).compactMap { item in
            guard let device = item["d"]?.stringValue, let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayState(device: device, data: data, at: item["at"]?.doubleValue ?? 0)
        }
    }

    func send(_ credentials: RelayCredentials, to device: String, data: Data) async throws {
        _ = try await request("POST", "v1/g/\(credentials.group)/m/\(device)", credentials, body: data)
    }

    func inbox(_ credentials: RelayCredentials, device: String) async throws -> [RelayMessage] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/m/\(device)", credentials).1)
        return (answer["messages"]?.arrayValue ?? []).compactMap { item in
            guard let id = item["id"]?.stringValue, let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayMessage(id: id, data: data)
        }
    }

    func acknowledge(_ credentials: RelayCredentials, device: String, message: String) async throws {
        _ = try await request("DELETE", "v1/g/\(credentials.group)/m/\(device)/\(message)", credentials)
    }

    func devices(_ credentials: RelayCredentials) async throws -> [(device: String, connected: Bool)] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/devices", credentials).1)
        return (answer["devices"]?.arrayValue ?? []).compactMap { item in
            item["d"]?.stringValue.map { ($0, item["connected"]?.boolValue == true) }
        }
    }

    func forget(_ credentials: RelayCredentials, device: String) async throws {
        _ = try await request("DELETE", "v1/g/\(credentials.group)/d/\(device)", credentials)
    }

    func listen(_ credentials: RelayCredentials, device: String, events: @escaping @Sendable (RelayEvent) -> Void) async throws {
        var request = URLRequest(url: url("v1/g/\(credentials.group)/events", ["d": device]))
        request.setValue(credentials.bearer, forHTTPHeaderField: "Authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // The relay writes at least every 25 s: a connection silent for 40 s is gone.
        request.timeoutInterval = 40
        let (bytes, response) = try await session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, ((response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? "").hasPrefix("text/event-stream") else {
            throw RelayError.refused(status)
        }
        var opened = false
        for try await line in bytes.lines {
            try Task.checkCancellation()
            // Up only once the relay itself has spoken (not a Wi-Fi sign-in page).
            if !opened {
                guard line.hasPrefix(": lima") else { throw RelayError.unreachable }
                opened = true
                events(RelayEvent(kind: "open", channel: nil, device: nil))
                continue
            }
            guard line.hasPrefix("data: "), let data = line.dropFirst(6).data(using: .utf8),
                  let value = try? JSONDecoder().decode(JSONValue.self, from: data), let kind = value["k"]?.stringValue else { continue }
            events(RelayEvent(kind: kind, channel: value["c"]?.stringValue, device: value["d"]?.stringValue))
        }
    }
}

// MARK: A relay in memory (tests, and the packaged checks' second Mac)

/// The relay's behaviour (services/sync-relay/relay.py), in this process.
final class MemoryRelay: RelayTransport, @unchecked Sendable {
    private struct Group {
        var verifier: Data
        var pairing: Data
        var streams: [String: (generation: String, batches: [Data])] = [:]   // channel \u{1} device
        var states: [String: RelayState] = [:]
        var mail: [String: [RelayMessage]] = [:]
    }
    private let lock = NSLock()
    private var groups: [String: Group] = [:]
    private var listeners: [String: [(device: String, id: UUID, events: @Sendable (RelayEvent) -> Void)]] = [:]
    /// Everything the relay was given, to check that none of it is readable.
    private(set) var everything = Data()
    var offline = false

    private func group(_ credentials: RelayCredentials) throws -> Group {
        if offline { throw RelayError.unreachable }
        guard let group = groups[credentials.group], group.verifier == Data(SHA256.hash(data: credentials.token)) else { throw RelayError.notFound }
        return group
    }

    private func notify(_ group: String, except writer: String?, only: String? = nil, _ event: RelayEvent) {
        let targets = lock.withLock { (listeners[group] ?? []).filter { $0.device != writer && (only == nil || $0.device == only) }.map(\.events) }
        for target in targets { target(event) }
    }

    func putPairing(_ credentials: RelayCredentials, _ sealed: Data) async throws -> RelayPairingResult {
        try lock.withLock {
            if offline { throw RelayError.unreachable }
            everything += sealed
            if let existing = groups[credentials.group] {
                guard existing.verifier == Data(SHA256.hash(data: credentials.token)) else { throw RelayError.notFound }
                return existing.pairing == sealed ? .same : .other
            }
            groups[credentials.group] = Group(verifier: Data(SHA256.hash(data: credentials.token)), pairing: sealed)
            return .made
        }
    }

    func pairing(_ credentials: RelayCredentials) async throws -> Data? {
        try lock.withLock {
            do { return try group(credentials).pairing } catch RelayError.notFound { return nil }
        }
    }

    func append(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: Data) async throws {
        try lock.withLock {
            var found = try group(credentials)
            let key = "\(channel)\u{1}\(device)"
            var stream = found.streams[key] ?? (generation, [])
            if stream.generation != generation { stream = (generation, []) }
            stream.batches.append(frames)
            found.streams[key] = stream
            groups[credentials.group] = found
            everything += frames
        }
        notify(credentials.group, except: device, RelayEvent(kind: "stream", channel: channel, device: device))
    }

    func read(_ credentials: RelayCredentials, channel: String, after: [String: RelayCursor]) async throws -> (streams: [RelayStream], more: Bool) {
        try lock.withLock {
            let found = try group(credentials)
            var out: [RelayStream] = []
            for (key, stream) in found.streams.sorted(by: { $0.key < $1.key }) {
                let parts = key.components(separatedBy: "\u{1}")
                guard parts.count == 2, parts[0] == channel else { continue }
                let known = after[parts[1]]
                let start = known?.generation == stream.generation ? known!.next : 0
                guard start < stream.batches.count else { continue }
                out.append(RelayStream(device: parts[1], generation: stream.generation, next: stream.batches.count,
                                       frames: stream.batches[start...].reduce(Data(), +)))
            }
            return (out, false)
        }
    }

    func putState(_ credentials: RelayCredentials, channel: String, device: String, data: Data, ttl: Int) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.states["\(channel)\u{1}\(device)"] = data.isEmpty ? nil : RelayState(device: device, data: data, at: Date().timeIntervalSince1970)
            groups[credentials.group] = found
            everything += data
        }
        notify(credentials.group, except: device, RelayEvent(kind: "state", channel: channel, device: device))
    }

    func states(_ credentials: RelayCredentials, channel: String) async throws -> [RelayState] {
        try lock.withLock {
            try group(credentials).states.filter { $0.key.hasPrefix("\(channel)\u{1}") }.map(\.value).sorted { $0.device < $1.device }
        }
    }

    func send(_ credentials: RelayCredentials, to device: String, data: Data) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.mail[device, default: []].append(RelayMessage(id: UUID().uuidString.replacingOccurrences(of: "-", with: ""), data: data))
            groups[credentials.group] = found
            everything += data
        }
        notify(credentials.group, except: nil, only: device, RelayEvent(kind: "mail", channel: nil, device: device))
    }

    func inbox(_ credentials: RelayCredentials, device: String) async throws -> [RelayMessage] {
        try lock.withLock { try group(credentials).mail[device] ?? [] }
    }

    func acknowledge(_ credentials: RelayCredentials, device: String, message: String) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.mail[device]?.removeAll { $0.id == message }
            groups[credentials.group] = found
        }
    }

    func devices(_ credentials: RelayCredentials) async throws -> [(device: String, connected: Bool)] {
        try lock.withLock {
            let found = try group(credentials)
            let live = Set((listeners[credentials.group] ?? []).map(\.device))
            var all = Set(found.streams.keys.compactMap { $0.components(separatedBy: "\u{1}").last })
            all.formUnion(found.states.values.map(\.device))
            return all.sorted().map { ($0, live.contains($0)) }
        }
    }

    func forget(_ credentials: RelayCredentials, device: String) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.streams = found.streams.filter { !$0.key.hasSuffix("\u{1}\(device)") }
            found.states = found.states.filter { $0.value.device != device }
            found.mail[device] = nil
            // A Mac that's connected but hasn't written yet is still paired.
            let listening = (listeners[credentials.group] ?? []).contains { $0.device != device }
            groups[credentials.group] = found.streams.isEmpty && !listening ? nil : found
        }
    }

    func listen(_ credentials: RelayCredentials, device: String, events: @escaping @Sendable (RelayEvent) -> Void) async throws {
        let id = UUID()
        try lock.withLock {
            _ = try group(credentials)
            listeners[credentials.group, default: []].append((device, id, events))
        }
        events(RelayEvent(kind: "open", channel: nil, device: nil))
        defer {
            lock.withLock { listeners[credentials.group]?.removeAll { $0.id == id } }
            notify(credentials.group, except: device, RelayEvent(kind: "away", channel: nil, device: device))
        }
        while !Task.isCancelled { try? await Task.sleep(nanoseconds: 50_000_000) }
    }
}

// MARK: The coordinator

/// The relay for this runtime: its transport and the one push connection
/// while your Macs are paired and Lima is open.
actor SyncRelay {
    let transport: RelayTransport
    private var emit: @Sendable (String, JSONValue) -> Void
    private var listening: (group: String, task: Task<Void, Never>)?

    init(transport: RelayTransport, emit: @escaping @Sendable (String, JSONValue) -> Void = { _, _ in }) {
        self.transport = transport
        self.emit = emit
    }

    /// The relay named by `LIMA_RELAY_URL` (tests), else Lima's.
    static func standard(environment: [String: String] = ProcessInfo.processInfo.environment,
                         emit: @escaping @Sendable (String, JSONValue) -> Void = { _, _ in }) -> SyncRelay {
        let url = environment["LIMA_RELAY_URL"].flatMap(URL.init(string:)) ?? HTTPRelayTransport.defaultURL
        return SyncRelay(transport: HTTPRelayTransport(base: url), emit: emit)
    }

    func setEmitter(_ emit: @escaping @Sendable (String, JSONValue) -> Void) { self.emit = emit }

    var connected: Bool { listening != nil }

    /// Keeps one push connection for this pairing. Each time it opens (the
    /// first time, and after any break) the browser reads what changed
    /// meanwhile, so nothing a break missed waits for a later change. It
    /// reconnects at once when the relay ends a connection, after a failure
    /// in half a second doubling to 30 s, and at once when the Mac's network changes
    /// (Wi-Fi, waking from sleep). Events go to the browser as `sync.remote`.
    func connect(_ credentials: RelayCredentials, device: String) {
        if listening?.group == credentials.group { return }
        listening?.task.cancel()
        listening = (credentials.group, listenTask(credentials, device: device))
        current = (credentials, device)
        watchNetwork()
    }

    private var current: (credentials: RelayCredentials, device: String)?
    private var network: NWPathMonitor?

    /// The last path the monitor saw, compared on its own serial queue so
    /// updates are taken in order.
    private final class LastPath: @unchecked Sendable { var summary: String? }

    private func listenTask(_ credentials: RelayCredentials, device: String) -> Task<Void, Never> {
        let transport = transport, handle = credentials.handle(device)
        let names = Dictionary(uniqueKeysWithValues: ["notebook", "records", "tabs", "view", "timers"].map { (credentials.channel($0), $0) })
        let emit = emit
        return Task.detached {
            var delay: UInt64 = 500
            while !Task.isCancelled {
                let began = Date()
                do {
                    try await transport.listen(credentials, device: handle) { event in
                        if event.kind == "open" {
                            for what in ["records", "notebook", "tabs", "message", "view", "timers"] { emit("sync.remote", .object(["what": .string(what), "catchUp": .bool(true)])) }
                            return
                        }
                        let what = event.kind == "mail" ? "message" : event.kind == "away" || event.kind == "left" ? "tabs" : event.channel.flatMap { names[$0] }
                        guard let what else { return }
                        emit("sync.remote", .object(["what": .string(what)]))
                    }
                    // The relay closed it (each lasts an hour): straight back. One
                    // that ended within seconds waits like a failure, so nothing
                    // that answers and hangs up can make it spin.
                    if Task.isCancelled { return }
                    if Date().timeIntervalSince(began) > 10 {
                        delay = 500
                        try? await Task.sleep(nanoseconds: 100_000_000)
                        continue
                    }
                } catch {
                    if error is CancellationError || Task.isCancelled { return }
                    if case RelayError.notFound = error { return }
                }
                try? await Task.sleep(nanoseconds: delay * 1_000_000)
                delay = min(30_000, delay * 2)
            }
        }
    }

    /// A new network path (another Wi-Fi, back from sleep, a VPN): the old
    /// connection may be dead without saying so, so a new one opens now.
    private func watchNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor()
        let last = LastPath()
        monitor.pathUpdateHandler = { [weak self] path in
            let summary = "\(path.status == .satisfied)|" + path.availableInterfaces.map { "\($0.name)" }.joined(separator: ",")
            defer { last.summary = summary }
            guard let previous = last.summary, previous != summary, path.status == .satisfied else { return }
            Task { await self?.networkChanged() }
        }
        monitor.start(queue: DispatchQueue(label: "lima.sync.network"))
        network = monitor
    }

    private func networkChanged() {
        guard let current, let listening else { return }
        listening.task.cancel()
        self.listening = (listening.group, listenTask(current.credentials, device: current.device))
    }

    func disconnect() {
        listening?.task.cancel()
        listening = nil
        current = nil
        network?.cancel()
        network = nil
    }

    static let batchBytes = 8_000_000

    /// Appends framed records to this Mac's log on `channel`, in batches the
    /// relay takes (8 MB). The first batch of a new generation replaces the
    /// log. Returns the bytes sent.
    nonisolated func appendFrames(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: [Data]) async throws -> Int {
        var batch = Data(), sent = 0
        let handle = credentials.handle(device), id = credentials.channel(channel)
        for frame in frames {
            if !batch.isEmpty, batch.count + frame.count > Self.batchBytes {
                try await transport.append(credentials, channel: id, device: handle, generation: generation, frames: batch)
                sent += batch.count
                batch = Data()
            }
            batch += frame
        }
        if !batch.isEmpty {
            try await transport.append(credentials, channel: id, device: handle, generation: generation, frames: batch)
            sent += batch.count
        }
        return sent
    }

    /// Every other Mac's new batches on `channel`, reading until the relay
    /// has no more, one stream per Mac.
    nonisolated func readAll(_ credentials: RelayCredentials, channel: String, cursors: [String: String]) async throws -> [RelayStream] {
        var after = cursors.compactMapValues(RelayCursor.init)
        var out: [String: RelayStream] = [:]
        for _ in 0..<64 {
            let (streams, more) = try await transport.read(credentials, channel: credentials.channel(channel), after: after)
            for stream in streams {
                if var known = out[stream.device], known.generation == stream.generation {
                    known.frames += stream.frames
                    known.next = stream.next
                    out[stream.device] = known
                } else {
                    out[stream.device] = stream
                }
                after[stream.device] = RelayCursor(generation: stream.generation, next: stream.next)
            }
            if !more { break }
        }
        return out.values.sorted { $0.device < $1.device }
    }

    // MARK: Live state and messages (open tabs, Take Over)

    /// Seals `value` for your Macs with the pairing's live key.
    static func sealLive(_ value: JSONValue, _ credentials: RelayCredentials) throws -> Data {
        try ChaChaPoly.seal(try JSONEncoder().encode(value), using: credentials.liveKey).combined
    }

    /// A page's live view as it travels, held to sensible sizes: its key and
    /// address, scroll position, a counter, and at most 200 fields of at most
    /// 20,000 characters each, by the page's own id for them (`f`), with a
    /// value (`v`) or a tick (`c`).
    static func viewState(_ params: JSONValue?, key: String) -> JSONValue {
        let scroll = params?["scroll"]
        var fields: [JSONValue] = []
        for field in (params?["fields"]?.arrayValue ?? []).prefix(1_000) where fields.count < 200 {
            guard let id = field["f"]?.stringValue, !id.isEmpty, id.count <= 300 else { continue }
            var out: [String: JSONValue] = ["f": .string(id)]
            if let value = field["v"]?.stringValue { out["v"] = .string(String(value.prefix(20_000))) }
            else if let checked = field["c"]?.boolValue { out["c"] = .bool(checked) }
            else { continue }
            fields.append(.object(out))
        }
        return .object(["key": .string(key), "url": .string(String((params?["url"]?.stringValue ?? "").prefix(2_048))),
                        "scroll": .object(["x": .number((scroll?["x"]?.doubleValue ?? 0).rounded()), "y": .number((scroll?["y"]?.doubleValue ?? 0).rounded())]),
                        "fields": .array(fields), "seq": .number(params?["seq"]?.doubleValue ?? 0),
                        "at": .number((Date().timeIntervalSince1970 * 1000).rounded())])
    }

    static func openLive(_ data: Data, _ credentials: RelayCredentials) -> JSONValue? {
        guard let box = try? ChaChaPoly.SealedBox(combined: data), let plain = try? ChaChaPoly.open(box, using: credentials.liveKey) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: plain)
    }
}

// MARK: Bridge: tabs open on your other Macs, and Take Over

/// Message ids this runtime already gave the browser, so a read made while
/// their acknowledgement is still on its way doesn't deliver one twice.
actor DeliveredMessages {
    static let shared = DeliveredMessages()
    private var order: [String] = []
    private var known: Set<String> = []

    func firstTime(_ id: String) -> Bool {
        guard known.insert(id).inserted else { return false }
        order.append(id)
        if order.count > 1_000 { known.remove(order.removeFirst()) }
        return true
    }
}

extension Runtime {
    func registerSyncLive() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, in Lima.") }
        }
        // Looked up per call, so the relay is the one this runtime uses now.
        @Sendable func paired(_ runtime: Runtime) async throws -> (RelayCredentials, String, SyncRelay) {
            let pairing = runtime.notebookSync
            guard let credentials = try await pairing.credentials() else { throw BridgeError(.badRequest, "Pair your Macs in Settings → Sync first.") }
            return (credentials, try await pairing.deviceID(), pairing.relay)
        }
        @Sendable func relayed<T>(_ body: () async throws -> T) async throws -> T {
            do { return try await body() } catch let error as RelayError { throw BridgeError(.badRequest, error.description) }
        }
        let channel = "tabs"

        // This Mac's open tabs (web pages only, never private windows; the
        // browser decides), sealed, for your other Macs to show as in use.
        register("sync.tabs.publish") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let tabs = Array((params?["tabs"]?.arrayValue ?? []).prefix(500)).map { tab -> JSONValue in
                .object(["key": .string(String((tab["key"]?.stringValue ?? "").prefix(2_100))), "url": .string(String((tab["url"]?.stringValue ?? "").prefix(2_048))),
                         "title": .string(String((tab["title"]?.stringValue ?? "").prefix(300))), "selected": .bool(tab["selected"]?.boolValue == true),
                         "used": .number(tab["used"]?.doubleValue ?? 0), "since": .number(tab["since"]?.doubleValue ?? 0),
                         "took": .number(tab["took"]?.doubleValue ?? 0), "viewing": .bool(tab["viewing"]?.boolValue == true)])
            }
            let value: JSONValue = .object(["name": .string(String((params?["name"]?.stringValue ?? HandoffService.computerName()).prefix(80))),
                                            "tabs": .array(tabs), "at": .number((Date().timeIntervalSince1970 * 1000).rounded()), "active": .bool(params?["active"]?.boolValue == true)])
            let data = tabs.isEmpty ? Data() : try SyncRelay.sealLive(value, credentials)
            try await relayed { try await relay.transport.putState(credentials, channel: credentials.channel(channel), device: credentials.handle(device),
                                                                   data: data, ttl: 6 * 3600) }
            return .object(["sent": .number(Double(tabs.count))])
        }
        register("sync.tabs.others") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let mine = credentials.handle(device)
            // Both at once: one round trip to the relay, not two.
            async let devices = try? relay.transport.devices(credentials)
            let states = try await relayed { try await relay.transport.states(credentials, channel: credentials.channel(channel)) }
            let live = Dictionary((await devices) ?? [], uniquingKeysWith: { first, _ in first })
            let macs: [JSONValue] = states.filter { $0.device != mine }.compactMap { state in
                guard case .object(var value)? = SyncRelay.openLive(state.data, credentials) else { return nil }
                value["device"] = .string(state.device)
                value["connected"] = .bool(live[state.device] ?? false)
                return .object(value)
            }
            return .object(["macs": .array(macs), "me": .string(mine)])
        }
        // The page this Mac holds in front, as your other Macs viewing it
        // follow it live: its scroll position and the form fields you
        // changed (never passwords, card numbers or one-time codes, never a
        // private window or the vault: the browser leaves those out, see
        // ui/tab-elsewhere.sys.mjs). Sealed, one state per Mac on the "view"
        // channel, the latest only; no key clears it.
        register("sync.view.publish") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let key = String((params?["key"]?.stringValue ?? "").prefix(2_100))
            var data = Data()
            if !key.isEmpty {
                let value = SyncRelay.viewState(params, key: key)
                data = try SyncRelay.sealLive(value, credentials)
                guard data.count < 300_000 else { throw BridgeError(.badRequest, "That's too much to send at once.") }
            }
            try await relayed { try await relay.transport.putState(credentials, channel: credentials.channel("view"), device: credentials.handle(device),
                                                                   data: data, ttl: 600) }
            return .object(["sent": .bool(!data.isEmpty), "bytes": .number(Double(data.count))])
        }
        register("sync.view.others") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let mine = credentials.handle(device)
            let states = try await relayed { try await relay.transport.states(credentials, channel: credentials.channel("view")) }
            let views: [JSONValue] = states.filter { $0.device != mine }.compactMap { state in
                guard case .object(var value)? = SyncRelay.openLive(state.data, credentials) else { return nil }
                value["device"] = .string(state.device)
                return .object(value)
            }
            return .object(["views": .array(views), "me": .string(mine)])
        }
        // Cookbook recipes' timers and Cook along runs, for your other devices
        // (Macs and iPhone) to show and ring too: one sealed state per device
        // on the "timers" channel, the latest only, while Cookbook sync is on
        // (ui/timer-sync.sys.mjs merges them). Nothing, or Cookbook sync off,
        // clears this Mac's.
        let records = recordSync
        register("sync.timers.publish") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            var data = Data()
            if try await records.isOn("cookbook"),
               let value = TimerSyncState.clean(params, name: params?["name"]?.stringValue ?? HandoffService.computerName(), now: Date().timeIntervalSince1970 * 1000) {
                data = try SyncRelay.sealLive(value, credentials)
                guard data.count <= TimerSyncState.maxBytes else { throw BridgeError(.badRequest, "That's too much to send at once.") }
            }
            try await relayed { try await relay.transport.putState(credentials, channel: credentials.channel("timers"), device: credentials.handle(device),
                                                                   data: data, ttl: 24 * 3600) }
            return .object(["sent": .bool(!data.isEmpty), "bytes": .number(Double(data.count))])
        }
        register("sync.timers.others") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let mine = credentials.handle(device)
            guard try await records.isOn("cookbook") else { return .object(["states": .array([]), "me": .string(mine), "on": .bool(false)]) }
            let states = try await relayed { try await relay.transport.states(credentials, channel: credentials.channel("timers")) }
            let others: [JSONValue] = states.filter { $0.device != mine }.compactMap { state in
                guard case .object(var value)? = SyncRelay.openLive(state.data, credentials) else { return nil }
                value["device"] = .string(state.device)
                return .object(value)
            }
            return .object(["states": .array(others), "me": .string(mine), "on": .bool(true)])
        }
        // A sealed message to one of your Macs (Take Over), and this Mac's.
        register("sync.message.send") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let to = try params.string("to"), type = try params.string("type")
            guard ["takeover-request", "takeover-state", "takeover-refused"].contains(type) else { throw BridgeError(.badRequest, "Lima doesn't send that.") }
            let value: JSONValue = .object(["type": .string(type), "from": .string(credentials.handle(device)),
                                            "name": .string(HandoffService.computerName()), "body": params?["body"] ?? .null, "at": .number((Date().timeIntervalSince1970 * 1000).rounded())])
            let data = try SyncRelay.sealLive(value, credentials)
            guard data.count < 2_000_000 else { throw BridgeError(.badRequest, "That's too much to send at once.") }
            try await relayed { try await relay.transport.send(credentials, to: to, data: data) }
            return .null
        }
        register("sync.message.inbox") { [unowned self] params, context in
            try userOnly(context)
            let (credentials, device, relay) = try await paired(self)
            let handle = credentials.handle(device)
            let messages = try await relayed { try await relay.transport.inbox(credentials, device: handle) }
            var out: [JSONValue] = []
            for message in messages where await DeliveredMessages.shared.firstTime(message.id) {
                // Delivered once: a message this Mac can't open is dropped too.
                if let value = SyncRelay.openLive(message.data, credentials), (Date().timeIntervalSince1970 * 1000).rounded() - (value["at"]?.doubleValue ?? 0) < 10 * 60_000 { out.append(value) }
            }
            // Acknowledged together, and the messages go to the browser without
            // waiting for that, so a Take Over answers a round trip sooner. A read
            // before the relay has heard is answered without them (above).
            let ids = messages.map(\.id), transport = relay.transport
            Task.detached {
                await withTaskGroup(of: Void.self) { group in
                    for id in ids { group.addTask { try? await transport.acknowledge(credentials, device: handle, message: id) } }
                }
            }
            return .object(["messages": .array(out)])
        }
    }
}
