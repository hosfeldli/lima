import Foundation
import LimaRelay
import Observation

/// The phone's pairing with your Macs: the same sync code and the same sealed
/// relay as a Mac (native/Sources/LimaRelay). The code and this phone's random
/// device id are kept in Application Support/Lima/Sync/pairing.json with complete
/// file protection; nothing goes in the Keychain or iCloud.
///
/// While Lima is in the foreground and paired, one server-sent-events connection
/// tells the phone when a Mac's recipe timers change. iOS doesn't keep it open in
/// the background, so what changed meanwhile is read when Lima is open again.
@Observable
@MainActor
final class PhoneSync {
    static let shared = PhoneSync(root: LocalFiles.root.appendingPathComponent("Sync", isDirectory: true))
    /// The phone's name on the relay, as your Macs show it.
    static let name = "iPhone"

    enum Failure: LocalizedError, Equatable {
        case badCode, wrongCode, unreachable, refused

        var errorDescription: String? {
            switch self {
            case .badCode: "That isn't a sync code. It has 26 letters and numbers, like the one in your Mac's Sync window."
            case .wrongCode: "That code doesn't open any of your Macs' sync. Check it in Lima's Sync window on your Mac."
            case .unreachable: "Lima couldn't reach its sync server. Check the phone's connection and try again."
            case .refused: "Lima's sync server didn't take the code just now. Try again in a minute."
            }
        }
    }

    private(set) var code: String?
    private(set) var device: String
    /// A short status for the Sync screen ("Up to date", "Couldn't reach …").
    private(set) var problem: String?
    private(set) var lastHeard: Date?

    @ObservationIgnored let transport: RelayTransport
    @ObservationIgnored private let root: URL
    @ObservationIgnored private var listening: Task<Void, Never>?
    /// Called when a channel changed on the relay (by its name, "timers").
    @ObservationIgnored var onChange: [String: @MainActor () async -> Void] = [:]
    /// Also told of every change by name ("tabs", "view", "records", "message"
    /// for this phone's mail; "*" once connected), for features that share a
    /// channel with another (PhoneTabs).
    @ObservationIgnored var listeners: [@MainActor (String) async -> Void] = []
    /// Run before Turn Off forgets the code, while the phone can still write.
    @ObservationIgnored var beforeTurnOff: [@MainActor () async -> Void] = []
    /// The channels the push connection names, besides `onChange`'s.
    static let heardChannels = ["tabs", "view", "records"]

    init(root: URL, transport: RelayTransport? = nil) {
        self.root = root
        self.transport = transport ?? HTTPRelayTransport(base: Self.relayURL)
        let saved = LocalFiles.read(root.appendingPathComponent("pairing.json"))
        code = saved?["code"].string
        device = saved?["device"].string ?? Self.newDevice()
    }

    var paired: Bool { code != nil }
    var credentials: RelayCredentials? { code.flatMap { try? RelayCredentials(code: $0) } }
    /// This phone's opaque handle on the relay, which also stamps its timer changes.
    var handle: String? { credentials?.handle(device) }

    /// Lima's relay. A DEBUG build takes another from `LIMA_RELAY_URL` or the
    /// `-LimaRelayURL` launch argument, as the Mac's tests do.
    static var relayURL: URL {
        #if DEBUG
        let environment = ProcessInfo.processInfo.environment["LIMA_RELAY_URL"]
        let argument = UserDefaults.standard.string(forKey: "LimaRelayURL")
        if let text = environment ?? argument, let url = URL(string: text) { return url }
        #endif
        return HTTPRelayTransport.defaultURL
    }

    /// Checks `typed` against the relay: the pairing record must exist and open
    /// with the code's pairing key. Then the phone keeps the code.
    func pair(_ typed: String) async throws {
        guard let normalized = try? RelayCode.normalize(typed), let credentials = try? RelayCredentials(code: normalized) else {
            throw Failure.badCode
        }
        let sealed: Data?
        do { sealed = try await transport.pairing(credentials) } catch RelayError.unreachable {
            throw Failure.unreachable
        } catch {
            throw Failure.refused
        }
        guard let sealed, RelayLive.pairingOpens(sealed, credentials) else { throw Failure.wrongCode }
        code = RelayCode.format(normalized)
        problem = nil
        try save()
        startListening()
        for change in onChange.values { await change() }
        for listener in listeners { await listener("*") }
    }

    /// Forgets the code. The phone's timers leave the relay; your Macs keep theirs.
    func turnOff() async {
        for hook in beforeTurnOff { await hook() }
        stopListening()
        if let credentials, let handle {
            try? await transport.putState(credentials, channel: credentials.channel("timers"), device: handle, data: Data(), ttl: 10)
        }
        code = nil
        problem = nil
        lastHeard = nil
        device = Self.newDevice()
        try? save()
    }

    private func save() throws {
        var value: JSON = ["device": .string(device)]
        if let code { value["code"] = .string(code) }
        try LocalFiles.write(value, to: root.appendingPathComponent("pairing.json"))
    }

    private static func newDevice() -> String {
        "iphone-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    // MARK: State on the relay

    /// Puts this phone's state on `channel`, sealed with the live key.
    func put(_ value: JSON, channel: String, ttl: Int) async throws {
        guard let credentials, let handle else { return }
        let sealed = try RelayLive.seal(value.data, credentials)
        do {
            try await transport.putState(credentials, channel: credentials.channel(channel), device: handle, data: sealed, ttl: ttl)
            problem = nil
        } catch {
            problem = Self.describe(error)
            throw error
        }
    }

    /// Every device's state on `channel` that opens with this pairing's key.
    func states(_ channel: String) async throws -> [(device: String, value: JSON)] {
        guard let credentials else { return [] }
        do {
            let found = try await transport.states(credentials, channel: credentials.channel(channel))
            problem = nil
            lastHeard = Date()
            return found.compactMap { state in
                guard let plain = RelayLive.open(state.data, credentials), let value = try? JSON.parse(plain) else { return nil }
                return (state.device, value)
            }
        } catch {
            problem = Self.describe(error)
            throw error
        }
    }

    private static func describe(_ error: Error) -> String {
        if case RelayError.unreachable = error { return "Lima couldn't reach its sync server. It tries again when Lima is next open." }
        return "Lima's sync server didn't answer as expected."
    }

    // MARK: Listening, in the foreground only

    /// Hears pushed changes while Lima is in front: reconnecting at once when the
    /// relay ends a connection, after a failure in half a second doubling to 30 s.
    func startListening() {
        guard listening == nil, let credentials, let handle else { return }
        let transport = transport
        let names = Dictionary(uniqueKeysWithValues: Set(onChange.keys).union(Self.heardChannels).map { (credentials.channel($0), $0) })
        listening = Task { [weak self] in
            var delay: UInt64 = 500
            while !Task.isCancelled {
                let began = Date()
                do {
                    try await transport.listen(credentials, device: handle) { event in
                        // Mail is this phone's own (Take Over); a device going away changes who holds a page.
                        let name = event.kind == "open" ? "*" : event.kind == "mail" ? "message"
                            : event.kind == "away" || event.kind == "left" ? "tabs" : event.channel.flatMap { names[$0] }
                        guard let name else { return }
                        Task { @MainActor in await self?.heard(name) }
                    }
                    if Task.isCancelled { return }
                    if Date().timeIntervalSince(began) > 10 { delay = 500; continue }
                } catch {
                    if Task.isCancelled { return }
                    if case RelayError.notFound = error { return }
                }
                try? await Task.sleep(nanoseconds: delay * 1_000_000)
                delay = min(30_000, delay * 2)
            }
        }
    }

    func stopListening() {
        listening?.cancel()
        listening = nil
    }

    private func heard(_ name: String) async {
        if name == "*" {
            // Connected: read what came while it was down.
            for change in onChange.values { await change() }
        } else {
            await onChange[name]?()
        }
        for listener in listeners { await listener(name) }
    }
}
