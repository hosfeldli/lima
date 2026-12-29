import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

// MARK: Sync between Macs, beside the Notebook
//
// Four kinds of record sync, each with a switch: Cookbook recipes, the live
// pages in the containers you linked (a tree each), and, off until you turn
// them on with Touch ID, those containers' sign-ins and saved passwords
// (PrivateRecords.swift), plus the Sync Map's own records (each Mac and the
// links you draw). Nothing else: settings, learned habits and the container
// setup stay on each Mac, and records of those kinds, or of the sign-ins an
// older Lima sent its own way, are dropped.
// Same transport, same pairing and same sealing as Notebook sync
// (NotebookSync.swift): Lima's relay (SyncRelay.swift), one append-only log
// per Mac, a key derived from the code only your Macs know, so the relay
// sees sealed bytes only. Never the Keychain: the
// code is kept in Lima's encrypted store, sealed to the Secure Enclave key.
//
// A record is { k: kind, i: id, v: value or none, t: when (ms), d: device,
// l: whether it's a list }. Conflicts are settled per record:
//
//  - last writer wins (the later `t`, then the larger device id);
//  - a deletion is a tombstone (no `v`), which wins like any other write, so
//    an older copy can't bring the record back;
//  - a list (`l`, value { items: [{ key, … }], removed: [keys] }) merges:
//    the newer list's items in its order, then the older list's items it
//    doesn't have and didn't remove. Items carrying `u` (a time) keep the
//    newer copy of each.
//
// The table of every record this Mac knows (`syncRecords` in the encrypted
// store) is what publishing compares with: only what changed is appended.
// Pulling merges the other Macs' logs and returns what changed; nothing is
// recorded until the browser applied it and acknowledged. Cookbook recipes
// never leave the runtime: it publishes and applies them itself.
// docs/architecture/sync.md has the format.

/// A record (LimaRelay's RecordItem, which Lima for iPhone shares).
typealias SyncItem = RecordItem

struct RecordSyncSettings: Codable, Equatable, Sendable {
    var kinds: [String: Bool] = [:]
    var cursors: [String: String] = [:]
    var lastPull: Double?
    var lastPush: Double?
    /// This Mac's records log on the relay: its generation and size.
    var generation: String?
    var logBytes = 0
    /// Sign-ins and passwords (PrivateRecords.swift): the kinds and channels
    /// taken in at the last pull ("kind\u{1F}channel"), and whether this
    /// Mac's log still has to be rewritten without some it stopped sharing.
    var taken: [String] = []
    var rewrite = false

    init() {}

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kinds = try container.decodeIfPresent([String: Bool].self, forKey: .kinds) ?? [:]
        cursors = try container.decodeIfPresent([String: String].self, forKey: .cursors) ?? [:]
        lastPull = try container.decodeIfPresent(Double.self, forKey: .lastPull)
        lastPush = try container.decodeIfPresent(Double.self, forKey: .lastPush)
        generation = try container.decodeIfPresent(String.self, forKey: .generation)
        logBytes = try container.decodeIfPresent(Int.self, forKey: .logBytes) ?? 0
        taken = try container.decodeIfPresent([String].self, forKey: .taken) ?? []
        rewrite = try container.decodeIfPresent(Bool.self, forKey: .rewrite) ?? false
    }
}

actor RecordSync {
    static let kinds = ["cookbook", "containerTabs", "signIns", "passwords", "macs", "links"]
    /// Linked containers' sign-ins and saved passwords: off until you turn
    /// each on with the unlock card, and kept apart (PrivateRecords.swift).
    static let privateKinds: Set<String> = ["signIns", "passwords"]
    /// Kinds earlier Limas sent and Lima no longer takes in: one Space's
    /// pinned tabs or folders (6.5 and earlier), the main Space's sidebar,
    /// Shelf and folder rules (until 6.5.5), and Lima settings, learned
    /// habits, the container setup and sign-ins (`cookies`, until 6.5.11:
    /// today's are `signIns`, so an old copy on the relay is never used).
    /// Never taken in, never sent, and dropped from the table.
    static let retiredKinds: Set<String> = ["folders", "pinned", "sidebar", "essentials", "folderRules", "settings", "learning", "containers", "cookies"]
    /// The Sync Map's own kinds: each Mac's Spaces and containers, and the
    /// links you draw between them. Always on while your Macs are paired:
    /// they decide what the other kinds connect, and hold no browsing.
    static let mapKinds: Set<String> = ["macs", "links"]
    static let collection = "syncRecords"
    static let settingsID = "recordSync"
    static let magic = Data("LIMAREC1".utf8)
    static let logSuffix = ".limarecords"
    static let compactAfter = 4_000_000
    static let removedLimit = RecordMerge.removedLimit

    let store: EncryptedStore
    let pairing: NotebookSync
    private let journal: URL
    /// Opens the store sign-ins and passwords wait in, the first time one is shared.
    private let openPrivate: (@Sendable () throws -> EncryptedStore)?
    private var openedPrivate: EncryptedStore?
    private var cachedSettings: RecordSyncSettings?
    private var pending: [String: (items: [SyncItem], cursors: [String: String], taken: [String])] = [:]
    private var recovered = false
    private var purged = false
    /// Turn Off's guard: publishing and pulling count themselves in and out,
    /// forgetting waits for them and refuses new ones, and a result that
    /// comes back from the relay after a forget began is dropped.
    private var busy = 0
    private var stopping = false
    private var epoch = 0
    /// How often this Mac's shared sign-ins or passwords were dropped from its log.
    var drops = 0
    nonisolated var folder: URL { pairing.folder }

    init(store: EncryptedStore, pairing: NotebookSync, journal: URL, openPrivate: (@Sendable () throws -> EncryptedStore)? = nil) {
        self.openPrivate = openPrivate
        self.store = store
        self.pairing = pairing
        self.journal = journal
    }

    /// Where sign-ins and passwords wait: a store of its own, never `store`
    /// (which is in Lima's backups and opens with the notes' recovery key).
    func privateStore() throws -> EncryptedStore {
        if let openedPrivate { return openedPrivate }
        guard let openPrivate else { throw BridgeError(.badRequest, "Lima can't keep sign-ins to share on this Mac.") }
        let opened = try openPrivate()
        openedPrivate = opened
        return opened
    }

    // MARK: Keys and settings

    static func key(_ code: String) throws -> SymmetricKey {
        try RelaySyncKeys.records(try NotebookSync.normalize(code))
    }

    func settings() async throws -> RecordSyncSettings {
        if let cachedSettings { return cachedSettings }
        let saved = try await store.get(RecordSyncSettings.self, collection: "settings", id: Self.settingsID) ?? RecordSyncSettings()
        cachedSettings = saved
        return saved
    }

    func save(_ settings: RecordSyncSettings) async throws {
        // Seen at once by whatever runs meanwhile, so nothing saves over it.
        cachedSettings = settings
        try await store.put(settings, collection: "settings", id: Self.settingsID)
    }

    func setKind(_ kind: String, on: Bool) async throws {
        guard Self.kinds.contains(kind), !Self.mapKinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        var settings = try await settings()
        settings.kinds[kind] = on
        try await save(settings)
        if !on, Self.privateKinds.contains(kind) { try await dropPrivate(kind) }
    }

    /// Kinds are on by default once your Macs are paired, except sign-ins
    /// and passwords; each has a switch.
    func isOn(_ kind: String) async throws -> Bool {
        Self.on(kind, try await settings())
    }

    static func on(_ kind: String, _ settings: RecordSyncSettings) -> Bool {
        if mapKinds.contains(kind) { return true }
        return settings.kinds[kind] ?? !privateKinds.contains(kind)
    }

    func active() async throws -> (device: String, key: SymmetricKey, credentials: RelayCredentials) {
        guard let code = try await pairing.pairedCode() else { throw NotebookSyncError.off }
        return (try await pairing.deviceID(), try Self.key(code), try RelayCredentials(code: code))
    }

    private func log(_ device: String) -> URL { folder.appendingPathComponent("\(device)\(Self.logSuffix)") }

    private func recoverOnce() {
        guard !recovered else { return }
        recovered = true
        JournaledFile.recover(journal: journal)
    }

    /// Where sync stands. `quick` skips asking the relay how many Macs are
    /// there (publishing asks often).
    func status(quick: Bool = false) async throws -> JSONValue {
        let settings = try await settings()
        let code = try await pairing.pairedCode()
        let device = try await pairing.deviceID()
        var others = 0, phones = 0, reachable = true
        if !quick, let code, let credentials = try? RelayCredentials(code: code) {
            do {
                let handles = try await pairing.relay.transport.devices(credentials).map(\.device)
                (others, phones) = Self.countDevices(handles, mine: credentials.handle(device), devices: try await table().values, credentials)
            } catch { reachable = false }
        }
        var kinds: [String: JSONValue] = [:]
        for kind in Self.kinds { kinds[kind] = .bool(Self.on(kind, settings)) }
        let notebook = try await pairing.settings()
        return .object(["paired": .bool(code != nil), "available": .bool(true), "reachable": .bool(reachable), "code": code.map { .string($0) } ?? .null,
                        "kinds": .object(kinds), "otherMacs": .number(Double(others)), "phones": .number(Double(phones)), "relay": .bool(true),
                        "mac": .string(device), "macName": .string(Self.macName()), "version": .string(limaRuntimeVersion),
                        "connected": .bool(await pairing.relay.connected),
                        "migrating": .bool(notebook.code != nil && !notebook.relayPaired),
                        "problem": await pairing.migrationProblem.map { .string($0) } ?? .null,
                        "lastPull": settings.lastPull.map { .number($0) } ?? .null, "lastPush": settings.lastPush.map { .number($0) } ?? .null])
    }

    /// This Mac's name as you set it in System Settings → General → Sharing,
    /// for the Sync Map (sealed like every record).
    nonisolated static func macName() -> String { cachedMacName }
    private nonisolated static let cachedMacName: String = {
        let name = Host.current().localizedName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? "Mac" : String(name.prefix(60))
    }()

    // MARK: The table

    func table(kind: String? = nil) async throws -> [String: SyncItem] {
        let all = try await store.allReadable(SyncItem.self, collection: Self.collection).values
        var out: [String: SyncItem] = [:]
        for item in all where kind == nil || item.k == kind { out[item.key] = item }
        return out
    }

    // MARK: Merging (per record, LimaRelay's RecordMerge)

    static func merge(_ local: SyncItem?, _ remote: SyncItem) -> SyncItem { RecordMerge.merge(local, remote) }
    static func items(_ value: JSONValue?) -> [JSONValue] { RecordMerge.items(value) }
    static func removed(_ value: JSONValue?) -> [String] { RecordMerge.removed(value) }
    static func itemKey(_ item: JSONValue) -> String? { RecordMerge.itemKey(item) }
    static func mergeLists(_ newer: JSONValue, _ older: JSONValue) -> JSONValue { RecordMerge.mergeLists(newer, older) }

    // MARK: Publishing

    /// What this Mac has now for `kind` ([(id, value)], lists as their
    /// items), compared with the table: changed records, new ones and
    /// tombstones for ones gone are appended to this Mac's log. Returns how
    /// many were sent.
    @discardableResult
    /// `scope`, when given, limits tombstones to ids starting with one of
    /// its prefixes: a container you stopped sharing here isn't deleted on
    /// your other Macs.
    func publish(kind: String, items given: [(id: String, value: JSONValue, list: Bool)], scope: [String]? = nil, now: Date = Date()) async throws -> Int {
        guard Self.kinds.contains(kind), !Self.privateKinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        guard try await isOn(kind) else { return 0 }
        guard !stopping else { throw NotebookSyncError.off }
        busy += 1
        defer { busy -= 1 }
        let started = epoch
        let (device, key, credentials) = try await active()
        let known = try await table(kind: kind)
        let time = now.timeIntervalSince1970 * 1000
        let changed = RecordMerge.changes(kind: kind, given: given, known: known, scope: scope, time: time, device: device)
        guard !changed.isEmpty else { return 0 }
        try await append(changed, device: device, key: key, credentials: credentials, epoch: started)
        guard epoch == started else { throw NotebookSyncError.off }
        for record in changed { try await store.put(record, collection: Self.collection, id: record.key) }
        var settings = try await settings()
        settings.lastPush = time
        try await save(settings)
        return changed.count
    }

    /// Appends to this Mac's log on the relay. The first time (a new
    /// pairing, or a Mac moving from iCloud Drive) and past 4 MB, the log is
    /// rewritten as every record this Mac knows, under a new generation, so
    /// a Mac that joins later gets the whole state from any one Mac.
    func append(_ records: [SyncItem], device: String, key: SymmetricKey, credentials: RelayCredentials, epoch started: Int) async throws {
        var settings = try await settings()
        let seal = { (record: SyncItem) throws -> Data in NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode(record), key)) }
        var frames: [Data]
        if settings.generation == nil || settings.logBytes > Self.compactAfter {
            var all = try await table()
            for record in try await privateTable(forLog: true) { all[record.key] = record }
            for record in records { all[record.key] = record }
            frames = try all.values.sorted { $0.key < $1.key }.map(seal)
            settings.generation = UUID().uuidString
            settings.logBytes = 0
            settings.rewrite = false
        } else {
            frames = try records.map(seal)
        }
        let generation = settings.generation!, dropsBefore = drops
        let sent = try await NotebookSync.relayCall {
            try await pairing.relay.appendFrames(credentials, channel: "records", device: device, generation: generation, frames: frames)
        }
        guard epoch == started else { throw NotebookSyncError.off }
        // Records dropped meanwhile (a switch turned off): the log is still to be rewritten.
        guard drops == dropsBefore else { return }
        var latest = try await self.settings()
        latest.generation = generation
        latest.logBytes = settings.logBytes + sent
        latest.rewrite = settings.rewrite
        try await save(latest)
    }

    /// Runs `body` counted among what Turn Off waits for, with the epoch it started in.
    func whileBusy<T: Sendable>(_ body: (Int) async throws -> T) async throws -> T {
        guard !stopping else { throw NotebookSyncError.off }
        busy += 1
        defer { busy -= 1 }
        return try await body(epoch)
    }

    static func header() -> Data {
        let generation = UUID().uuidString
        return magic + Data(generation.utf8.prefix(36)) + Data(repeating: 0x20, count: 36 - min(36, generation.utf8.count))
    }

    // MARK: Pulling

    /// The records the other Macs wrote since the last pull, merged with this
    /// Mac's table: the ones that changed, for the browser to apply. Nothing
    /// is kept until `acknowledge(token)`.
    func pull() async throws -> (changes: [SyncItem], token: String) {
        let answer = try await pull(linked: nil)
        return (answer.changes, answer.token)
    }

    /// `linked` are the channels of the containers linked here: sign-ins and
    /// passwords are taken in only for those, only while their switch is on,
    /// and not for the kinds in `hold` (passwords, while your Primary
    /// Password is locked). A kind and channel taken in for the first time,
    /// or again, are `fresh`: the logs are read from the start for them.
    /// `had` are the changed private records this Mac already shared.
    func pull(linked: [String]?, hold: Set<String> = []) async throws
        -> (changes: [SyncItem], token: String, fresh: [String], had: Set<String>) {
        guard !stopping else { throw NotebookSyncError.off }
        busy += 1
        defer { busy -= 1 }
        let started = epoch
        let (device, key, credentials) = try await active()
        try await purgeRetired()
        var settings = try await settings()
        let accepted = Self.accepted(linked: linked ?? [], hold: hold, settings)
        if let linked, try await keepOnly(linked: linked) { settings = try await self.settings() }
        try await catchUp(device: device, key: key, credentials: credentials, epoch: started)
        let fresh = accepted.subtracting(settings.taken)
        // Something not taken in before may be further back in the logs.
        if !fresh.isEmpty { settings.cursors = [:] }
        var cursors = settings.cursors
        var table = try await table()
        var had = Set<String>()
        for record in try await privateTable() {
            table[record.key] = record
            if record.v != nil { had.insert(record.key) }
        }
        var changed = Set<String>()
        func take(_ boxes: [Data]) {
            for box in boxes {
                guard let plain = try? NotebookSync.open(box, key), let record = try? JSONDecoder().decode(SyncItem.self, from: plain),
                      Self.kinds.contains(record.k) else { continue }
                if Self.privateKinds.contains(record.k), !accepted.contains(Self.pair(record)) { continue }
                let merged = Self.merge(table[record.key], record)
                if merged != table[record.key] {
                    table[record.key] = merged
                    changed.insert(record.key)
                }
            }
        }
        let mine = credentials.handle(device)
        let after = settings.cursors
        let streams = try await NotebookSync.relayCall { try await pairing.relay.readAll(credentials, channel: "records", cursors: after) }
        for stream in streams where stream.device != mine {
            take(NotebookSync.unframe(stream.frames).records)
            cursors[stream.device] = "\(stream.generation):\(stream.next)"
        }
        // Macs still on iCloud Drive (Lima 6.4 and earlier), until they move.
        recoverOnce()
        // Only when there are such logs: asking the relay which Macs moved is
        // one more round trip on every pull.
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        let moved = names.contains { $0.hasSuffix(Self.logSuffix) }
            ? Set((try? await pairing.relay.transport.devices(credentials))?.map(\.device) ?? []) : []
        for name in names {
            if name.hasPrefix("."), name.hasSuffix("\(Self.logSuffix).icloud") {
                NotebookSync.requestDownload(folder.appendingPathComponent(name))
                continue
            }
            guard name.hasSuffix(Self.logSuffix) else { continue }
            let other = String(name.dropLast(Self.logSuffix.count))
            guard other != device, !moved.contains(credentials.handle(other)), let data = try? Data(contentsOf: folder.appendingPathComponent(name)),
                  data.count >= NotebookSync.headerSize, data.prefix(8) == Self.magic else { continue }
            let generation = String(decoding: data[data.startIndex + 8..<data.startIndex + NotebookSync.headerSize], as: UTF8.self)
                .trimmingCharacters(in: .whitespaces)
            let parts = (settings.cursors[other] ?? "").split(separator: ":")
            let offset = parts.count == 2 && String(parts[0]) == generation ? Int(parts[1]) ?? 0 : 0
            let (sealed, next) = NotebookSync.records(in: data, from: offset)
            take(sealed)
            cursors[other] = "\(generation):\(next)"
        }
        guard epoch == started else { throw NotebookSyncError.off }
        let token = UUID().uuidString
        let items = changed.compactMap { table[$0] }.sorted { $0.key < $1.key }
        pending = [token: (items, cursors, accepted.sorted())]
        return (items, token, fresh.sorted(), had.intersection(changed))
    }

    /// The browser applied what `pull` returned: keep it, and move each
    /// log's cursor on. Cookbook recipes are applied here; returns how many
    /// changed.
    @discardableResult
    func acknowledge(_ token: String, cookbook: Cookbook? = nil) async throws -> Int {
        guard let (items, cursors, taken) = pending.removeValue(forKey: token) else { return 0 }
        // Merged again with the table as it is now: a record this Mac sent
        // since the pull is never put back to what it was before.
        let now = try await table()
        try await keepPrivate(items.filter { Self.privateKinds.contains($0.k) })
        for item in items where !Self.privateKinds.contains(item.k) {
            let merged = Self.merge(now[item.key], item)
            if merged != now[item.key] { try await store.put(merged, collection: Self.collection, id: item.key) }
        }
        var adopted = 0
        if let cookbook, try await isOn("cookbook") {
            adopted = try await cookbook.adopt(items)
        }
        var settings = try await settings()
        for (device, cursor) in cursors { settings.cursors[device] = cursor }
        // A switch turned off meanwhile isn't taken in any more.
        settings.taken = taken.filter { pair in Self.on(String(pair.prefix { $0 != "\u{1F}" }), settings) }
        settings.lastPull = Date().timeIntervalSince1970 * 1000
        try await save(settings)
        return adopted
    }

    /// Drops records of kinds Lima no longer sends (retiredKinds), once per run.
    private func purgeRetired() async throws {
        guard !purged else { return }
        purged = true
        for item in try await table().values where Self.retiredKinds.contains(item.k) {
            try await store.delete(collection: Self.collection, id: item.key)
        }
    }

    /// Forgets these kinds on this Mac: what it knows of the other Macs and
    /// its own log on the relay (the other Macs keep what they have). The
    /// pairing itself is the Notebook's (`unpair` ends both).
    func forget() async throws {
        stopping = true
        epoch += 1
        defer { stopping = false }
        // A publish already on its way reaches the relay before this Mac's
        // logs leave it, not after (at most ten seconds).
        for _ in 0..<200 where busy > 0 { try? await Task.sleep(nanoseconds: 50_000_000) }
        let device = try await pairing.deviceID()
        if let credentials = try await pairing.credentials() {
            try? await pairing.relay.transport.forget(credentials, device: credentials.handle(device))
        }
        for info in try await store.info(collection: Self.collection) { try await store.delete(collection: Self.collection, id: info.id) }
        pending = [:]
        try await forgetPrivate()
        try await save(RecordSyncSettings())
        try? FileManager.default.removeItem(at: log(device))
    }

    /// Turn Off Sync on this Mac: its logs leave the relay, the code and
    /// everything it knew of the other Macs leave this Mac, and the push
    /// connection closes, so nothing syncs until you turn it on again. Your
    /// tabs, folders and notes here stay as they are, and so do the other
    /// Macs' (they keep syncing with each other).
    func unpair() async throws {
        try await forget()
        try await pairing.forgetThisMac()
    }

    /// Your other Macs and iPhones among the relay's devices. A paired iPhone
    /// keeps its tabs in a log of its own (the handle for `<device>.tabs`,
    /// PhoneTabs), which isn't another device; an iPhone is known by its
    /// "macs" record, whose device is "iPhone".
    static func countDevices(_ handles: [String], mine: String, devices: some Sequence<SyncItem>,
                             _ credentials: RelayCredentials) -> (macs: Int, phones: Int) {
        let records = devices.filter { $0.k == "macs" }
        let side = Set(records.map { credentials.handle($0.i + ".tabs") })
        let phones = Set(records.filter { $0.v?["device"]?.stringValue == "iPhone" }.map { credentials.handle($0.i) })
        let others = Set(handles).subtracting(side).subtracting([mine])
        let phoneCount = others.intersection(phones).count
        return (others.count - phoneCount, phoneCount)
    }

    /// The Sync Map's Macs, without ones that turned sync off (their logs
    /// left the relay). When the relay can't be asked, every Mac stays.
    func liveMacs(_ items: [SyncItem]) async -> [SyncItem] {
        guard let credentials = try? await pairing.credentials(),
              let devices = try? await pairing.relay.transport.devices(credentials) else { return items }
        let live = Set(devices.map(\.device))
        let me = try? await pairing.deviceID()
        return items.filter { $0.i == me || live.contains(credentials.handle($0.i)) }
    }

    /// For Settings → Sync's list of Macs: whether each Mac is connected to
    /// the relay now (Lima open there) and when it last changed a record,
    /// by device id. A Mac the relay can't be asked about is left out of
    /// `connected` (its time still shows).
    func macDetails(_ macs: [SyncItem]) async throws -> [String: JSONValue] {
        var last: [String: Double] = [:]
        for item in try await table().values { last[item.d] = max(last[item.d] ?? 0, item.t) }
        var connected: [String: Bool] = [:]
        if let credentials = try? await pairing.credentials(),
           let devices = try? await pairing.relay.transport.devices(credentials) {
            let byHandle = Dictionary(devices.map { ($0.device, $0.connected) }, uniquingKeysWith: { $0 || $1 })
            for mac in macs { connected[mac.i] = byHandle[credentials.handle(mac.i)] ?? false }
        }
        var out: [String: JSONValue] = [:]
        for mac in macs {
            var detail: [String: JSONValue] = [:]
            if let time = last[mac.i] { detail["last"] = .number(time) }
            if let on = connected[mac.i] { detail["connected"] = .bool(on) }
            out[mac.i] = .object(detail)
        }
        return out
    }
}

extension Runtime {
    func registerRecordSync() {
        let sync = recordSync
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, in Lima.") }
        }
        @Sendable func syncError<T>(_ body: () async throws -> T) async throws -> T {
            do { return try await body() } catch let error as NotebookSyncError { throw BridgeError(.badRequest, error.description) }
        }
        @Sendable func encode(_ items: [SyncItem]) -> JSONValue {
            .array(items.map { .object(["k": .string($0.k), "i": .string($0.i), "v": $0.v ?? .null, "t": .number($0.t), "d": .string($0.d)]) })
        }

        register("sync.status") { params, context in
            try userOnly(context)
            return try await sync.status(quick: params.bool("quick", default: false))
        }
        // Pairs this Mac (the Notebook's code and key check), without turning the Notebook on.
        register("sync.pair") { [unowned self] params, context in
            try userOnly(context)
            let code = try await syncError { try await self.notebookSync.pair(code: params.optionalString("code")) }
            return .object(["code": .string(code)])
        }
        register("sync.setKind") { [unowned self] params, context in
            try userOnly(context)
            let kind = try params.string("kind"), on = params.bool("on", default: true)
            // Sharing sign-ins or passwords takes you: the unlock card's grant.
            if on, RecordSync.privateKinds.contains(kind), try await !sync.isOn(kind) { try self.requireOwner(params, for: [.sharing]) }
            try await sync.setKind(kind, on: on)
            return try await sync.status()
        }
        register("sync.publish") { [unowned self] params, context in
            try userOnly(context)
            let kind = try params.string("kind")
            if RecordSync.privateKinds.contains(kind) {
                let sent = try await syncError { try await sync.publishPrivate(kind: kind, items: try RecordSync.privateItems(params), gone: RecordSync.goneItems(params)) }
                return .object(["sent": .number(Double(sent))])
            }
            var given: [(id: String, value: JSONValue, list: Bool)] = []
            if kind == "cookbook" {
                // Cookbook recipes come from the runtime itself, from its encrypted store.
                given = try await self.cookbook.syncRecords()
            } else {
                for item in (params?["items"]?.arrayValue ?? []).prefix(5_000) {
                    guard let id = item["i"]?.stringValue, !id.isEmpty, id.count <= 2_000, let value = item["v"], value != .null else {
                        throw BridgeError(.badRequest, "Each record needs an id and a value.")
                    }
                    given.append((id, value, item["l"]?.boolValue == true))
                }
            }
            let scope = params?["scope"]?.arrayValue.map { $0.compactMap(\.stringValue) }
            let sent = try await syncError { try await sync.publish(kind: kind, items: given, scope: scope) }
            return .object(["sent": .number(Double(sent))])
        }
        register("sync.pull") { params, context in
            try userOnly(context)
            let linked = params?["linked"]?.arrayValue.map { $0.compactMap(\.stringValue) }
            let hold = Set((params?["hold"]?.arrayValue ?? []).compactMap(\.stringValue))
            let answer = try await syncError { try await sync.pull(linked: linked, hold: hold) }
            // Which sign-ins and passwords this Mac already shared (a removal
            // applies only to those), and what it takes in for the first time.
            let had = answer.changes.filter { answer.had.contains($0.key) }.map { JSONValue.string("\($0.k)\u{1F}\($0.i)") }
            return .object(["changes": encode(answer.changes), "token": .string(answer.token),
                            "fresh": .array(answer.fresh.map { .string($0) }), "had": .array(had)])
        }
        register("sync.ack") { [unowned self] params, context in
            try userOnly(context)
            let recipes = try await sync.acknowledge(try params.string("token"), cookbook: self.cookbook)
            if recipes > 0 { self.broadcast("cookbook.changed", .object(["synced": .number(Double(recipes))])) }
            return .object(["recipes": .number(Double(recipes))])
        }
        // What this Mac knows of a kind (ids starting with `prefix`): a
        // container you just started sharing takes in what's there.
        register("sync.records") { params, context in
            try userOnly(context)
            // Never sign-ins or passwords: those only come from sync.pull.
            let kind = try params.string("kind"), prefix = params.optionalString("prefix") ?? ""
            guard ["containerTabs", "macs", "links"].contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't list that.") }
            var items = try await sync.table(kind: kind).values.filter { $0.i.hasPrefix(prefix) && $0.v != nil }.sorted { $0.i < $1.i }
            guard kind == "macs" else { return .object(["records": encode(items)]) }
            items = await sync.liveMacs(items)
            return .object(["records": encode(items), "details": .object(try await sync.macDetails(items))])
        }
        register("sync.forget") { params, context in
            try userOnly(context)
            try await sync.forget()
            return .null
        }
        // Turn Off Sync on this Mac (Settings → Sync and the Sync window).
        register("sync.unpair") { params, context in
            try userOnly(context)
            try await sync.unpair()
            return try await sync.status(quick: true)
        }
    }
}
