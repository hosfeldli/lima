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

    let relay = SyncRelay(transport: transport)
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
    for _ in 0..<40 where heard.all.count < 2 { try await Task.sleep(for: .milliseconds(50)) }
    // First that the connection is up (the browser catches up then), then the change.
    #expect(heard.all.map(\.kind) == ["open", "state"])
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
                                           "title": .string("Quarterly plan"), "selected": .bool(true), "used": .number(5),
                                           "since": .number(4), "took": .number(3)])])
    #expect(await call(a, "sync.tabs.publish", ["tabs": tabs, "name": .string("Studio Mac"), "active": .bool(true)]).ok)
    let others = await call(b, "sync.tabs.others").result
    let mac = try #require(others?["macs"]?.arrayValue?.first)
    #expect(mac["name"]?.stringValue == "Studio Mac")
    #expect(mac["tabs"]?.arrayValue?.first?["title"]?.stringValue == "Quarterly plan")
    #expect(mac["tabs"]?.arrayValue?.first?["since"]?.doubleValue == 4 && mac["tabs"]?.arrayValue?.first?["took"]?.doubleValue == 3,
            "when it came to front and when it was taken over decide which Mac holds it")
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

@Test(.timeLimit(.minutes(1))) func aPageInUseOnAnotherMacIsFollowedLiveSealedAndHeldToSensibleSizes() async throws {
    let (a, dirA) = try await openRuntime(), (b, dirB) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dirA); try? FileManager.default.removeItem(at: dirB) }
    let folder = dirA.appendingPathComponent("no-icloud")
    for runtime in [a, b] {
        runtime.notebookSync = NotebookSync(store: runtime.store, folder: folder, relay: TestRelays.relay(for: folder))
    }
    #expect(await call(a, "sync.view.publish", ["key": .string("https://docs.example/plan")]).error != nil, "needs pairing")
    let code = try await a.notebookSync.pair(code: nil)
    _ = try await b.notebookSync.pair(code: code)
    // A tab B is viewing says so in A's list of open tabs.
    let tabs: JSONValue = .array([.object(["key": .string("https://docs.example/plan"), "url": .string("https://docs.example/plan"), "selected": .bool(true), "viewing": .bool(true)])])
    #expect(await call(b, "sync.tabs.publish", ["tabs": tabs]).ok)
    #expect(await call(a, "sync.tabs.others").result?["macs"]?.arrayValue?.first?["tabs"]?.arrayValue?.first?["viewing"] == .bool(true))

    let fields: JSONValue = .array([.object(["f": .string("#notes"), "v": .string("Draft from Studio " + String(repeating: "x", count: 30_000))]),
                                    .object(["f": .string("#agree"), "c": .bool(true)]), .object(["f": .string(""), "v": .string("no id")]),
                                    .object(["f": .string("#nothing")])] + (0..<300).map { .object(["f": .string("#f\($0)"), "v": .string("\($0)")]) })
    #expect(await call(a, "sync.view.publish", ["key": .string("https://docs.example/plan"), "url": .string("https://docs.example/plan#part"),
                                               "scroll": .object(["x": .number(0), "y": .number(1200.4)]), "fields": fields, "seq": .number(3)]).ok)
    let views = try #require(await call(b, "sync.view.others").result?["views"]?.arrayValue)
    let view = try #require(views.first)
    #expect(views.count == 1 && view["key"]?.stringValue == "https://docs.example/plan" && view["seq"] == .number(3))
    #expect(view["scroll"]?["y"] == .number(1200))
    let sent = view["fields"]?.arrayValue ?? []
    #expect(sent.count == 200, "at most 200 fields, each with an id and a value or a tick")
    #expect(sent.first?["v"]?.stringValue?.count == 20_000 && sent[1]["c"] == .bool(true))
    #expect(await call(a, "sync.view.others").result?["views"]?.arrayValue?.isEmpty == true, "a Mac doesn't follow itself")
    #expect(TestRelays.memory(for: folder).everything.range(of: Data("Draft from Studio".utf8)) == nil, "the relay sees sealed bytes only")

    // No key: this Mac holds nothing in front any more, and the state goes.
    #expect(await call(a, "sync.view.publish").ok)
    #expect(await call(b, "sync.view.others").result?["views"]?.arrayValue?.isEmpty == true)
    for method in ["sync.view.publish", "sync.view.others"] {
        #expect(await call(a, method, origin: .mcp).error?.code == .notAuthorized, "\(method)")
    }
}


@Test(.timeLimit(.minutes(1))) func cookbookTimersTravelSealedHeldToTheirShapeAndOnlyWhileCookbookSyncIsOn() async throws {
    let (a, dirA) = try await openRuntime(), (b, dirB) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dirA); try? FileManager.default.removeItem(at: dirB) }
    let folder = dirA.appendingPathComponent("no-icloud")
    for runtime in [a, b] {
        runtime.notebookSync = NotebookSync(store: runtime.store, folder: folder, relay: TestRelays.relay(for: folder))
    }
    #expect(await call(a, "sync.timers.publish", ["timers": .array([])]).error != nil, "needs pairing")
    let code = try await a.notebookSync.pair(code: nil)
    _ = try await b.notebookSync.pair(code: code)
    let now = Date().timeIntervalSince1970 * 1000
    let soup: JSONValue = .object(["sid": .string("soup-1/2/0"), "state": .string("running"), "rev": .number(now), "by": .string("aa"),
                                   "title": .string("Tomato soup " + String(repeating: "x", count: 500)), "label": .string("Step 3, 20 min"),
                                   "durationMs": .number(1_200_000), "endsAt": .number(now + 1_200_000), "extra": .string("left out")])
    let timers: JSONValue = .array([soup,
        .object(["sid": .string("../etc/1/1"), "state": .string("running"), "rev": .number(now), "durationMs": .number(1000), "endsAt": .number(now)]),
        .object(["sid": .string("soup-1/3/0"), "state": .string("melting"), "rev": .number(now), "durationMs": .number(1000)]),
        .object(["sid": .string("soup-1/4/0"), "state": .string("running"), "rev": .number(now), "durationMs": .number(1000)]),
        .object(["sid": .string("soup-1/5/1"), "state": .string("reset"), "rev": .number(now), "by": .string("aa")])]
        + (0..<100).map { .object(["sid": .string("bulk/\($0)/0"), "state": .string("paused"), "rev": .number(now), "durationMs": .number(60_000), "remainingMs": .number(1)]) })
    let runs: JSONValue = .array([.object(["cookbook": .string("soup-1"), "rev": .number(now), "by": .string("aa"), "steps": .number(6), "step": .number(40)]),
                                  .object(["cookbook": .string("no good"), "rev": .number(now)])])
    let sent = await call(a, "sync.timers.publish", ["timers": timers, "runs": runs, "name": .string("Kitchen Mac")])
    #expect(sent.result?["sent"] == .bool(true))
    #expect(TestRelays.memory(for: folder).everything.range(of: Data("Tomato soup".utf8)) == nil, "the relay sees sealed bytes only")

    let others = try #require(await call(b, "sync.timers.others").result)
    let states = try #require(others["states"]?.arrayValue)
    #expect(states.count == 1 && states[0]["name"]?.stringValue == "Kitchen Mac" && states[0]["v"] == .number(1))
    #expect(others["me"]?.stringValue?.isEmpty == false && others["me"] != states[0]["device"], "B's own handle, for stamping its changes")
    let got = states[0]["timers"]?.arrayValue ?? []
    #expect(got.count == 60, "at most 60 timers, the unreadable ones left out")
    #expect(got[0]["sid"]?.stringValue == "soup-1/2/0" && got[0]["cookbook"]?.stringValue == "soup-1" && got[0]["step"] == .number(2) && got[0]["index"] == .number(0))
    #expect(got[0]["title"]?.stringValue?.count == 120 && got[0]["extra"] == nil && got[0]["endsAt"] == .number((now + 1_200_000).rounded()))
    #expect(got[1]["sid"]?.stringValue == "soup-1/5/1" && got[1]["state"]?.stringValue == "reset", "a reset travels as a tombstone")
    let run = try #require(states[0]["runs"]?.arrayValue)
    #expect(run.count == 1 && run[0]["step"] == .number(5) && run[0]["stopped"] == .bool(false))
    #expect(await call(a, "sync.timers.others").result?["states"]?.arrayValue?.isEmpty == true, "a Mac doesn't read itself")

    // Cookbook sync off on A: its timers leave the relay, and it hears none.
    _ = await call(a, "sync.setKind", ["kind": .string("cookbook"), "on": .bool(false)])
    #expect(await call(a, "sync.timers.publish", ["timers": .array([soup])]).result?["sent"] == .bool(false))
    #expect(await call(b, "sync.timers.others").result?["states"]?.arrayValue?.isEmpty == true)
    #expect(await call(b, "sync.timers.publish", ["timers": .array([soup])]).ok)
    #expect(await call(a, "sync.timers.others").result?["on"] == .bool(false))
    #expect(await call(a, "sync.timers.others").result?["states"]?.arrayValue?.isEmpty == true)
    for method in ["sync.timers.publish", "sync.timers.others"] {
        #expect(await call(a, method, origin: .mcp).error?.code == .notAuthorized, "\(method)")
    }
}
