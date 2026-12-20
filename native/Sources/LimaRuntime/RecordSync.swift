import CryptoKit
import Foundation
import LimaLearning
import LimaProtocol
import LimaStorage

// MARK: Sync between Macs for everything but the Notebook
//
// Folders, Essentials, pinned tabs, folder rules, Lima settings, learned
// habits, the container setup and Cookbook recipes, each a kind of record. Same transport,
// same pairing and same sealing as Notebook sync (NotebookSync.swift): the
// iCloud Drive folder, one append-only log per Mac (`<device>.limarecords`),
// a key derived from the code only your Macs know. Never the Keychain: the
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
}

actor RecordSync {
    static let kinds = ["folders", "essentials", "pinned", "folderRules", "settings", "learning", "containers", "cookbook"]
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
        guard Self.kinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        var settings = try await settings()
        settings.kinds[kind] = on
        try await save(settings)
    }

    /// Kinds are on by default once your Macs are paired; each has a switch.
    func isOn(_ kind: String) async throws -> Bool { try await settings().kinds[kind] ?? true }

    private func active() async throws -> (device: String, key: SymmetricKey) {
        guard let code = try await pairing.pairedCode() else { throw NotebookSyncError.off }
        return (try await pairing.deviceID(), try Self.key(code))
    }

    private func log(_ device: String) -> URL { folder.appendingPathComponent("\(device)\(Self.logSuffix)") }

    private func recoverOnce() {
        guard !recovered else { return }
        recovered = true
        JournaledFile.recover(journal: journal)
    }

    func status() async throws -> JSONValue {
        let settings = try await settings()
        let code = try await pairing.pairedCode()
        let device = try await pairing.deviceID()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        let others = Set(names.filter { !$0.hasPrefix(".") && !$0.hasPrefix(device) && ($0.hasSuffix(Self.logSuffix) || $0.hasSuffix(".limasync")) }
            .map { $0.components(separatedBy: ".").first ?? $0 })
        var kinds: [String: JSONValue] = [:]
        for kind in Self.kinds { kinds[kind] = .bool(settings.kinds[kind] ?? true) }
        return .object(["paired": .bool(code != nil), "available": .bool(await pairing.available), "code": code.map { .string($0) } ?? .null,
                        "kinds": .object(kinds), "otherMacs": .number(Double(others.count)),
                        "lastPull": settings.lastPull.map { .number($0) } ?? .null, "lastPush": settings.lastPush.map { .number($0) } ?? .null])
    }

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
    func publish(kind: String, items given: [(id: String, value: JSONValue, list: Bool)], now: Date = Date()) async throws -> Int {
        guard Self.kinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        guard try await isOn(kind) else { return 0 }
        let (device, key) = try await active()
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
        for (recordKey, old) in known where !present.contains(recordKey) && old.v != nil {
            changed.append(SyncItem(k: kind, i: old.i, v: nil, t: max(time, old.t + 1), d: device, l: old.l))
        }
        guard !changed.isEmpty else { return 0 }
        try await append(changed, device: device, key: key)
        for record in changed { try await store.put(record, collection: Self.collection, id: record.key) }
        var settings = try await settings()
        settings.lastPush = time
        try await save(settings)
        return changed.count
    }

    private func append(_ records: [SyncItem], device: String, key: SymmetricKey) async throws {
        recoverOnce()
        let file = log(device)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: file.path) {
            try JournaledFile.write(Self.header(), to: file, journal: journal)
        }
        var data = Data()
        for record in records { data += NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode(record), key)) }
        try JournaledFile.append(data, to: file, journal: journal)
        // A log past 4 MB is rewritten as one record per id, under a new generation.
        let size = ((try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? Int) ?? 0
        if size > Self.compactAfter {
            var compacted = Self.header()
            for record in try await table().values where record.d == device {
                compacted += NotebookSync.frame(try NotebookSync.seal(try JSONEncoder().encode(record), key))
            }
            try JournaledFile.write(compacted, to: file, journal: journal)
        }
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
        let (device, key) = try await active()
        recoverOnce()
        let settings = try await settings()
        var cursors = settings.cursors
        var table = try await table()
        var changed = Set<String>()
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] {
            if name.hasPrefix("."), name.hasSuffix("\(Self.logSuffix).icloud") {
                NotebookSync.requestDownload(folder.appendingPathComponent(name))
                continue
            }
            guard name.hasSuffix(Self.logSuffix) else { continue }
            let other = String(name.dropLast(Self.logSuffix.count))
            guard other != device, let data = try? Data(contentsOf: folder.appendingPathComponent(name)),
                  data.count >= NotebookSync.headerSize, data.prefix(8) == Self.magic else { continue }
            let generation = String(decoding: data[data.startIndex + 8..<data.startIndex + NotebookSync.headerSize], as: UTF8.self)
                .trimmingCharacters(in: .whitespaces)
            let parts = (settings.cursors[other] ?? "").split(separator: ":")
            let offset = parts.count == 2 && String(parts[0]) == generation ? Int(parts[1]) ?? 0 : 0
            let (sealed, next) = NotebookSync.records(in: data, from: offset)
            for box in sealed {
                guard let plain = try? NotebookSync.open(box, key), let record = try? JSONDecoder().decode(SyncItem.self, from: plain),
                      Self.kinds.contains(record.k) else { continue }
                let merged = Self.merge(table[record.key], record)
                if merged != table[record.key] {
                    table[record.key] = merged
                    changed.insert(record.key)
                }
            }
            cursors[other] = "\(generation):\(next)"
        }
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
        for item in items { try await store.put(item, collection: Self.collection, id: item.key) }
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

    /// Turns pairing off for these kinds on this Mac: what it knows of the
    /// other Macs is forgotten (their logs stay theirs).
    func forget() async throws {
        for info in try await store.info(collection: Self.collection) { try await store.delete(collection: Self.collection, id: info.id) }
        try await save(RecordSyncSettings())
        try? FileManager.default.removeItem(at: log(try await pairing.deviceID()))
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
            return try await sync.status()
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
            let sent = try await syncError { try await sync.publish(kind: kind, items: given) }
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
        register("sync.forget") { params, context in
            try userOnly(context)
            try await sync.forget()
            return .null
        }
    }
}
