import CryptoKit
import Foundation
import LimaProtocol
import LimaRelay
import Observation

/// The Cookbook between the phone and your Macs, as the Macs' RecordSync sends
/// it: sealed records on the relay's "records" channel, one append-only log per
/// device, merged per record (LimaRelay's RecordMerge: last writer wins, a
/// deleted recipe a tombstone that stays deleted). The phone also writes its own
/// "macs" record, so your Macs' Sync settings list it as "iPhone" with what it
/// syncs, and reads theirs, to say under each switch which Macs have it on.
///
/// Only `cookbook`, `macs` and `links` are taken in; every other kind (live pages
/// in linked containers, anything older Lima sent) is left alone, never kept and
/// never sent. The table of what the phone knows, its cursors and its log's
/// generation are in Application Support/Lima/Sync/records.json, with complete
/// file protection.
@Observable
@MainActor
final class PhoneRecordSync {
    static let shared = PhoneRecordSync(file: LocalFiles.root.appendingPathComponent("Sync/records.json"), sync: .shared, cookbook: .shared)
    static let channel = "records"
    static let kinds: Set<String> = ["cookbook", "macs", "links"]
    /// Past this a log is written again as every record the phone knows.
    static let compactAfter = 4_000_000

    struct State: Codable, Equatable {
        var table: [String: RecordItem] = [:]
        var cursors: [String: String] = [:]
        var generation: String?
        var logBytes = 0
    }

    /// Your other devices on the map ("macs" records), by device id.
    private(set) var devices: [String: JSONValue] = [:]

    @ObservationIgnored private let file: URL
    @ObservationIgnored private let sync: PhoneSync
    @ObservationIgnored private let cookbook: CookbookStore
    @ObservationIgnored private var state = State()
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var publishing: Task<Void, Never>?

    init(file: URL, sync: PhoneSync, cookbook: CookbookStore) {
        self.file = file
        self.sync = sync
        self.cookbook = cookbook
        sync.onChange[Self.channel] = { [weak self] in await self?.syncNow() }
        sync.onPaired.append { [weak self] in await self?.syncNow() }
        sync.onTurnedOff.append { [weak self] in self?.forget() }
        sync.onKind.append { [weak self] kind, on in await self?.switched(kind, on: on) }
        cookbook.onChange = { [weak self] in self?.publishSoon() }
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode(State.self, from: data) { state = saved }
        refreshDevices()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(state) { try? LocalFiles.write(data, to: file) }
    }

    private func forget() {
        publishing?.cancel()
        state = State()
        devices = [:]
        LocalFiles.remove(file)
    }

    // MARK: Running one at a time

    /// Reads what your Macs changed, applies it, then sends what changed here.
    func syncNow() async {
        await serially { [weak self] in
            await self?.pullNow()
            await self?.publishNow()
        }
    }

    /// Sends what changed here (a moment after a change, so a run of them goes together).
    func publishSoon() {
        guard sync.paired else { return }
        publishing?.cancel()
        publishing = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self else { return }
            await self.serially { [weak self] in await self?.publishNow() }
        }
    }

    private func serially(_ work: @escaping @MainActor () async -> Void) async {
        let previous = running
        let task = Task { @MainActor in
            await previous?.value
            await work()
        }
        running = task
        await task.value
    }

    private func switched(_ kind: String, on: Bool) async {
        guard kind == "cookbook" else {
            // The Notebook's own switch changes what this phone says it syncs.
            await serially { [weak self] in await self?.publishNow() }
            return
        }
        load()
        if on {
            // Read every log from the start again: what came while it was off
            // was left alone, and the merge ignores what it already has.
            state.cursors = [:]
            save()
            await syncNow()
        } else {
            await serially { [weak self] in await self?.publishNow() }
        }
    }

    // MARK: What the phone has

    /// This phone on your Macs' map: "iPhone", no containers, what it syncs and its version.
    private func deviceRecord() -> JSONValue {
        let kinds = PhoneSync.kinds.filter { sync.isOn($0) }.sorted()
        var value: [String: JSONValue] = ["name": .string(PhoneSync.name), "containers": .array([]), "device": .string("iPhone"),
                                          "kinds": .array(kinds.map(JSONValue.string))]
        let version = PhoneSync.version
        if version.range(of: #"^\d{1,4}(\.\d{1,4}){0,3}$"#, options: .regularExpression) != nil { value["version"] = .string(version) }
        return .object(value)
    }

    private func given(_ kind: String) -> [(id: String, value: JSONValue, list: Bool)] {
        switch kind {
        case "cookbook":
            return cookbook.newestFirst.compactMap { record in
                guard let id = record["id"].string, let value = try? JSONValue.from(record) else { return nil }
                return (id, value, false)
            }
        case "macs": return [(sync.device, deviceRecord(), false)]
        default: return []
        }
    }

    // MARK: Publishing

    private func publishNow() async {
        load()
        guard sync.paired, let credentials = sync.credentials, let key = sync.recordsKey else { return }
        let time = LocalFiles.now()
        var changed: [RecordItem] = []
        for kind in ["cookbook", "macs"] where kind != "cookbook" || sync.isOn("cookbook") {
            let known = state.table.filter { $0.value.k == kind }
            // The phone ends only its own map record, never another device's.
            let scope = kind == "macs" ? [sync.device] : nil
            changed += RecordMerge.changes(kind: kind, given: given(kind), known: known, scope: scope, time: time, device: sync.device)
        }
        guard !changed.isEmpty else { return }
        var next = state
        for record in changed { next.table[record.key] = record }
        let frames: [Data]
        let seal = { (record: RecordItem) throws -> Data in RelayFrames.frame(try RelaySyncKeys.seal(try JSONEncoder().encode(record), key)) }
        do {
            if next.generation == nil || next.logBytes > Self.compactAfter {
                // The first log, and one grown past 4 MB: every record the phone
                // knows, under a new generation, so a device that joins later
                // gets the whole state from this one.
                frames = try next.table.values.sorted { $0.key < $1.key }.map(seal)
                next.generation = UUID().uuidString
                next.logBytes = 0
            } else {
                frames = try changed.map(seal)
            }
            next.logBytes += try await sync.transport.appendFrames(credentials, channel: Self.channel, device: sync.device,
                                                                    generation: next.generation!, frames: frames)
            sync.report(nil)
        } catch {
            sync.report(error)
            return
        }
        // Turned off while sending: keep nothing.
        guard sync.paired else { return }
        state.table = next.table
        state.generation = next.generation
        state.logBytes = next.logBytes
        save()
    }

    // MARK: Pulling

    private func pullNow() async {
        load()
        guard sync.paired, let credentials = sync.credentials, let key = sync.recordsKey else { return }
        let streams: [RelayStream]
        do {
            streams = try await sync.transport.readAll(credentials, channel: Self.channel, cursors: state.cursors)
            sync.report(nil)
        } catch {
            sync.report(error)
            return
        }
        guard sync.paired else { return }
        let mine = credentials.handle(sync.device)
        let cookbookOn = sync.isOn("cookbook")
        var changed: [String: RecordItem] = [:]
        for stream in streams where stream.device != mine {
            for box in RelayFrames.unframe(stream.frames).records {
                guard let plain = try? RelaySyncKeys.open(box, key), let record = try? JSONDecoder().decode(RecordItem.self, from: plain),
                      Self.kinds.contains(record.k), record.k != "cookbook" || cookbookOn else { continue }
                // Only another device's own record of itself; this phone's is its own.
                if record.k == "macs", record.i == sync.device { continue }
                let merged = RecordMerge.merge(state.table[record.key], record)
                if merged != state.table[record.key] {
                    state.table[record.key] = merged
                    changed[record.key] = merged
                }
            }
            state.cursors[stream.device] = "\(stream.generation):\(stream.next)"
        }
        for record in changed.values where record.k == "cookbook" {
            let value = record.v.flatMap { try? JSON.parse(try JSONEncoder().encode($0)) }
            cookbook.adoptSynced(record.i, value)
        }
        save()
        refreshDevices()
    }

    // MARK: Your devices

    private func refreshDevices() {
        var out: [String: JSONValue] = [:]
        for record in state.table.values where record.k == "macs" && record.i != sync.device {
            if let value = record.v { out[record.i] = value }
        }
        devices = out
    }

    /// Under a switch: which of your Macs have that kind on, from what each says
    /// it syncs ("" until a Mac has said; Lima before 6.5.10 doesn't).
    func coverage(_ kind: String) -> String {
        let others = devices.values.filter { $0["kinds"]?.arrayValue != nil }
        guard !others.isEmpty else { return "" }
        let name = { (value: JSONValue) in value["name"]?.stringValue ?? "Mac" }
        let on = others.filter { ($0["kinds"]?.arrayValue ?? []).contains(.string(kind)) }.map(name).sorted()
        let off = others.filter { !($0["kinds"]?.arrayValue ?? []).contains(.string(kind)) }.map(name).sorted()
        if sync.isOn(kind) {
            if on.isEmpty { return "On here, but off on \(Self.words(off)): turn it on there to sync." }
            return "Syncs with \(Self.words(on))." + (off.isEmpty ? "" : " Off on \(Self.words(off)).")
        }
        return on.isEmpty ? "Kept on this iPhone. Off on your Macs too." : "Kept on this iPhone. On \(Self.words(on))."
    }

    private static func words(_ items: [String]) -> String {
        items.count <= 1 ? items.joined() : items.dropLast().joined(separator: ", ") + " and " + items.last!
    }
}
