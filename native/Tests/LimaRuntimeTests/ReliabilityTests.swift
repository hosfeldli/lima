import CryptoKit
import Foundation
import LimaStorage
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

private let key = Curve25519.Signing.PrivateKey()

private func signed(_ object: [String: Any], with signer: Curve25519.Signing.PrivateKey = key) throws -> (Data, Data) {
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return (data, Data(try signer.signature(for: data).base64EncodedString().utf8))
}

private func feed(build: Int = 6_003_003, published: Date = Date(timeIntervalSince1970: 1_800_000_000), percent: Double? = nil,
                  hours: Double? = nil, critical: Bool = false) -> UpdateFeed {
    UpdateFeed(schemaVersion: 1, channel: "stable", version: "6.3.3", build: build, minimumSystemVersion: "14.0", url: "https://x/z",
               sha256: "", bytes: 1, engine: "", commit: "", publishedAt: ISO8601DateFormatter().string(from: published),
               critical: critical, notesUrl: nil, rolloutHours: hours, rolloutPercent: percent, chunks: nil)
}

// MARK: The remote switch and other signed files (E4)

@Test func aSignedSwitchIsKeptAndABadSignatureIgnored() throws {
    let updates = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: updates) }
    let (data, signature) = try signed(["schemaVersion": 1, "serial": 2, "features": ["slow-traces": "off"]])
    #expect(SignedFeedFiles.accept(data, signature: signature, as: .switches, in: updates, key: key.publicKey))
    #expect(SignedFeedFiles.cached(.switches, in: updates, key: key.publicKey)?["features"]?["slow-traces"]?.stringValue == "off")

    let (forged, forgedSignature) = try signed(["schemaVersion": 1, "serial": 9, "features": [:]], with: Curve25519.Signing.PrivateKey())
    #expect(!SignedFeedFiles.accept(forged, signature: forgedSignature, as: .switches, in: updates, key: key.publicKey), "another key's signature")
    #expect(!SignedFeedFiles.accept(Data("{\"schemaVersion\":1,\"serial\":9}".utf8), signature: signature, as: .switches, in: updates, key: key.publicKey),
            "bytes the signature doesn't cover")
    let (replayed, replayedSignature) = try signed(["schemaVersion": 1, "serial": 1, "features": [:]])
    #expect(!SignedFeedFiles.accept(replayed, signature: replayedSignature, as: .switches, in: updates, key: key.publicKey), "an older serial")
    #expect(SignedFeedFiles.cached(.switches, in: updates, key: key.publicKey)?["serial"]?.doubleValue == 2, "the good one stays")

    // A kept copy changed on disk no longer verifies, so it's not used.
    try Data("{\"schemaVersion\":1,\"serial\":2,\"features\":{}}".utf8)
        .write(to: SignedFeedFiles.folder(updates).appendingPathComponent("switches.json"))
    #expect(SignedFeedFiles.cached(.switches, in: updates, key: key.publicKey) == nil)
}

@Test func aSignedFileNeedsItsSchemaAndSerial() throws {
    for object: [String: Any] in [["schemaVersion": 2, "serial": 1], ["schemaVersion": 1], ["schemaVersion": 1, "serial": 1.5], ["serial": 1]] {
        let (data, signature) = try signed(object)
        #expect(SignedFeedFiles.verify(data, signature: signature, key: key.publicKey) == nil, "\(object)")
    }
}

@Test func updateChecksStatusCarriesTheVerifiedSwitchAndSiteFixes() throws {
    let updates = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: updates) }
    let configuration = UpdateConfiguration(feedURL: URL(string: "https://updates.example.com/stable/latest.json")!, publicKey: key.publicKey,
                                            app: URL(fileURLWithPath: "/Applications/Lima.app"), bundleIdentifier: "dev.lima.browser", build: 6_003_002)
    let (switches, switchesSignature) = try signed(["schemaVersion": 1, "serial": 3, "rules": ["search-clean/google/ads"]])
    let (fixes, fixesSignature) = try signed(["schemaVersion": 1, "serial": 1, "sites": ["example.com": ["fix": "dns"]]])
    SignedFeedFiles.accept(switches, signature: switchesSignature, as: .switches, in: updates, key: key.publicKey)
    SignedFeedFiles.accept(fixes, signature: fixesSignature, as: .siteFixes, in: updates, key: key.publicKey)
    let status = UpdateService(configuration: configuration, directory: updates).status
    #expect(status["switches"]?["serial"]?.doubleValue == 3)
    #expect(status["siteFixes"]?["sites"]?["example.com"]?["fix"]?.stringValue == "dns")
    #expect(UpdateService(configuration: nil, directory: updates).status["switches"] == nil, "development builds have no pinned key")
}

// MARK: Staged rollouts (E5)

@Test func aRolloutStartsAtItsPercentageAndGrowsOverItsHours() {
    let published = Date(timeIntervalSince1970: 1_800_000_000)
    let release = feed(published: published, percent: 10, hours: 48)
    #expect(Rollout.ready(release, slot: 0.05, manual: false, now: published))
    #expect(!Rollout.ready(release, slot: 0.2, manual: false, now: published), "outside the first 10%")
    #expect(Rollout.ready(release, slot: 0.2, manual: false, now: published.addingTimeInterval(12 * 3600)), "a quarter of 48 hours")
    #expect(Rollout.ready(feed(percent: 10), slot: 0.09, manual: false))
    #expect(!Rollout.ready(feed(percent: 10), slot: 0.11, manual: false), "without hours the percentage holds")
    #expect(Rollout.ready(feed(percent: 10), slot: 0.99, manual: true), "checking yourself doesn't wait")
    #expect(Rollout.ready(feed(percent: 10, critical: true), slot: 0.99, manual: false))
}

@Test func theRolloutGuardsSignedStateWidensOrPausesABuild() throws {
    let release = feed(percent: 10, hours: 24)
    let widened = RolloutState(build: release.build, percent: 50, paused: false)
    #expect(Rollout.ready(release, slot: 0.4, manual: false, state: widened))
    #expect(!Rollout.ready(release, slot: 0.6, manual: false, state: widened))
    let paused = RolloutState(build: release.build, percent: 50, paused: true)
    #expect(!Rollout.ready(release, slot: 0.01, manual: false, state: paused))
    #expect(!Rollout.ready(release, slot: 0.01, manual: true, state: paused), "a paused rollout stops checks you start too")
    let otherBuild = RolloutState(build: release.build - 1, percent: 0, paused: true)
    #expect(Rollout.ready(release, slot: 0.05, manual: false, state: otherBuild), "another build's state doesn't apply")
    #expect(RolloutState(["build": .number(5), "percent": .number(250)])?.percent == 100)
    #expect(RolloutState(["percent": .number(5)]) == nil)
}

@Test func aBlockedBuildIsNeverOfferedAgain() {
    let updates = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: updates) }
    #expect(!BlockedBuilds.contains(6_003_003, in: updates))
    BlockedBuilds.add(6_003_003, in: updates)
    BlockedBuilds.add(6_003_003, in: updates)
    #expect(BlockedBuilds.list(updates) == [6_003_003])
}

// MARK: Automatic rollback (E2)

@Test func onlyAFreshlyInstalledBuildThatFailsGoesBack() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let installed: [String: JSONValue] = ["kind": .string("update"), "ok": .bool(true), "build": .number(6_003_003),
                                          "at": .number((now.timeIntervalSince1970 - 3600) * 1000)]
    #expect(AutoRollback.reason(failures: 2, freezes: 0, lastInstall: installed, currentBuild: 6_003_003, previousBuild: 6_003_002, now: now) == "start")
    #expect(AutoRollback.reason(failures: 0, freezes: 3, lastInstall: installed, currentBuild: 6_003_003, previousBuild: 6_003_002, now: now) == "freezes")
    #expect(AutoRollback.reason(failures: 1, freezes: 2, lastInstall: installed, currentBuild: 6_003_003, previousBuild: 6_003_002, now: now) == nil)
    #expect(AutoRollback.reason(failures: 5, freezes: 0, lastInstall: installed, currentBuild: 6_003_003, previousBuild: nil, now: now) == nil,
            "nothing kept to go back to")
    #expect(AutoRollback.reason(failures: 5, freezes: 0, lastInstall: installed, currentBuild: 6_003_004, previousBuild: 6_003_002, now: now) == nil,
            "a build the update didn't install")
    var rolledBack = installed
    rolledBack["kind"] = .string("auto-rollback")
    #expect(AutoRollback.reason(failures: 5, freezes: 0, lastInstall: rolledBack, currentBuild: 6_003_003, previousBuild: 6_003_002, now: now) == nil)
    #expect(AutoRollback.reason(failures: 5, freezes: 0, lastInstall: installed, currentBuild: 6_003_003, previousBuild: 6_003_002,
                                now: now.addingTimeInterval(4 * 86_400)) == nil, "days later, it's not the update")
    #expect(AutoRollback.reason(failures: 5, freezes: 0, lastInstall: installed, currentBuild: 6_003_003, previousBuild: 6_003_004, now: now) == nil,
            "never forward")
}

@Test func freezesCountOnlySinceTheUpdate() {
    let stamp = { (seconds: Double) in JSONValue.string(ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: seconds))) }
    let reports: [[String: JSONValue]] = [
        ["createdAt": stamp(1000), "state": .string("frozen")], ["createdAt": stamp(2000), "state": .string("recovered")],
        ["createdAt": stamp(3000), "state": .string("ended")], ["createdAt": stamp(500), "state": .string("frozen")],
    ]
    #expect(AutoRollback.freezes(in: reports, since: 900_000) == 3)
}

@Test func aDevelopmentBuildNeverRollsBack() throws {
    let service = UpdateService(configuration: nil, directory: TestEnvironment.freshDirectory())
    #expect(try service.launchHealth(failures: 9, reports: [], browserPID: 1, profilePath: "/")["rollingBack"]?.boolValue == false)
}

// MARK: Snapshots before updates and migrations (E3)

@Test(.timeLimit(.minutes(1))) func aSnapshotBeforeAnUpdateRestoresTheStoreAndKeepsTheSession() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let storeDir = dir.appendingPathComponent("store")
    let profile = dir.appendingPathComponent("profile")
    try FileManager.default.createDirectory(at: profile.appendingPathComponent("sessionstore-backups"), withIntermediateDirectories: true)
    try Data("tabs".utf8).write(to: profile.appendingPathComponent("sessionstore-backups/recovery.jsonlz4"))
    try Data("spaces".utf8).write(to: profile.appendingPathComponent("zen-sessions.jsonlz4"))
    let keyFile = FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!))
    var entry: SafetySnapshots.Entry?
    do {
        let store = try EncryptedStore(directory: storeDir, keyProvider: keyFile)
        try await store.put("kept", collection: "t", id: "before")
        entry = try await SafetySnapshots.take(store: store, data: dir, reason: "update", label: "Before updating to Lima 6.3.3", profile: profile)
        try await store.put("dropped", collection: "t", id: "after")
    }
    let taken = try #require(entry)
    #expect(taken.sessionFiles == 2)
    #expect(SafetySnapshots.list(dir).map(\.id) == [taken.id])
    #expect(throws: (any Error).self) { try SafetySnapshots.scheduleRestore("../../etc", data: dir) }
    let session = try SafetySnapshots.scheduleRestore(taken.id, data: dir)
    #expect(try Data(contentsOf: session.appendingPathComponent("zen-sessions.jsonlz4")) == Data("spaces".utf8))
    #expect(session.path.hasSuffix("/safety/\(taken.id)/profile"), "the path the browser accepts")
    Snapshots.applyPendingRestore(data: dir)
    let restored = try EncryptedStore(directory: storeDir, keyProvider: keyFile)
    #expect(try await restored.get(String.self, collection: "t", id: "before") == "kept")
    #expect(try await restored.get(String.self, collection: "t", id: "after") == nil)
    #expect(Snapshots.list(dir).contains { $0.lastPathComponent.hasSuffix("-before-restore") }, "what was there is kept")
}

@Test(.timeLimit(.minutes(1))) func onlyTheLastThreeSnapshotsAreKept() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"),
                                   keyProvider: FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!)))
    for day in 0..<5 {
        try await SafetySnapshots.take(store: store, data: dir, reason: day == 0 ? "migration" : "update", label: "#\(day)",
                                       now: Date(timeIntervalSince1970: 1_800_000_000 + Double(day) * 86_400))
    }
    #expect(SafetySnapshots.list(dir).map(\.label) == ["#4", "#3", "#2"])
}

@Test(.timeLimit(.minutes(1))) func anOlderStoreFormatIsSnapshottedBeforeItsMigration() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = try EncryptedStore(directory: dir.appendingPathComponent("store"),
                                   keyProvider: FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!)))
    try await StoreSchema.upgrade(store, data: dir)
    #expect(SafetySnapshots.list(dir).isEmpty, "a new store has nothing to migrate")
    try await store.setMeta(StoreSchema.key, "1")
    try await StoreSchema.upgrade(store, data: dir)
    #expect(SafetySnapshots.list(dir).map(\.reason) == ["migration"])
    #expect(try await store.meta(StoreSchema.key) == String(StoreSchema.current))
}

// MARK: Sharing a site fix (E6)

@Test func aSharedFixIsOnlyTheSiteAndTheFix() throws {
    let json = try #require(SiteFixShare.payload(site: "Example.com", fix: "dns+tracking"))
    #expect(String(decoding: json, as: UTF8.self) == #"{"fix":"dns+tracking","schema":1,"site":"example.com"}"#)
    #expect(SiteFixShare.payload(site: "localhost", fix: "dns") == nil)
    #expect(SiteFixShare.payload(site: "10.0.0.1", fix: "dns") == nil)
    #expect(SiteFixShare.payload(site: "example.com", fix: "tracking+dns") == nil, "the fix is named in order")
    #expect(SiteFixShare.payload(site: "example.com", fix: "connections") == nil)
    #expect(SiteFixShare.payload(site: "example.com", fix: "dns+everything") == nil)
    #expect(try SiteFixShare.url(environment: [:]).path == "/v1/site-fixes")
    #expect(try SiteFixShare.url(environment: ["LIMA_REPORT_ENDPOINT": "http://127.0.0.1:9/v1/reports"]).absoluteString == "http://127.0.0.1:9/v1/site-fixes")
}

// MARK: Crash notes for symbolication (E9)

@Test func aCrashReportsCrashedThreadBecomesBinaryOffsetAndUUID() {
    let ips = """
    {"app_name":"lima-host","bug_type":"309"}
    {"threads":[{"frames":[{"imageOffset":1,"imageIndex":0}]},{"triggered":true,"frames":[{"imageOffset":74565,"imageIndex":0},{"imageOffset":4096,"imageIndex":1},{"imageOffset":5,"imageIndex":9}]}],
     "usedImages":[{"uuid":"0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0","name":"lima-host","base":4294967296},{"uuid":"aa","path":"/usr/lib/system/libsystem kernel.dylib"}]}
    """
    #expect(CrashFrames.frames(ips) == ["lima-host+0x12345 (0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0)", "libsystem_kernel.dylib+0x1000 (AA)"])
    #expect(CrashFrames.frames("not a crash report").isEmpty)
}
