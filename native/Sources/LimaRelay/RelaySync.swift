import CryptoKit
import Foundation
import LimaProtocol

// MARK: The Notebook's and the records' logs, as every device writes them
//
// What a Mac's NotebookSync and RecordSync (LimaRuntime) and Lima for iPhone
// share, so the phone writes exactly what the Macs read: the two record keys
// (each derived from the sync code on its own branch, apart from the relay's
// ids and token), sealing, the length-prefixed frames the logs hold, the
// two record formats, the per-record merge, and appending and reading logs
// through a RelayTransport. Platform-free: Foundation, CryptoKit and
// LimaProtocol only. docs/architecture/sync.md and notebook-sync.md have the
// formats.

/// The keys a sync code derives for the two logs, and their sealing.
public enum RelaySyncKeys {
    /// The Notebook's key: HKDF-SHA256(code, "Lima Notebook Sync v1", "notebook-sync").
    public static func notebook(_ code: String) throws -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(try RelayCode.normalize(code).utf8)),
                               salt: Data("Lima Notebook Sync v1".utf8), info: Data("notebook-sync".utf8), outputByteCount: 32)
    }

    /// The records' key: HKDF-SHA256(code, "Lima Sync v1", "lima-records").
    public static func records(_ code: String) throws -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(try RelayCode.normalize(code).utf8)),
                               salt: Data("Lima Sync v1".utf8), info: Data("lima-records".utf8), outputByteCount: 32)
    }

    /// A ChaChaPoly box, in CryptoKit's combined form (nonce, ciphertext, tag).
    public static func seal(_ data: Data, _ key: SymmetricKey) throws -> Data { try ChaChaPoly.seal(data, using: key).combined }
    public static func open(_ data: Data, _ key: SymmetricKey) throws -> Data { try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key) }
}

/// Length-prefixed records: a 4-byte big-endian length, then the sealed box.
public enum RelayFrames {
    /// The largest record a log takes (a note's whole history).
    public static let recordLimit = 8_000_000

    public static func frame(_ sealed: Data) -> Data {
        var length = UInt32(sealed.count).bigEndian
        return Data(bytes: &length, count: 4) + sealed
    }

    /// Complete records from `start` on, and where the next one starts (a
    /// log may end part-way through one).
    public static func unframe(_ data: Data, from start: Int = 0) -> (records: [Data], next: Int) {
        var position = start, out: [Data] = []
        while position + 4 <= data.count {
            let length = data[data.startIndex + position..<data.startIndex + position + 4].reduce(0) { $0 << 8 | Int($1) }
            guard length > 0, length <= recordLimit * 2, position + 4 + length <= data.count else { break }
            out.append(data[data.startIndex + position + 4..<data.startIndex + position + 4 + length])
            position += 4 + length
        }
        return (out, position)
    }
}

// MARK: The Notebook's records

/// One record in a Notebook log, before sealing: a Yjs update for a note.
public struct NoteSyncRecord: Codable, Equatable, Sendable {
    /// The note.
    public var n: String
    /// A Yjs update (base64).
    public var u: String
    /// The note's title, for a device that doesn't have the note yet.
    public var t: String?
    /// The title was given by hand (a rename the other devices take).
    public var s: Bool?
    /// The note went to Recently Deleted at this time (ms), or 0: it came
    /// back from there. Absent on every other record (and from Lima 6.5.11
    /// and earlier, which ignore it).
    public var x: Double?
    /// When, and which device.
    public var a: Double
    public var d: String

    public init(n: String, u: String, t: String? = nil, s: Bool? = nil, x: Double? = nil, a: Double, d: String) {
        self.n = n; self.u = u; self.t = t; self.s = s; self.x = x; self.a = a; self.d = d
    }

    /// An update that changes nothing (Yjs's empty update): what a record that
    /// only moves a note to or from Recently Deleted carries, so a Lima that
    /// doesn't know `x` merges it harmlessly.
    public static let emptyUpdate = "AAA="
}

// MARK: The records: Cookbook recipes, linked containers, the Sync Map

/// One record, before sealing: { k: kind, i: id, v: value or none (a
/// tombstone), t: when (ms), d: device, l: whether it's a list }.
public struct RecordItem: Codable, Equatable, Sendable {
    public var k: String
    public var i: String
    public var v: JSONValue?
    public var t: Double
    public var d: String
    public var l: Bool?

    public init(k: String, i: String, v: JSONValue?, t: Double, d: String, l: Bool? = nil) {
        self.k = k; self.i = i; self.v = v; self.t = t; self.d = d; self.l = l
    }

    public var isList: Bool { l == true }
    public var key: String { "\(k)\u{1F}\(i)" }

    /// Whether `self` was written after `other`: the later `t`, then the larger device id.
    public func newer(than other: RecordItem) -> Bool { t != other.t ? t > other.t : d > other.d }
}

/// Settling records per record, the same on every device.
public enum RecordMerge {
    public static let removedLimit = 500

    /// The record after `remote` meets `local`: last writer wins, tombstones
    /// included; two lists merge.
    public static func merge(_ local: RecordItem?, _ remote: RecordItem) -> RecordItem {
        guard let local else { return remote }
        let (winner, loser) = remote.newer(than: local) ? (remote, local) : (local, remote)
        guard winner.isList, loser.isList, let won = winner.v, let lost = loser.v else { return winner }
        var merged = winner
        merged.v = mergeLists(won, lost)
        return merged
    }

    public static func items(_ value: JSONValue?) -> [JSONValue] { value?["items"]?.arrayValue ?? [] }
    public static func removed(_ value: JSONValue?) -> [String] { (value?["removed"]?.arrayValue ?? []).compactMap(\.stringValue) }
    public static func itemKey(_ item: JSONValue) -> String? { item["key"]?.stringValue }

    /// The newer list's items in its order, then the older list's items it
    /// neither has nor removed. Items with a time `u` keep the newer copy.
    public static func mergeLists(_ newer: JSONValue, _ older: JSONValue) -> JSONValue {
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

    /// The changed records for `kind` when a device has `given` now and its
    /// table knew `known`: new and changed records stamped `time` (always
    /// after the record they replace), and tombstones for records gone,
    /// limited to ids starting with one of `scope`'s prefixes when given.
    /// Lists carry what left them since they were last sent in `removed`.
    public static func changes(kind: String, given: [(id: String, value: JSONValue, list: Bool)], known: [String: RecordItem],
                               scope: [String]?, time: Double, device: String) -> [RecordItem] {
        var changed: [RecordItem] = []
        var present = Set<String>()
        for (id, value, list) in given {
            var record = RecordItem(k: kind, i: id, v: value, t: time, d: device, l: list ? true : nil)
            present.insert(record.key)
            let old = known[record.key]
            if list {
                let nowKeys = Set(items(value).compactMap(itemKey))
                let left = items(old?.v).compactMap(itemKey).filter { !nowKeys.contains($0) }
                var gone: [String] = []
                var seen = Set<String>()
                for key in removed(old?.v) + left where !nowKeys.contains(key) && seen.insert(key).inserted { gone.append(key) }
                record.v = .object(["items": .array(items(value)), "removed": .array(gone.suffix(removedLimit).map { .string($0) })])
                if let old, old.v != nil, items(old.v) == items(value) { continue }
            } else if let old, old.v == value {
                continue
            }
            if let old { record.t = max(time, old.t + 1) }
            changed.append(record)
        }
        for (recordKey, old) in known where old.k == kind && !present.contains(recordKey) && old.v != nil
            && (scope.map { prefixes in prefixes.contains { old.i.hasPrefix($0) } } ?? true) {
            changed.append(RecordItem(k: kind, i: old.i, v: nil, t: max(time, old.t + 1), d: device, l: old.l))
        }
        return changed
    }
}

// MARK: Logs through the relay

extension RelayTransport {
    /// The relay takes batches of up to 8 MB.
    public static var batchBytes: Int { 8_000_000 }

    /// Appends framed records to `device`'s log on `channel` (both by name),
    /// in batches the relay takes. The first batch of a new generation
    /// replaces the log. Returns the bytes sent.
    public func appendFrames(_ credentials: RelayCredentials, channel: String, device: String, generation: String, frames: [Data]) async throws -> Int {
        var batch = Data(), sent = 0
        let handle = credentials.handle(device), id = credentials.channel(channel)
        for frame in frames {
            if !batch.isEmpty, batch.count + frame.count > Self.batchBytes {
                try await append(credentials, channel: id, device: handle, generation: generation, frames: batch)
                sent += batch.count
                batch = Data()
            }
            batch += frame
        }
        if !batch.isEmpty {
            try await append(credentials, channel: id, device: handle, generation: generation, frames: batch)
            sent += batch.count
        }
        return sent
    }

    /// Every device's new batches on `channel` (by name) after `cursors`
    /// (handle → "generation:next"), reading until the relay has no more,
    /// one stream per device.
    public func readAll(_ credentials: RelayCredentials, channel: String, cursors: [String: String]) async throws -> [RelayStream] {
        var after = cursors.compactMapValues(RelayCursor.init)
        var out: [String: RelayStream] = [:]
        for _ in 0..<64 {
            let (streams, more) = try await read(credentials, channel: credentials.channel(channel), after: after)
            for stream in streams {
                if var known = out[stream.device], known.generation == stream.generation {
                    known.frames += stream.frames
                    known.next = stream.next
                    out[stream.device] = known
                } else {
                    out[stream.device] = stream
                }
                after[stream.device] = RelayCursor(generation: stream.generation, next: stream.next)
            }
            if !more { break }
        }
        return out.values.sorted { $0.device < $1.device }
    }
}
