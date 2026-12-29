import CryptoKit
import Foundation
import LimaProtocol
import LimaRelay
import LimaStorage

// MARK: Sign-ins and saved passwords of linked containers, between your Macs
//
// Two more kinds of record (RecordSync.swift), on the same transport, pairing
// and sealing as the rest, and held more tightly:
//
//  - Off until you turn each on, on each Mac, with the unlock card. A Mac
//    with one off neither sends it nor takes it in: another Mac's records of
//    it are skipped unread into any table, so they aren't passed on either.
//  - Only for the channels of containers linked on this Mac. A record's id is
//    its channel, U+0003, then the cookie or login it's for.
//  - Kept in a store of their own (`shared-signins`), sealed with the secrets
//    key: not in Lima's backups or Time Machine, and never opened by the
//    notes' recovery key. Row names there are keyed hashes, since a store's
//    row names are readable and these would name sites and user names.
//  - A deletion is only ever said, never guessed: a cookie missing here (a
//    session that ended with Lima, one Gecko evicted) isn't a sign-out.
//  - A change is written here before it's sent (the outbox), so one made
//    while the relay is away goes later, even after Lima restarts.
//  - Turning one off, or unlinking, drops this Mac's copy of the records and
//    rewrites its log on the relay without them. The cookies and passwords
//    in each Mac's containers stay as they are.

extension RecordSync {
    static let outbox = "syncOutbox"
    static let channelEnd: Character = "\u{3}"
    /// A removal is remembered this long, as the relay keeps an unused log.
    static let forgetRemovalsAfter: Double = 180 * 86_400_000

    /// The store sign-ins and passwords wait in, under the secrets key.
    static func openPrivateStore(data: URL, secrets: SecretStore) throws -> EncryptedStore {
        let directory = data.appendingPathComponent("shared-signins", isDirectory: true)
        let store = try EncryptedStore(directory: directory, keyProvider: secrets.keyProvider)
        SecretStore.excludeFromBackup(directory)
        return store
    }

    /// The channel a private record's id names.
    static func channel(of id: String) -> String { String(id.prefix { $0 != channelEnd }) }
    static func pair(_ record: SyncItem) -> String { "\(record.k)\u{1F}\(channel(of: record.i))" }

    /// The kinds and channels to take in now.
    static func accepted(linked: [String], hold: Set<String>, _ settings: RecordSyncSettings) -> Set<String> {
        Set(privateKinds.filter { on($0, settings) && !hold.contains($0) }.flatMap { kind in linked.map { "\(kind)\u{1F}\($0)" } })
    }

    private func sharesPrivate() async throws -> Bool {
        let settings = try await settings()
        return Self.privateKinds.contains { Self.on($0, settings) }
    }

    /// Whether a switch was ever used here: until then there's no store to open.
    private func everShared() async throws -> Bool {
        try await settings().kinds.keys.contains { Self.privateKinds.contains($0) }
    }

    /// A record's row name: a keyed hash, so the store's file names nothing.
    private func row(_ record: SyncItem) async throws -> String {
        guard let code = try await pairing.pairedCode() else { throw NotebookSyncError.off }
        return HMAC<SHA256>.authenticationCode(for: Data(record.key.utf8), using: try Self.key(code)).map { String(format: "%02x", $0) }.joined()
    }

    /// The private records this Mac knows; none while neither is shared.
    /// `forLog` leaves out cookies past their time and removals long done.
    func privateTable(forLog: Bool = false, now: Date = Date()) async throws -> [SyncItem] {
        guard try await sharesPrivate() else { return [] }
        let settings = try await settings()
        let ms = now.timeIntervalSince1970 * 1000
        return try await privateStore().allReadable(SyncItem.self, collection: Self.collection).values.filter { item in
            guard Self.on(item.k, settings) else { return false }
            guard forLog else { return true }
            guard let value = item.v else { return item.t > ms - Self.forgetRemovalsAfter }
            guard let expiry = value["expiry"]?.doubleValue, expiry > 0 else { return true }
            return expiry > ms
        }
    }

    /// Sends what changed: `items` as they are now, each with when it
    /// changed, and `gone`, the ones removed on purpose. Written here first;
    /// if the relay is away they go at the next sync. Returns how many changed.
    @discardableResult
    func publishPrivate(kind: String, items: [(id: String, value: JSONValue, t: Double?)], gone: [(id: String, t: Double?)] = [], now: Date = Date()) async throws -> Int {
        guard Self.privateKinds.contains(kind) else { throw BridgeError(.badRequest, "Lima doesn't sync that.") }
        guard try await isOn(kind) else { return 0 }
        return try await whileBusy { started in
            let (device, key, credentials) = try await self.active()
            let store = try self.privateStore()
            let time = now.timeIntervalSince1970 * 1000
            var known: [String: SyncItem] = [:]
            for record in try await self.privateTable() where record.k == kind { known[record.i] = record }
            // Never before the record it replaces, nor after now.
            func stamp(_ t: Double?, after old: SyncItem?) -> Double { max(min(t ?? time, time), (old?.t ?? -1) + 1) }
            var changed: [SyncItem] = []
            for item in items where known[item.id]?.v != item.value {
                changed.append(SyncItem(k: kind, i: item.id, v: item.value, t: stamp(item.t, after: known[item.id]), d: device))
            }
            for item in gone {
                guard let old = known[item.id], old.v != nil else { continue }
                changed.append(SyncItem(k: kind, i: item.id, v: nil, t: stamp(item.t, after: old), d: device))
            }
            // The switch may have gone off while this waited its turn.
            guard try await self.isOn(kind) else { return 0 }
            for record in changed {
                let row = try await self.row(record)
                try await store.put(record, collection: Self.collection, id: row)
                try await store.put(record, collection: Self.outbox, id: row)
            }
            try await self.catchUp(device: device, key: key, credentials: credentials, epoch: started)
            if !changed.isEmpty {
                var settings = try await self.settings()
                settings.lastPush = time
                try await self.save(settings)
            }
            return changed.count
        }
    }

    /// Sends what waits in the outbox, and rewrites this Mac's log when it
    /// still holds records this Mac stopped sharing.
    func catchUp(device: String, key: SymmetricKey, credentials: RelayCredentials, epoch: Int) async throws {
        if try await settings().rewrite {
            try await append([], device: device, key: key, credentials: credentials, epoch: epoch)
        }
        guard try await sharesPrivate() else { return }
        let store = try privateStore()
        let waiting = try await store.allReadable(SyncItem.self, collection: Self.outbox).values.sorted { ($0.t, $0.key) < ($1.t, $1.key) }
        guard !waiting.isEmpty else { return }
        try await append(waiting, device: device, key: key, credentials: credentials, epoch: epoch)
        for record in waiting {
            let row = try await row(record)
            // One changed again meanwhile still waits.
            if try await store.get(SyncItem.self, collection: Self.outbox, id: row) == record { try await store.delete(collection: Self.outbox, id: row) }
        }
    }

    /// Keeps what the browser applied (`acknowledge`).
    func keepPrivate(_ items: [SyncItem]) async throws {
        guard !items.isEmpty, try await sharesPrivate() else { return }
        let store = try privateStore()
        let settings = try await settings()
        for item in items where Self.on(item.k, settings) {
            let row = try await row(item)
            let known = try await store.get(SyncItem.self, collection: Self.collection, id: row)
            let merged = Self.merge(known, item)
            if merged != known { try await store.put(merged, collection: Self.collection, id: row) }
        }
    }

    /// Drops private records of containers no longer linked here. Whether any went.
    func keepOnly(linked: [String]) async throws -> Bool {
        let channels = Set(linked)
        return try await dropPrivate { !channels.contains(Self.channel(of: $0.i)) }
    }

    /// A switch turned off: its records leave this Mac's table, and its log
    /// on the relay now, or as soon as the relay can be reached.
    func dropPrivate(_ kind: String) async throws {
        var settings = try await settings()
        settings.taken.removeAll { $0.hasPrefix("\(kind)\u{1F}") }
        try await save(settings)
        guard try await dropPrivate(where: { $0.k == kind }) else { return }
        _ = try? await whileBusy { started in
            let (device, key, credentials) = try await self.active()
            try await self.catchUp(device: device, key: key, credentials: credentials, epoch: started)
        }
    }

    private func dropPrivate(where drop: (SyncItem) -> Bool) async throws -> Bool {
        guard try await everShared() else { return false }
        let store = try privateStore()
        let dropped = try await store.allReadable(SyncItem.self, collection: Self.collection).values.filter(drop)
        guard !dropped.isEmpty else { return false }
        var settings = try await settings()
        settings.generation = nil
        settings.rewrite = true
        drops += 1
        try await save(settings)
        for record in dropped {
            let row = try await row(record)
            try await store.delete(collection: Self.collection, id: row)
            try await store.delete(collection: Self.outbox, id: row)
        }
        return true
    }

    /// Turn Off Sync: nothing of the other Macs' sign-ins or passwords stays in the store.
    func forgetPrivate() async throws {
        guard try await everShared() else { return }
        let store = try privateStore()
        for collection in [Self.collection, Self.outbox] {
            for info in try await store.info(collection: collection) { try await store.delete(collection: collection, id: info.id) }
        }
    }

    // MARK: What the browser sends

    static func privateItems(_ params: JSONValue?) throws -> [(id: String, value: JSONValue, t: Double?)] {
        try (params?["items"]?.arrayValue ?? []).prefix(5_000).map { item in
            guard let id = item["i"]?.stringValue, id.contains(channelEnd), id.count <= 8_000, let value = item["v"], value != .null else {
                throw BridgeError(.badRequest, "Each record needs an id and a value.")
            }
            return (id, value, item["t"]?.doubleValue)
        }
    }

    static func goneItems(_ params: JSONValue?) -> [(id: String, t: Double?)] {
        (params?["gone"]?.arrayValue ?? []).prefix(5_000).compactMap { item in item["i"]?.stringValue.map { ($0, item["t"]?.doubleValue) } }
    }
}
