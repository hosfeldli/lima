import CryptoKit
import Foundation
import LimaLearning
import LimaProtocol
import LimaStorage

// MARK: Sync between Macs for everything but the Notebook
//
// The sidebar's pinned tabs and folders (one tree), Essentials, folder
// rules, Lima settings, learned habits, the container setup, Cookbook
// recipes, the containers you linked (a tree each) and (only if you turn it
// on) their sign-ins, each a kind of record.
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
// recorded until the browser applied it and acknowledged. Learned habits
// and Cookbook recipes never leave the runtime: it publishes and applies
// them itself.
// docs/architecture/sync.md has the format.

struct SyncItem: Codable, Equatable, Sendable {
    var k: String
    var i: String
    var v: JSONValue?
    var t: Double
    var d: String
    var l: Bool?

    var isList: Bool { l == true }
    var key: String { "\(k)\u{1F}\(i)" }

    /// Whether `self` was written after `other`.
    func newer(than other: SyncItem) -> Bool { t != other.t ? t > other.t : d > other.d }
}

struct RecordSyncSettings: Codable, Equatable, Sendable {
    var kinds: [String: Bool] = [:]
    var cursors: [String: String] = [:]
    var lastPull: Double?
    var lastPush: Double?
    /// This Mac's records log on the relay: its generation and size.
    var generation: String?
    var logBytes = 0

    init() {}

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kinds = try container.decodeIfPresent([String: Bool].self, forKey: .kinds) ?? [:]
        cursors = try container.decodeIfPresent([String: String].self, forKey: .cursors) ?? [:]
        lastPull = try container.decodeIfPresent(Double.self, forKey: .lastPull)
        lastPush = try container.decodeIfPresent(Double.self, forKey: .lastPush)
        generation = try container.decodeIfPresent(String.self, forKey: .generation)
        logBytes = try container.decodeIfPresent(Int.self, forKey: .logBytes) ?? 0
    }
}

actor RecordSync {
    static let kinds = ["settings", "learning", "containers", "cookbook", "containerTabs", "cookies", "macs", "links"]
    /// Kinds earlier Limas sent and Lima no longer takes in: one Space's
    /// pinned tabs or folders (6.5 and earlier), and the main Space's sidebar,
    /// Shelf and folder rules (until 6.5.5). Tabs sync only container to
    /// container now. Never taken in, never sent, and dropped from the table.
    static let retiredKinds: Set<String> = ["folders", "pinned", "sidebar", "essentials", "folderRules"]
    /// The Sync Map's own kinds: each Mac's Spaces and containers, and the
    /// links you draw between them. Always on while your Macs are paired:
    /// they decide what the other kinds connect, and hold no browsing.
    static let mapKinds: Set<String> = ["macs", "links"]
    /// Kinds that stay off until you turn them on: sign-ins are the most
    /// sensitive thing Lima moves.
    static let offByDefault: Set<String> = ["cookies"]
    static let collection = "syncRecords"
    /// How many Cookbook recipes the last acknowledge changed here.
    private(set) var cookbookAdopted = 0
    static let settingsID = "recordSync"
    static let magic = Data("LIMAREC1".utf8)
    static let logSuffix = ".limarecords"
    static let compactAfter = 4_000_000
    static let removedLimit = 500

    private let store: EncryptedStore
    private let pairing: NotebookSync
    private let journal: URL
    private var cachedSettings: RecordSyncSettings?
    private var pending: [String: (items: [SyncItem], cursors: [String: String])] = [:]
    private var recovered = false
    private var purged = false
    /// Turn Off's guard: publishing and pulling count themselves in and out,
    /// forgetting waits for them and refuses new ones, and a result that
    /// comes back from the relay after a forget began is dropped.
    private var busy = 0
    private var stopping = false
    private var epoch = 0
    nonisolated var folder: URL { pairing.folder }

    init(store: EncryptedStore, pairing: NotebookSync, journal: URL) {
        self.store = store
        self.pairing = pairing
        self.journal = journal
    }

    // MARK: Keys and settings

    static func key(_ code: String) throws -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(try NotebookSync.normalize(code).utf8)),
                               salt: Data("Lima Sync v1".utf8), info: Data("lima-records".utf8), outputByteCount: 32)
    }

    func settings() async throws -> RecordSyncSettings {
        if let cachedSettings { return cachedSettings }
        let saved = try await store.get(RecordSyncSettings.self, collection: "settings", id: Self.settingsID) ?? RecordSyncSettings()
        cachedSettings = saved
        return saved
    }

    private func save(_ settings: RecordSyncSettings) async throws {
        try await store.put(settings, collection: "settings", id: Self.settingsID)
        cachedSettings = settings
    }

    func setKind(_ kind: String, on: Bool) async throws {
        guard Self.kinds.contains(kind), !Self.mapKinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        var settings = try await settings()
        settings.kinds[kind] = on
        try await save(settings)
    }

    /// Kinds are on by default once your Macs are paired (sign-ins aren't); each has a switch.
    func isOn(_ kind: String) async throws -> Bool {
        Self.on(kind, try await settings())
    }

    static func on(_ kind: String, _ settings: RecordSyncSettings) -> Bool {
        if mapKinds.contains(kind) { return true }
        if let set = settings.kinds[kind] { return set }
        return !offByDefault.contains(kind)
    }

    private func active() async throws -> (device: String, key: SymmetricKey, credentials: RelayCredentials) {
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
        var others = 0, reachable = true
        if !quick, let code, let credentials = try? RelayCredentials(code: code) {
            do {
                let mine = credentials.handle(device)
                others = try await pairing.relay.transport.devices(credentials).filter { $0.device != mine }.count
            } catch { reachable = false }
        }
        var kinds: [String: JSONValue] = [:]
        for kind in Self.kinds { kinds[kind] = .bool(Self.on(kind, settings)) }
        let notebook = try await pairing.settings()
        return .object(["paired": .bool(code != nil), "available": .bool(true), "reachable": .bool(reachable), "code": code.map { .string($0) } ?? .null,
                        "kinds": .object(kinds), "otherMacs": .number(Double(others)), "relay": .bool(true),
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

    // MARK: Merging (per record)

    /// The record after `remote` meets `local`: last writer wins, tombstones
    /// included; two lists merge.
    static func merge(_ local: SyncItem?, _ remote: SyncItem) -> SyncItem {
        guard let local else { return remote }
        let (winner, loser) = remote.newer(than: local) ? (remote, local) : (local, remote)
        guard winner.isList, loser.isList, let won = winner.v, let lost = loser.v else { return winner }
        var merged = winner
        merged.v = mergeLists(won, lost)
        return merged
    }

    static func items(_ value: JSONValue?) -> [JSONValue] { value?["items"]?.arrayValue ?? [] }
    static func removed(_ value: JSONValue?) -> [String] { (value?["removed"]?.arrayValue ?? []).compactMap(\.stringValue) }
    static func itemKey(_ item: JSONValue) -> String? { item["key"]?.stringValue }

    /// The newer list's items in its order, then the older list's items it
    /// neither has nor removed. Items with a time `u` keep the newer copy.
    static func mergeLists(_ newer: JSONValue, _ older: JSONValue) -> JSONValue {
        let olderByKey = Dictionary(items(older).compactMap { item in itemKey(item).map { ($0, item) } }, uniquingKeysWith: { first, _ in first })
        let gone = Set(removed(newer))
        var keys = Set<String>()
        var out: [JSONValue] = []
        for item in items(newer) {
            guard let key = itemKey(item), keys.insert(key).inserted else { continue }
            if let other = olderByKey[key], let mine = item["u"]?.doubleValue, let theirs = other["u"]?.doubleValue, theirs > mine {
                out.append(other)
            } else {
                out.append(item)
            }
        }
        for item in items(older) {
            guard let key = itemKey(item), !gone.contains(key), keys.insert(key).inserted else { continue }
            out.append(item)
        }
        let allRemoved = (removed(newer) + removed(older)).filter { !keys.contains($0) }
        var unique: [String] = []
        var seen = Set<String>()
        for key in allRemoved where seen.insert(key).inserted { unique.append(key) }
        return .object(["items": .array(out), "removed": .array(unique.suffix(removedLimit).map { .string($0) })])
    }

    // MARK: Publishing

    /// What this Mac has now for `kind` ([(id, value)], lists as their
    /// items), compared with the table: changed records, new ones and
    /// tombstones for ones gone are appended to this Mac's log. Returns how
    /// many were sent.
    @discardableResult
    /// `scope`, when given, limits tombstones to ids starting with one of
    /// its prefixes: a container you stopped sharing here, or whose sign-ins
    /// you stopped sharing, isn't deleted on your other Macs.
    func publish(kind: String, items given: [(id: String, value: JSONValue, list: Bool)], scope: [String]? = nil, now: Date = Date()) async throws -> Int {
        guard Self.kinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        guard try await isOn(kind) else { return 0 }
        guard !stopping else { throw NotebookSyncError.off }
        busy += 1
        defer { busy -= 1 }
        let started = epoch
        let (device, key, credentials) = try await active()
        let known = try await table(kind: kind)
        let time = now.timeIntervalSince1970 * 1000
        var changed: [SyncItem] = []
        var present = Set<String>()
        for (id, value, list) in given {
            var record = SyncItem(k: kind, i: id, v: value, t: time, d: device, l: list ? true : nil)
            present.insert(record.key)
            let old = known[record.key]
            if list {
                // The list as it is now, and what left it since it was last sent.
                let nowKeys = Set(Self.items(value).compactMap(Self.itemKey))
                let left = Self.items(old?.v).compactMap(Self.itemKey).filter { !nowKeys.contains($0) }
                var removed: [String] = []
                var seen = Set<String>()
                for key in Self.removed(old?.v) + left where !nowKeys.contains(key) && seen.insert(key).inserted { removed.append(key) }
                record.v = .object(["items": .array(Self.items(value)), "removed": .array(removed.suffix(Self.removedLimit).map { .string($0) })])
                if let old, old.v != nil, Self.items(old.v) == Self.items(value) { continue }
            } else if let old, old.v == value {
                continue
            }
            if let old { record.t = max(time, old.t + 1) }
            changed.append(record)
        }
        for (recordKey, old) in known where !present.contains(recordKey) && old.v != nil
            && (scope.map { prefixes in prefixes.contains { old.i.hasPrefix($0) } } ?? true) {
            changed.append(SyncItem(k: kind, i: old.i, v: nil, t: max(time, old.t + 1), d: device, l: old.l))
        }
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
    private func append(_ records: [SyncItem], device: String, key: SymmetricKey, credentials: RelayCredentials, epoch started: Int) async throws {
        var settings = try await settings()
        let seal = { (record: SyncItem) throws -> Data in NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode(record), key)) }
        var frames: [Data]
        if settings.generation == nil || settings.logBytes > Self.compactAfter {
            var all = try await table()
            for record in records { all[record.key] = record }
            frames = try all.values.sorted { $0.key < $1.key }.map(seal)
            settings.generation = UUID().uuidString
            settings.logBytes = 0
        } else {
            frames = try records.map(seal)
        }
        let generation = settings.generation!
        settings.logBytes += try await NotebookSync.relayCall {
            try await pairing.relay.appendFrames(credentials, channel: "records", device: device, generation: generation, frames: frames)
        }
        guard epoch == started else { throw NotebookSyncError.off }
        try await save(settings)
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
        guard !stopping else { throw NotebookSyncError.off }
        busy += 1
        defer { busy -= 1 }
        let started = epoch
        let (device, key, credentials) = try await active()
        try await purgeRetired()
        let settings = try await settings()
        var cursors = settings.cursors
        var table = try await table()
        var changed = Set<String>()
        func take(_ boxes: [Data]) {
            for box in boxes {
                guard let plain = try? NotebookSync.open(box, key), let record = try? JSONDecoder().decode(SyncItem.self, from: plain),
                      Self.kinds.contains(record.k) else { continue }
                let merged = Self.merge(table[record.key], record)
                if merged != table[record.key] {
                    table[record.key] = merged
                    changed.insert(record.key)
                }
            }
        }
        let mine = credentials.handle(device)
        let streams = try await NotebookSync.relayCall { try await pairing.relay.readAll(credentials, channel: "records", cursors: settings.cursors) }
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
        pending = [token: (items, cursors)]
        return (items, token)
    }

    /// The browser applied what `pull` returned: keep it, and move each
    /// log's cursor on. Learned habits are applied here.
    func acknowledge(_ token: String, learning: LearningEngine?, cookbook: Cookbook? = nil) async throws -> Int {
        cookbookAdopted = 0
        guard let (items, cursors) = pending.removeValue(forKey: token) else { return 0 }
        // Merged again with the table as it is now: a record this Mac sent
        // since the pull is never put back to what it was before.
        let now = try await table()
        for item in items {
            let merged = Self.merge(now[item.key], item)
            if merged != now[item.key] { try await store.put(merged, collection: Self.collection, id: item.key) }
        }
        var adopted = 0
        if let learning, try await isOn("learning") {
            for item in items where item.k == "learning" { adopted += Self.adoptLearning(item, into: learning) }
        }
        // Cookbook recipes, like learned habits, are applied here.
        if let cookbook, try await isOn("cookbook") {
            cookbookAdopted = try await cookbook.adopt(items)
        }
        var settings = try await settings()
        for (device, cursor) in cursors { settings.cursors[device] = cursor }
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

    // MARK: Learned habits

    /// Each model as one list record: an item per association, with its
    /// time, so the newer copy of each wins. A folder placement names its
    /// folder ("@Name"), since folder ids differ between Macs.
    static func learningRecords(_ state: LearningState) -> [(id: String, value: JSONValue, list: Bool)] {
        LearningModel.allCases.compactMap { model in
            guard let table = state.tables[model.rawValue], !table.isEmpty else { return nil }
            var items: [JSONValue] = []
            for (context, labels) in table.sorted(by: { $0.key < $1.key }) {
                for (label, association) in labels.sorted(by: { $0.key < $1.key }) {
                    var portable = label
                    if model == .placement {
                        guard !label.hasPrefix("@") else { items.append(item(context, label, association)); continue }
                        guard let name = state.names["placement:\(label)"], !name.isEmpty else { continue }
                        portable = "@" + name.lowercased()
                    }
                    items.append(item(context, portable, association, name: model == .placement ? nil : state.names["\(model.rawValue):\(label)"]))
                }
            }
            return (model.rawValue, .object(["items": .array(items)]), true)
        }
    }

    private static func item(_ context: String, _ label: String, _ association: Association, name: String? = nil) -> JSONValue {
        var object: [String: JSONValue] = ["key": .string("\(context)\u{1F}\(label)"), "w": .number(association.weight),
                                           "u": .number(association.updated), "c": .number(Double(association.count))]
        if let name { object["n"] = .string(name) }
        return .object(object)
    }

    static func adoptLearning(_ record: SyncItem, into engine: LearningEngine) -> Int {
        guard let model = LearningModel(rawValue: record.i) else { return 0 }
        var adopted = 0
        for item in items(record.v) {
            guard let key = itemKey(item), let weight = item["w"]?.doubleValue, let updated = item["u"]?.doubleValue else { continue }
            let parts = key.components(separatedBy: "\u{1F}")
            guard parts.count == 2 else { continue }
            let association = Association(weight: weight, updated: updated, count: item["c"]?.intValue ?? 1)
            if engine.adoptSynced(model, context: parts[0], label: parts[1], association: association, name: item["n"]?.stringValue) { adopted += 1 }
        }
        return adopted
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
        register("sync.setKind") { params, context in
            try userOnly(context)
            try await sync.setKind(try params.string("kind"), on: params.bool("on", default: true))
            return try await sync.status()
        }
        register("sync.publish") { [unowned self] params, context in
            try userOnly(context)
            let kind = try params.string("kind")
            var given: [(id: String, value: JSONValue, list: Bool)] = []
            if kind == "learning" {
                // Learned habits come from the runtime itself, and only while learning is on.
                guard self.learning.enabled else { return .object(["sent": .number(0)]) }
                given = RecordSync.learningRecords(self.learning.current)
            } else if kind == "cookbook" {
                // So do Cookbook recipes, from its encrypted store.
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
            let (changes, token) = try await syncError { try await sync.pull() }
            return .object(["changes": encode(changes), "token": .string(token)])
        }
        register("sync.ack") { [unowned self] params, context in
            try userOnly(context)
            let adopted = try await sync.acknowledge(try params.string("token"), learning: self.learning, cookbook: self.cookbook)
            if adopted > 0 { try? await self.saveLearning() }
            let recipes = await sync.cookbookAdopted
            if recipes > 0 { self.broadcast("cookbook.changed", .object(["synced": .number(Double(recipes))])) }
            return .object(["learned": .number(Double(adopted)), "recipes": .number(Double(recipes))])
        }
        // What this Mac knows of a kind (ids starting with `prefix`): a
        // container you just started sharing takes in what's there.
        register("sync.records") { params, context in
            try userOnly(context)
            let kind = try params.string("kind"), prefix = params.optionalString("prefix") ?? ""
            guard ["containerTabs", "cookies", "macs", "links"].contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't list that.") }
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
