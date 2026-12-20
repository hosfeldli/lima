import CryptoKit
import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime

@Test func aCodeGivesTheRelayOpaqueIdsAndKeysOnSeparateBranches() throws {
    let code = NotebookSync.newCode()
    let one = try RelayCredentials(code: code), again = try RelayCredentials(code: code.lowercased())
    let other = try RelayCredentials(code: NotebookSync.newCode())
    #expect(one.group == again.group && one.token == again.token)
    #expect(one.group != other.group)
    #expect(one.group.count == 32 && one.group.allSatisfy(\.isHexDigit))
    #expect(one.channel("records") != one.channel("notebook"))
    #expect(one.channel("records") != other.channel("records"), "channel ids say nothing across pairings")
    #expect(one.handle("device-1") != other.handle("device-1"))
    // The token the relay sees is not a key that opens anything.
    let token = SymmetricKey(data: one.token)
    let sealed = try NotebookSync.seal(Data("x".utf8), RecordSync.key(code))
    #expect(throws: (any Error).self) { try NotebookSync.open(sealed, token) }
    #expect(one.bearer.hasPrefix("Bearer ") && !one.bearer.contains("+") && !one.bearer.contains("="))
}

@Test func liveStateIsSealedAndOnlyTheSamePairingOpensIt() throws {
    let code = NotebookSync.newCode()
    let credentials = try RelayCredentials(code: code)
    let value: JSONValue = .object(["tabs": .array([.object(["url": .string("https://bank.example/account")])])])
    let sealed = try SyncRelay.sealLive(value, credentials)
    #expect(sealed.range(of: Data("bank.example".utf8)) == nil)
    #expect(SyncRelay.openLive(sealed, credentials) == value)
    #expect(SyncRelay.openLive(sealed, try RelayCredentials(code: NotebookSync.newCode())) == nil)
}

@Test func theHelpersAnswerIsReadAndTheAccountIsHashed() {
    #expect(ICloudAccountHelper.parse(Data(#"{"status":"ok","hash":"abc"}"#.utf8)) == .account(source: "ck", hash: "abc"))
    #expect(ICloudAccountHelper.parse(Data(#"{"status":"signedOut"}"#.utf8)) == .signedOut)
    #expect(ICloudAccountHelper.parse(Data("junk".utf8)) == .unavailable("the helper didn't answer"))
    let hash = ICloudAccountHelper.hash(recordName: "_abc123")
    #expect(hash.count == 64 && !hash.contains("abc123"))
    #expect(ICloudAccountHelper.containerIdentifier(bundle: "dev.lima.browser.helper") == "iCloud.dev.lima.browser")
    // Only a test profile may stand in for the account.
    #expect(HelperICloudAccount.standard(environment: ["LIMA_ICLOUD_ACCOUNT": "x"]) is HelperICloudAccount)
    #expect(HelperICloudAccount.standard(environment: ["LIMA_ICLOUD_ACCOUNT": "x", "LIMA_KEY_FILE": "/k"]) is FixedICloudAccount)
}

/// services/sync-relay/relay.py on a free port, for the HTTPS client's checks.
private final class LocalRelay: @unchecked Sendable {
    let process = Process()
    let url: URL

    init?() {
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("services/sync-relay/relay.py")
        guard FileManager.default.fileExists(atPath: script.path), FileManager.default.fileExists(atPath: "/usr/bin/python3") else { return nil }
        let port = Int.random(in: 20_000..<40_000)
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = [script.path]
        process.environment = ["RELAY_DB": ":memory:", "HOST": "127.0.0.1", "PORT": String(port), "PATH": "/usr/bin:/bin"]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return nil }
        url = URL(string: "http://127.0.0.1:\(port)")!
        // It prints "listening on …" once it's ready.
        _ = output.fileHandleForReading.availableData
    }

    deinit { process.terminate() }
}

@Test(.timeLimit(.minutes(1))) func theHTTPSClientTalksToTheRealRelay() async throws {
    guard let local = LocalRelay() else { return }
    let transport = HTTPRelayTransport(base: local.url)
    let code = NotebookSync.newCode()
    let credentials = try RelayCredentials(code: code)
    #expect(try await transport.pairing(credentials) == nil, "an unknown pairing looks like a wrong code")
    #expect(try await transport.putPairing(credentials, Data("sealed".utf8)) == .made)
    #expect(try await transport.putPairing(credentials, Data("sealed".utf8)) == .same)
    #expect(try await transport.pairing(credentials) == Data("sealed".utf8))

    let relay = SyncRelay(transport: transport, account: FixedICloudAccount("a"))
    let frames = [NotebookSync.frame(Data("one".utf8)), NotebookSync.frame(Data("two".utf8))]
    #expect(try await relay.appendFrames(credentials, channel: "records", device: "mac-a", generation: "gen-00001", frames: frames) == 14)
    let streams = try await relay.readAll(credentials, channel: "records", cursors: [:])
    #expect(streams.count == 1 && NotebookSync.unframe(streams[0].frames).records.map { String(decoding: $0, as: UTF8.self) } == ["one", "two"])
    let cursor = ["\(streams[0].device)": "\(streams[0].generation):\(streams[0].next)"]
    #expect(try await relay.readAll(credentials, channel: "records", cursors: cursor).isEmpty)

    // Pushed changes arrive over server-sent events.
    let heard = HeardEvents()
    let listening = Task { try? await transport.listen(credentials, device: credentials.handle("mac-b")) { heard.add($0) } }
    try await Task.sleep(for: .milliseconds(400))
    try await transport.putState(credentials, channel: credentials.channel("tabs"), device: credentials.handle("mac-a"), data: Data("open".utf8), ttl: 120)
    for _ in 0..<40 where heard.all.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
    #expect(heard.all.first?.kind == "state")
    listening.cancel()
    #expect(try await transport.states(credentials, channel: credentials.channel("tabs")).map(\.data) == [Data("open".utf8)])

    try await transport.send(credentials, to: credentials.handle("mac-b"), data: Data("take".utf8))
    let inbox = try await transport.inbox(credentials, device: credentials.handle("mac-b"))
    #expect(inbox.map(\.data) == [Data("take".utf8)])
    try await transport.acknowledge(credentials, device: credentials.handle("mac-b"), message: inbox[0].id)
    #expect(try await transport.inbox(credentials, device: credentials.handle("mac-b")).isEmpty)
    #expect(try await transport.devices(credentials).map(\.device).contains(credentials.handle("mac-a")))
    // A wrong token sees nothing.
    let wrong = try RelayCredentials(code: NotebookSync.newCode())
    await #expect(throws: RelayError.notFound) { _ = try await transport.read(wrong, channel: credentials.channel("records"), after: [:]) }
}

final class HeardEvents: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [RelayEvent] = []
    var all: [RelayEvent] { lock.withLock { list } }
    func add(_ event: RelayEvent) { lock.withLock { list.append(event) } }
}

@Test(.timeLimit(.minutes(1))) func tabsOpenOnAnotherMacAndTakeOverTravelSealed() async throws {
    let (a, dirA) = try await openRuntime(), (b, dirB) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dirA); try? FileManager.default.removeItem(at: dirB) }
    let folder = dirA.appendingPathComponent("no-icloud")
    for runtime in [a, b] {
        runtime.notebookSync = NotebookSync(store: runtime.store, folder: folder, relay: TestRelays.relay(for: folder))
    }
    #expect(await call(a, "sync.tabs.others").error != nil, "needs pairing")
    let code = try await a.notebookSync.pair(code: nil)
    _ = try await b.notebookSync.pair(code: code)
    let tabs: JSONValue = .array([.object(["key": .string("https://docs.example/plan"), "url": .string("https://docs.example/plan"),
                                           "title": .string("Quarterly plan"), "selected": .bool(true), "used": .number(5)])])
    #expect(await call(a, "sync.tabs.publish", ["tabs": tabs, "name": .string("Studio Mac"), "active": .bool(true)]).ok)
    let others = await call(b, "sync.tabs.others").result
    let mac = try #require(others?["macs"]?.arrayValue?.first)
    #expect(mac["name"]?.stringValue == "Studio Mac")
    #expect(mac["tabs"]?.arrayValue?.first?["title"]?.stringValue == "Quarterly plan")
    #expect(await call(a, "sync.tabs.others").result?["macs"]?.arrayValue?.isEmpty == true, "a Mac doesn't list itself")
    #expect(TestRelays.memory(for: folder).everything.range(of: Data("Quarterly".utf8)) == nil)

    // B asks A for the tab; A's inbox has it once.
    let to = try #require(mac["device"]?.stringValue)
    #expect(await call(b, "sync.message.send", ["to": .string(to), "type": .string("takeover-request"),
                                                "body": .object(["key": .string("https://docs.example/plan")])]).ok)
    #expect(await call(b, "sync.message.send", ["to": .string(to), "type": .string("run-script")]).error != nil, "only Take Over messages")
    let inbox = await call(a, "sync.message.inbox").result?["messages"]?.arrayValue ?? []
    #expect(inbox.count == 1 && inbox[0]["type"]?.stringValue == "takeover-request")
    #expect(inbox[0]["body"]?["key"]?.stringValue == "https://docs.example/plan")
    #expect(await call(a, "sync.message.inbox").result?["messages"]?.arrayValue?.isEmpty == true)
    for method in ["sync.tabs.publish", "sync.tabs.others", "sync.message.send", "sync.message.inbox"] {
        #expect(await call(a, method, origin: .mcp).error?.code == .notAuthorized, "\(method)")
    }
}
