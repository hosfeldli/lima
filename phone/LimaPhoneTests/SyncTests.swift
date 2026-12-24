import CryptoKit
import Foundation
import LimaRelay
import Testing
@testable import Lima

/// The phone pairs like a Mac and its recipe timers merge with Lima's own
/// timer-sync module. The fixed values match native/Tests/LimaRelayTests and
/// phone/scripts/relay_crypto.py.
@MainActor
struct SyncTests {
    static let code = "7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a"
    static let other = "B3QK2-1F5HB-2XTNK-KBZYZ-00GHQ-8"

    @Test func aCodeDerivesTheSameIdsAsOnTheMac() throws {
        let credentials = try RelayCredentials(code: Self.code)
        #expect(credentials.group == "a04c6eabb6d2d8c181e5854e25686f64")
        #expect(credentials.channel("timers") == "4c1df05b9d70b84e")
        #expect(credentials.handle("phone-device-1") == "36a96cd7204357673f3c")
        #expect(credentials.bearer == "Bearer bC8gZ2-uKNWZUrMKJHy4Z2p0aWQKRlkX4ptZb9usByU")
    }

    @Test func whatTheMacSealsOpensHereAndTheOtherWayRound() throws {
        let credentials = try RelayCredentials(code: Self.code)
        // Sealed by relay_crypto.py, as the Mac's SyncRelay.sealLive seals.
        let fixed = Data(hexString: "000102030405060708090a0b7fb8dd7db4b88ac73e5c55eac8a38d7a1b13a0d627c95abba0234dfd8796b634b0")
        #expect(RelayLive.open(fixed, credentials) == Data(#"{"hello":"phone"}"#.utf8))
        let value: JSON = ["v": 1, "name": "iPhone", "timers": []]
        let sealed = try RelayLive.seal(value.data, credentials)
        #expect(sealed.range(of: Data("iPhone".utf8)) == nil)
        #expect(try JSON.parse(#require(RelayLive.open(sealed, credentials))) == value)
        #expect(RelayLive.open(sealed, try RelayCredentials(code: Self.other)) == nil)
    }

    @Test func timerSyncMergesThroughTheModuleHost() async throws {
        let now = 1_800_000_000_000.0
        let older: JSON = ["timers": [["sid": "r-1/2/0", "state": "running", "rev": .number(now - 5000), "by": "aa", "durationMs": 60000, "endsAt": .number(now + 60000)]]]
        let newer: JSON = ["timers": [["sid": "r-1/2/0", "state": "paused", "rev": .number(now - 1000), "by": "bb", "durationMs": 60000, "remainingMs": 30000]]]
        let merged = try await ModuleHost.shared.call("timer-sync.sys.mjs", "mergeTimers", [[older, newer], .number(now)])
        #expect(merged["timers"].items.count == 1)
        #expect(merged["timers"][0]["state"] == "paused")
        #expect(merged["timers"][0]["step"] == 2 && merged["timers"][0]["index"] == 0 && merged["timers"][0]["cookbook"] == "r-1")
        #expect(try await ModuleHost.shared.call("timer-sync.sys.mjs", "timerSyncId", ["r-1", 2, 0]) == .string(CookTimers.syncID("r-1", 2, 0)))
    }

    @Test func aTimerKeepsItsPlaceInTheStepsOwnTimesWhenOthersAreHidden() async throws {
        let record: JSON = ["id": "r-2", "title": "Bread", "recipe": ["title": "Bread", "steps": [
            ["text": "Proof, then bake.", "timers": [["minutes": 5, "optional": true, "label": "5 min"], ["minutes": 30, "label": "30 min"]]],
            ["text": "Let it cool on a rack."],
        ]]]
        let facts = try await ModuleHost.shared.call("phone-cookbook.js", "view", [record], as: RecipeFacts.self)
        #expect(facts.steps[0].timers.map(\.index) == [1], "the hidden optional time keeps index 0")
        #expect(facts.steps[1].timers.allSatisfy { $0.index == 0 && $0.typical })
    }

    @Test func pairingChecksTheCodeAgainstTheRelay() async throws {
        let (relay, folder) = try await Self.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        await #expect(throws: PhoneSync.Failure.badCode) { try await sync.pair("12345") }
        await #expect(throws: PhoneSync.Failure.wrongCode) { try await sync.pair(Self.other) }
        #expect(!sync.paired)
        try await sync.pair(Self.code)
        #expect(sync.code == "7K2QM-8D4XR-0VNB3-HJ5TC-WYP9G-A")
        // Kept with complete protection, read back by the next launch.
        let file = folder.appendingPathComponent("pairing.json")
        #expect(PhoneSync(root: folder, transport: relay).code == sync.code)
        #expect(FileManager.default.fileExists(atPath: file.path))
        // The Simulator doesn't keep protection classes; a device does.
        #if !targetEnvironment(simulator)
        #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.protectionKey] as? FileProtectionType == .complete)
        #endif
        let device = sync.device
        await sync.turnOff()
        #expect(!sync.paired && sync.device != device)
        #expect(PhoneSync(root: folder, transport: relay).code == nil)
    }

    @Test func aTimerStartedHereReachesTheRelayAndAMacsPauseComesBack() async throws {
        let (relay, folder) = try await Self.macPaired()
        let sync = PhoneSync(root: folder, transport: relay)
        try await sync.pair(Self.code)
        let timers = CookTimers(file: folder.appendingPathComponent("timers.json"), sync: sync, cookbook: { _ in true })
        let started = timers.start(label: "10 min", recipe: "soup-1", recipeTitle: "Soup", step: 3, index: 0, seconds: 600)
        #expect(started.sid == "soup-1/3/0" && started.by == sync.handle)
        await timers.publish()

        let credentials = try RelayCredentials(code: Self.code)
        let states = try await relay.states(credentials, channel: credentials.channel("timers"))
        let phone = try #require(states.first { $0.device == sync.handle })
        let picture = try JSON.parse(#require(RelayLive.open(phone.data, credentials)))
        #expect(picture["v"] == 1 && picture["name"] == "iPhone")
        #expect(picture["timers"][0]["sid"] == "soup-1/3/0" && picture["timers"][0]["state"] == "running")

        // A Mac pauses it a moment later, and starts another on step 4.
        let rev = started.rev + 1000
        let mac: JSON = ["v": 1, "name": "Kitchen Mac", "at": .number(rev), "timers": [
            ["sid": "soup-1/3/0", "state": "paused", "rev": .number(rev), "by": "ffff", "durationMs": 600_000, "remainingMs": 500_000, "title": "Soup", "label": "10 min"],
            ["sid": "soup-1/4/1", "state": "running", "rev": .number(rev), "by": "ffff", "durationMs": 60_000, "endsAt": .number(rev + 60_000), "title": "Soup", "label": "1 min"],
        ], "runs": []]
        try await relay.putState(credentials, channel: credentials.channel("timers"), device: credentials.handle("mac-1"),
                                 data: RelayLive.seal(mac.data, credentials), ttl: 600)
        await timers.pull()
        #expect(timers.timer(recipe: "soup-1", step: 3, index: 0)?.state == .paused)
        #expect(timers.timer(recipe: "soup-1", step: 4, index: 1)?.state == .running)

        // Reset here wins over the Mac's pause, and stays as a tombstone.
        timers.reset("soup-1/3/0")
        #expect(timers.timer(recipe: "soup-1", step: 3, index: 0) == nil)
        await timers.publish()
        let again = try await relay.states(credentials, channel: credentials.channel("timers")).first { $0.device == sync.handle }
        let mine = try JSON.parse(#require(again.flatMap { RelayLive.open($0.data, credentials) }))
        #expect(mine["timers"].items.first { $0["sid"] == "soup-1/3/0" }?["state"] == "reset")
        #expect(mine["timers"].items.contains { $0["sid"] == "soup-1/4/1" }, "the phone passes on what it heard")
    }

    @Test func pauseResumeAndAddFiveChangeTheTimeLeft() throws {
        let folder = try Self.folder()
        let timers = CookTimers(file: folder.appendingPathComponent("timers.json"), sync: PhoneSync(root: folder, transport: MemoryRelay()), cookbook: { _ in false })
        let timer = timers.start(label: "2 min", recipe: "page-recipe", recipeTitle: "Bread", step: 0, index: 0, seconds: 120)
        timers.pause(timer.sid)
        let paused = try #require(timers.timer(recipe: "page-recipe", step: 0, index: 0))
        #expect(paused.state == .paused && paused.left(at: Date()) <= 120 && paused.rev > timer.rev)
        timers.addFive(timer.sid)
        #expect(try #require(timers.timer(recipe: "page-recipe", step: 0, index: 0)).left(at: Date()) > 400)
        timers.resume(timer.sid)
        #expect(timers.timer(recipe: "page-recipe", step: 0, index: 0)?.status(at: Date()) == .running)
        timers.reset(timer.sid)
        #expect(timers.timers(for: "page-recipe").isEmpty)
    }

    /// A relay in memory where a Mac has made the pairing for `code`.
    static func macPaired() async throws -> (MemoryRelay, URL) {
        let relay = MemoryRelay()
        let credentials = try RelayCredentials(code: code)
        let sealed = try ChaChaPoly.seal(try JSONEncoder().encode(RelayPairing(made: 1)), using: credentials.pairingKey).combined
        _ = try await relay.putPairing(credentials, sealed)
        return (relay, try folder())
    }

    static func folder() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("lima-sync-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

private extension Data {
    init(hexString: String) {
        var bytes: [UInt8] = []
        var index = hexString.startIndex
        while index < hexString.endIndex {
            let next = hexString.index(index, offsetBy: 2)
            bytes.append(UInt8(hexString[index..<next], radix: 16)!)
            index = next
        }
        self.init(bytes)
    }
}
