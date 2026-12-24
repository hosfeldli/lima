import CryptoKit
import Foundation
import LimaProtocol

// MARK: Lima's sync relay, the part every device shares
//
// The Macs' runtime (LimaRuntime's SyncRelay) and Lima for iPhone both use
// this target: what a pairing code derives (RelayCredentials), the pairing
// record, the relay's HTTPS client and an in-memory relay for tests, and
// sealing live state with the pairing's live key. Foundation, CryptoKit and
// LimaProtocol only, so it builds for iOS. docs/architecture/sync-relay.md
// has the protocol and the threat model.

/// A sync code as people see and type it: 26 characters of Crockford-style
/// base 32, shown in groups of five.
public enum RelayCode {
    public static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    public enum Failure: Error, CustomStringConvertible, Equatable {
        case badCode
        public var description: String { "That isn't a sync code. It has 26 letters and numbers." }
    }

    /// A typed code, read forgivingly (case, spaces, dashes, O for 0, I/L for 1).
    public static func normalize(_ code: String) throws -> String {
        let cleaned = code.uppercased().replacingOccurrences(of: "O", with: "0").replacingOccurrences(of: "I", with: "1")
            .replacingOccurrences(of: "L", with: "1").filter { alphabet.contains($0) }
        guard cleaned.count == 26 else { throw Failure.badCode }
        return cleaned
    }

    /// "7K2QM-…": groups of five.
    public static func format(_ code: String) -> String {
        stride(from: 0, to: code.count, by: 5).map { start in
            let from = code.index(code.startIndex, offsetBy: start)
            return String(code[from..<code.index(from, offsetBy: min(5, code.count - start))])
        }.joined(separator: "-")
    }
}

/// What a pairing code opens on the relay.
public struct RelayCredentials: Sendable, Equatable {
    public let group: String
    public let token: Data
    public let pairingKey: SymmetricKey
    public let liveKey: SymmetricKey
    private let root: SymmetricKey

    public init(code: String) throws {
        let root = SymmetricKey(data: Data(try RelayCode.normalize(code).utf8))
        self.root = root
        group = Self.hex(Self.derive(root, "group", 16))
        token = Self.derive(root, "auth", 32).withUnsafeBytes { Data($0) }
        pairingKey = Self.derive(root, "pairing", 32)
        liveKey = Self.derive(root, "live", 32)
    }

    private static func derive(_ root: SymmetricKey, _ info: String, _ count: Int) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: root, salt: Data("Lima Relay v1".utf8), info: Data(info.utf8), outputByteCount: count)
    }

    public static func == (lhs: RelayCredentials, rhs: RelayCredentials) -> Bool { lhs.group == rhs.group }

    private func derive(_ info: String, _ count: Int) -> SymmetricKey { Self.derive(root, info, count) }

    public static func hex(_ key: SymmetricKey) -> String { key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined() }

    /// A channel's opaque id ("notebook", "records", "tabs", "view").
    public func channel(_ name: String) -> String { Self.hex(derive("channel:\(name)", 8)) }

    /// A Mac's opaque handle on the relay, from its device id.
    public func handle(_ device: String) -> String { Self.hex(derive("device:\(device)", 10)) }

    public var bearer: String { "Bearer " + token.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
}

/// The pairing record: sealed with the pairing key, stored once per group.
public struct RelayPairing: Codable, Equatable, Sendable {
    public static let check = "Lima sync pairing v1"
    public var check: String = RelayPairing.check
    public var made: Double

    public init(made: Double) { self.made = made }
}

public struct RelayCursor: Sendable, Equatable {
    public var generation: String
    public var next: Int
    public var text: String { "\(generation):\(next)" }

    public init(generation: String, next: Int) { self.generation = generation; self.next = next }
    public init?(_ text: String) {
        let parts = text.split(separator: ":")
        guard parts.count == 2, let next = Int(parts[1]) else { return nil }
        self.init(generation: String(parts[0]), next: next)
    }
}

public struct RelayStream: Sendable, Equatable {
    public var device: String
    public var generation: String
    public var next: Int
    /// Length-prefixed sealed records (NotebookSync.frame), as appended.
    public var frames: Data

    public init(device: String, generation: String, next: Int, frames: Data) {
        self.device = device; self.generation = generation; self.next = next; self.frames = frames
    }
}

public struct RelayState: Sendable, Equatable {
    public var device: String
    public var data: Data
    public var at: Double

    public init(device: String, data: Data, at: Double) { self.device = device; self.data = data; self.at = at }
}

public struct RelayMessage: Sendable, Equatable {
    public var id: String
    public var data: Data

    public init(id: String, data: Data) { self.id = id; self.data = data }
}

public enum RelayPairingResult: Sendable { case made, same, other }

/// What the relay pushes: which channel of which Mac changed.
public struct RelayEvent: Sendable, Equatable {
    /// "stream", "state", "mail", "away" or "left"; "open" when this Mac's
    /// connection is up (what came while it was down is read then).
    public var kind: String
    public var channel: String?
    public var device: String?

    public init(kind: String, channel: String?, device: String?) { self.kind = kind; self.channel = channel; self.device = device }
}

public enum RelayError: Error, CustomStringConvertible, Equatable {
    case unreachable, full, refused(Int), notFound
    public var description: String {
        switch self {
        case .unreachable: "Lima couldn't reach its sync server. Your changes wait on this Mac and go when it's back."
        case .full: "Your Macs' sync space on Lima's server is full. Turn sync off and on again on one Mac to start it afresh."
        case .refused(let status): "Lima's sync server said no (\(status))."
        case .notFound: "That pairing isn't on Lima's sync server."
        }
    }
}

/// Moves sealed bytes through the relay (or a stand-in in tests).
public protocol RelayTransport: Sendable {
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

public struct HTTPRelayTransport: RelayTransport {
    /// Lima's relay (services/sync-relay/deploy.sh).
    public static let defaultURL = URL(string: "https://sync.lima.liamhosfeld.com")!

    public let base: URL
    public let session: URLSession

    public init(base: URL = HTTPRelayTransport.defaultURL) {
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

    public func putPairing(_ credentials: RelayCredentials, _ sealed: Data) async throws -> RelayPairingResult {
        let (status, _) = try await request("PUT", "v1/g/\(credentials.group)/pairing", credentials, body: sealed, allow: [200, 201, 409])
        return status == 201 ? .made : status == 200 ? .same : .other
    }

    public func pairing(_ credentials: RelayCredentials) async throws -> Data? {
        do { return try await request("GET", "v1/g/\(credentials.group)/pairing", credentials).1 } catch RelayError.notFound { return nil }
    }

    public func append(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: Data) async throws {
        _ = try await request("POST", "v1/g/\(credentials.group)/s/\(channel)/\(device)", credentials, query: ["generation": generation], body: frames)
    }

    public func read(_ credentials: RelayCredentials, channel: String, after: [String: RelayCursor]) async throws -> (streams: [RelayStream], more: Bool) {
        let cursors = after.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value.text)" }.joined(separator: ",")
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/s/\(channel)", credentials, query: ["after": cursors]).1)
        let streams = (answer["streams"]?.arrayValue ?? []).compactMap { item -> RelayStream? in
            guard let device = item["d"]?.stringValue, let generation = item["g"]?.stringValue, let next = item["next"]?.intValue,
                  let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayStream(device: device, generation: generation, next: next, frames: data)
        }
        return (streams, answer["more"]?.boolValue == true)
    }

    public func putState(_ credentials: RelayCredentials, channel: String, device: String, data: Data, ttl: Int) async throws {
        _ = try await request("PUT", "v1/g/\(credentials.group)/state/\(channel)/\(device)", credentials, query: ["ttl": String(ttl)], body: data)
    }

    public func states(_ credentials: RelayCredentials, channel: String) async throws -> [RelayState] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/state/\(channel)", credentials).1)
        return (answer["states"]?.arrayValue ?? []).compactMap { item in
            guard let device = item["d"]?.stringValue, let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayState(device: device, data: data, at: item["at"]?.doubleValue ?? 0)
        }
    }

    public func send(_ credentials: RelayCredentials, to device: String, data: Data) async throws {
        _ = try await request("POST", "v1/g/\(credentials.group)/m/\(device)", credentials, body: data)
    }

    public func inbox(_ credentials: RelayCredentials, device: String) async throws -> [RelayMessage] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/m/\(device)", credentials).1)
        return (answer["messages"]?.arrayValue ?? []).compactMap { item in
            guard let id = item["id"]?.stringValue, let data = item["data"]?.stringValue.flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return RelayMessage(id: id, data: data)
        }
    }

    public func acknowledge(_ credentials: RelayCredentials, device: String, message: String) async throws {
        _ = try await request("DELETE", "v1/g/\(credentials.group)/m/\(device)/\(message)", credentials)
    }

    public func devices(_ credentials: RelayCredentials) async throws -> [(device: String, connected: Bool)] {
        let answer = json(try await request("GET", "v1/g/\(credentials.group)/devices", credentials).1)
        return (answer["devices"]?.arrayValue ?? []).compactMap { item in
            item["d"]?.stringValue.map { ($0, item["connected"]?.boolValue == true) }
        }
    }

    public func forget(_ credentials: RelayCredentials, device: String) async throws {
        _ = try await request("DELETE", "v1/g/\(credentials.group)/d/\(device)", credentials)
    }

    public func listen(_ credentials: RelayCredentials, device: String, events: @escaping @Sendable (RelayEvent) -> Void) async throws {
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
public final class MemoryRelay: RelayTransport, @unchecked Sendable {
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
    public private(set) var everything = Data()
    public var offline = false

    public init() {}

    private func group(_ credentials: RelayCredentials) throws -> Group {
        if offline { throw RelayError.unreachable }
        guard let group = groups[credentials.group], group.verifier == Data(SHA256.hash(data: credentials.token)) else { throw RelayError.notFound }
        return group
    }

    private func notify(_ group: String, except writer: String?, only: String? = nil, _ event: RelayEvent) {
        let targets = lock.withLock { (listeners[group] ?? []).filter { $0.device != writer && (only == nil || $0.device == only) }.map(\.events) }
        for target in targets { target(event) }
    }

    public func putPairing(_ credentials: RelayCredentials, _ sealed: Data) async throws -> RelayPairingResult {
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

    public func pairing(_ credentials: RelayCredentials) async throws -> Data? {
        try lock.withLock {
            do { return try group(credentials).pairing } catch RelayError.notFound { return nil }
        }
    }

    public func append(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: Data) async throws {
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

    public func read(_ credentials: RelayCredentials, channel: String, after: [String: RelayCursor]) async throws -> (streams: [RelayStream], more: Bool) {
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

    public func putState(_ credentials: RelayCredentials, channel: String, device: String, data: Data, ttl: Int) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.states["\(channel)\u{1}\(device)"] = data.isEmpty ? nil : RelayState(device: device, data: data, at: Date().timeIntervalSince1970)
            groups[credentials.group] = found
            everything += data
        }
        notify(credentials.group, except: device, RelayEvent(kind: "state", channel: channel, device: device))
    }

    public func states(_ credentials: RelayCredentials, channel: String) async throws -> [RelayState] {
        try lock.withLock {
            try group(credentials).states.filter { $0.key.hasPrefix("\(channel)\u{1}") }.map(\.value).sorted { $0.device < $1.device }
        }
    }

    public func send(_ credentials: RelayCredentials, to device: String, data: Data) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.mail[device, default: []].append(RelayMessage(id: UUID().uuidString.replacingOccurrences(of: "-", with: ""), data: data))
            groups[credentials.group] = found
            everything += data
        }
        notify(credentials.group, except: nil, only: device, RelayEvent(kind: "mail", channel: nil, device: device))
    }

    public func inbox(_ credentials: RelayCredentials, device: String) async throws -> [RelayMessage] {
        try lock.withLock { try group(credentials).mail[device] ?? [] }
    }

    public func acknowledge(_ credentials: RelayCredentials, device: String, message: String) async throws {
        try lock.withLock {
            var found = try group(credentials)
            found.mail[device]?.removeAll { $0.id == message }
            groups[credentials.group] = found
        }
    }

    public func devices(_ credentials: RelayCredentials) async throws -> [(device: String, connected: Bool)] {
        try lock.withLock {
            let found = try group(credentials)
            let live = Set((listeners[credentials.group] ?? []).map(\.device))
            var all = Set(found.streams.keys.compactMap { $0.components(separatedBy: "\u{1}").last })
            all.formUnion(found.states.values.map(\.device))
            return all.sorted().map { ($0, live.contains($0)) }
        }
    }

    public func forget(_ credentials: RelayCredentials, device: String) async throws {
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

    public func listen(_ credentials: RelayCredentials, device: String, events: @escaping @Sendable (RelayEvent) -> Void) async throws {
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

// MARK: Live state (open tabs, Take Over, recipe timers)

/// Sealing for the relay's states and messages, with the pairing's live key.
public enum RelayLive {
    public static func seal(_ plain: Data, _ credentials: RelayCredentials) throws -> Data {
        try ChaChaPoly.seal(plain, using: credentials.liveKey).combined
    }

    public static func open(_ data: Data, _ credentials: RelayCredentials) -> Data? {
        guard let box = try? ChaChaPoly.SealedBox(combined: data) else { return nil }
        return try? ChaChaPoly.open(box, using: credentials.liveKey)
    }

    /// Whether a sealed pairing record opens with this code's pairing key: the
    /// code is right and the group is Lima's.
    public static func pairingOpens(_ sealed: Data, _ credentials: RelayCredentials) -> Bool {
        guard let box = try? ChaChaPoly.SealedBox(combined: sealed), let plain = try? ChaChaPoly.open(box, using: credentials.pairingKey),
              let record = try? JSONDecoder().decode(RelayPairing.self, from: plain) else { return false }
        return record.check == RelayPairing.check
    }
}
