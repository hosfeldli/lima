import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

// MARK: The Notebook's CRDT journal and encrypted sync between Macs
//
// Each note has a Yjs document (ui/note-crdt.sys.mjs) next to its Markdown.
// The journal keeps that document's updates, sealed in the encrypted store
// like every other record, so edits merge without conflicts and an edit that
// reached the journal survives a crash before the note was saved.
//
// Sync (off by default; Settings → Sync) sends the same updates, sealed with
// a key only your Macs know, through Lima's relay (SyncRelay.swift): one
// append-only log per Mac, so two Macs never write the same log. Each Mac
// reads the others' logs when the Notebook opens or the relay says one
// changed; Yjs merges them. The relay sees only sealed bytes. Lima 6.4 and
// earlier used a folder in iCloud Drive; it's read until every Mac moved.
// docs/architecture/notebook-sync.md has the format and the threat model.

/// A note's CRDT updates, as base64 (the browser's Yjs encoding).
struct NoteCRDTJournal: Codable, Equatable, Sendable {
    var id: String
    /// The note as saved: every update up to `revision`.
    var updates: [String]
    /// Edits the editor made since, not saved yet (what a crash would lose).
    var pending: [String] = []
    /// The note revision `updates` reaches.
    var revision: Int?
    /// The state vector of what this Mac already sent to its sync log.
    var pushed: String?
    var at: Double

    init(id: String, updates: [String], pending: [String] = [], revision: Int? = nil, pushed: String? = nil, at: Double) {
        self.id = id
        self.updates = updates
        self.pending = pending
        self.revision = revision
        self.pushed = pushed
        self.at = at
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        updates = try container.decode([String].self, forKey: .updates)
        pending = try container.decodeIfPresent([String].self, forKey: .pending) ?? []
        revision = try container.decodeIfPresent(Int.self, forKey: .revision)
        pushed = try container.decodeIfPresent(String.self, forKey: .pushed)
        at = try container.decode(Double.self, forKey: .at)
    }
}

/// One record in a sync log, before sealing.
struct SyncRecord: Codable, Equatable, Sendable {
    /// The note.
    var n: String
    /// A Yjs update (base64).
    var u: String
    /// The note's title, for a note this Mac doesn't have yet.
    var t: String?
    /// The title was given by hand (a rename that your other Macs take).
    var s: Bool? = nil
    /// When, and which Mac.
    var a: Double
    var d: String
}

struct NotebookSyncSettings: Codable, Equatable, Sendable {
    var enabled = false
    var device = UUID().uuidString
    /// The sync code (the key is derived from it), kept so Settings can show
    /// it again for your next Mac.
    var code: String?
    /// How far each other Mac's log has been read: its relay handle (or, for
    /// a log still in iCloud Drive, its device id) → generation:offset.
    var cursors: [String: String] = [:]
    var lastPull: Double?
    /// The code's pairing is on Lima's relay (SyncRelay.swift).
    var relayPaired = false
    /// This Mac's Notebook log on the relay: its generation and size.
    var generation: String?
    var logBytes = 0
    /// A pairing this Mac turned off while Lima's server couldn't be
    /// reached: its code, kept only until this Mac's copy is removed there.
    var leftover: String?

    init(enabled: Bool = false, device: String = UUID().uuidString, code: String? = nil, cursors: [String: String] = [:], lastPull: Double? = nil) {
        self.enabled = enabled
        self.device = device
        self.code = code
        self.cursors = cursors
        self.lastPull = lastPull
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        device = try container.decodeIfPresent(String.self, forKey: .device) ?? UUID().uuidString
        code = try container.decodeIfPresent(String.self, forKey: .code)
        cursors = try container.decodeIfPresent([String: String].self, forKey: .cursors) ?? [:]
        lastPull = try container.decodeIfPresent(Double.self, forKey: .lastPull)
        relayPaired = try container.decodeIfPresent(Bool.self, forKey: .relayPaired) ?? false
        generation = try container.decodeIfPresent(String.self, forKey: .generation)
        leftover = try container.decodeIfPresent(String.self, forKey: .leftover)
        logBytes = try container.decodeIfPresent(Int.self, forKey: .logBytes) ?? 0
    }
}

enum NotebookSyncError: Error, CustomStringConvertible, Equatable {
    case off, noFolder, needsCode, wrongCode, badCode, tooLarge, relay(String)
    var description: String {
        switch self {
        case .off: "Sync is off."
        case .noFolder: "iCloud Drive isn't on for this Mac."
        case .needsCode: "Your Macs already sync. Enter the code shown in Settings → Sync on another Mac."
        case .wrongCode: "That code doesn't match the one your other Mac uses."
        case .badCode: "That isn't a sync code. It has 26 letters and numbers."
        case .tooLarge: "That change is too large to sync."
        case .relay(let why): why
        }
    }
}

actor NotebookSync {
    static let settingsID = "notebookSync"
    static let journalCollection = "noteCRDT"
    static let magic = Data("LIMASYN1".utf8)
    static let checkText = Data("Lima Notebook sync key check v1".utf8)
    static let recordLimit = 8_000_000
    /// Crockford's base32: no I, L, O or U, so a code reads back unambiguously.
    static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    private let store: EncryptedStore
    let folder: URL
    private var cachedSettings: NotebookSyncSettings?

    /// The journal for this Mac's log writes, kept on this Mac (not in
    /// iCloud Drive): a push or compaction a kill cut short is rolled back or
    /// finished before the log is next written or read.
    let journalFolder: URL
    private var recovered = false

    /// Lima's relay: the transport between your Macs (SyncRelay.swift).
    let relay: SyncRelay

    init(store: EncryptedStore, folder: URL, journal: URL? = nil, relay: SyncRelay) {
        self.store = store
        self.relay = relay
        self.folder = folder
        self.journalFolder = journal ?? folder.appendingPathComponent(".lima-journal", isDirectory: true)
    }

    private func recoverOnce() {
        guard !recovered else { return }
        recovered = true
        JournaledFile.recover(journal: journalFolder)
    }

    /// The iCloud Drive folder Lima 6.4 and earlier synced through (read
    /// until every Mac has moved to the relay), or LIMA_SYNC_DIR for tests.
    static func defaultFolder(environment: [String: String] = ProcessInfo.processInfo.environment) -> URL {
        if let path = environment["LIMA_SYNC_DIR"] { return URL(fileURLWithPath: path) }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs/Lima Notebook Sync", isDirectory: true)
    }

    // MARK: Journal

    func journal(_ id: String) async throws -> NoteCRDTJournal? {
        try await store.get(NoteCRDTJournal.self, collection: Self.journalCollection, id: id)
    }

    /// Adds one update: to the saved state (with the revision it reaches),
    /// or, from the editor, as pending until its save lands. Returns how many
    /// saved updates the journal holds, so the browser knows when to compact.
    func append(_ id: String, update: String, pending: Bool, revision: Int?) async throws -> Int {
        guard update.utf8.count <= Self.recordLimit else { throw NotebookSyncError.tooLarge }
        var entry = try await journal(id) ?? NoteCRDTJournal(id: id, updates: [], at: Note.now())
        if pending { entry.pending.append(update) } else { entry.updates.append(update) }
        if let revision { entry.revision = revision }
        entry.at = Note.now()
        try await store.put(entry, collection: Self.journalCollection, id: id)
        return entry.updates.count
    }

    /// A save landed: these pending updates are now part of the saved state.
    /// Idempotent: updates already moved are skipped.
    func commit(_ id: String, updates: [String], revision: Int?) async throws {
        guard var entry = try await journal(id) else { return }
        for update in updates {
            guard let index = entry.pending.firstIndex(of: update) else { continue }
            entry.pending.remove(at: index)
            entry.updates.append(update)
        }
        if let revision, revision >= (entry.revision ?? 0) { entry.revision = revision }
        entry.at = Note.now()
        try await store.put(entry, collection: Self.journalCollection, id: id)
    }

    /// Replaces the saved updates with one merged state (and, optionally,
    /// records what was sent). Pending edits stay.
    func replace(_ id: String, state: String, pushed: String?, revision: Int?) async throws {
        guard state.utf8.count <= Self.recordLimit else { throw NotebookSyncError.tooLarge }
        let old = try await journal(id)
        try await store.put(NoteCRDTJournal(id: id, updates: [state], pending: old?.pending ?? [], revision: revision ?? old?.revision,
                                            pushed: pushed ?? old?.pushed, at: Note.now()),
                            collection: Self.journalCollection, id: id)
    }

    /// You chose Discard for edits a crash left unsaved.
    func discardPending(_ id: String) async throws {
        guard var entry = try await journal(id), !entry.pending.isEmpty else { return }
        entry.pending = []
        try await store.put(entry, collection: Self.journalCollection, id: id)
    }

    func forget(_ id: String) async throws {
        try await store.delete(collection: Self.journalCollection, id: id)
    }

    // MARK: Settings and the code

    func settings() async throws -> NotebookSyncSettings {
        if let cachedSettings { return cachedSettings }
        let saved = try await store.get(NotebookSyncSettings.self, collection: "settings", id: Self.settingsID) ?? NotebookSyncSettings()
        cachedSettings = saved
        return saved
    }

    private func save(_ settings: NotebookSyncSettings) async throws {
        try await store.put(settings, collection: "settings", id: Self.settingsID)
        cachedSettings = settings
    }

    /// 16 random bytes as 26 characters, shown in groups: "7K2QM-…".
    static func newCode() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        var bits = 0, value = 0, out = ""
        for byte in bytes {
            value = (value << 8) | Int(byte)
            bits += 8
            while bits >= 5 { out.append(alphabet[(value >> (bits - 5)) & 31]); bits -= 5 }
        }
        if bits > 0 { out.append(alphabet[(value << (5 - bits)) & 31]) }
        return format(out)
    }

    static func format(_ code: String) -> String {
        stride(from: 0, to: code.count, by: 5).map { start in
            let from = code.index(code.startIndex, offsetBy: start)
            return String(code[from..<code.index(from, offsetBy: min(5, code.count - start))])
        }.joined(separator: "-")
    }

    /// A typed code, read forgivingly (case, spaces, dashes, O for 0, I/L for 1).
    static func normalize(_ code: String) throws -> String {
        let cleaned = code.uppercased().replacingOccurrences(of: "O", with: "0").replacingOccurrences(of: "I", with: "1")
            .replacingOccurrences(of: "L", with: "1").filter { alphabet.contains($0) }
        guard cleaned.count == 26 else { throw NotebookSyncError.badCode }
        return cleaned
    }

    static func key(_ code: String) throws -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(try normalize(code).utf8)),
                               salt: Data("Lima Notebook Sync v1".utf8), info: Data("notebook-sync".utf8), outputByteCount: 32)
    }

    static func seal(_ data: Data, _ key: SymmetricKey) throws -> Data { try ChaChaPoly.seal(data, using: key).combined }
    static func open(_ data: Data, _ key: SymmetricKey) throws -> Data { try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key) }

    // MARK: Pairing, through Lima's relay

    private var checkFile: URL { folder.appendingPathComponent("key.check") }
    private func legacyLog(_ device: String) -> URL { folder.appendingPathComponent("\(device).limasync") }
    private var lastMigration: Date?
    private(set) var migrationProblem: String?

    /// Sync no longer needs iCloud Drive or an iCloud account: only the code.
    var available: Bool { true }

    /// Whether `code` opens the iCloud Drive pairing Lima 6.4 and earlier made.
    func legacyCodeOpens(_ code: String) -> Bool {
        (try? Data(contentsOf: checkFile)).flatMap { try? Self.open($0, Self.key(code)) } == Self.checkText
    }

    static func relayCall<T: Sendable>(isolation: isolated (any Actor)? = #isolation, _ body: () async throws -> T) async throws -> T {
        do { return try await body() } catch let error as RelayError { throw NotebookSyncError.relay(error.description) }
    }

    func status() async throws -> JSONValue {
        let paired = try await pairedCode() != nil
        let settings = try await settings()
        var others = 0, reachable = true
        if paired, let code = settings.code, let credentials = try? RelayCredentials(code: code) {
            do {
                let mine = credentials.handle(settings.device)
                others = try await relay.transport.devices(credentials).filter { $0.device != mine }.count
            } catch { reachable = false }
        }
        return .object(["enabled": .bool(settings.enabled && paired), "available": .bool(true), "paired": .bool(paired), "reachable": .bool(reachable),
                        "otherMacs": .number(Double(others)), "configured": .bool(paired),
                        "migrating": .bool(settings.code != nil && !settings.relayPaired), "problem": migrationProblem.map { .string($0) } ?? .null,
                        // This Mac's log isn't on the relay yet (it just moved from iCloud Drive): send every note's state once.
                        "needsSnapshot": .bool(paired && settings.enabled && settings.generation == nil),
                        "lastPull": settings.lastPull.map { .number($0) } ?? .null])
    }

    /// Turns sync on. Without a code it starts a new sync (and returns the
    /// code for your other Macs); with one it joins the sync that code made.
    func enable(code: String?) async throws -> String {
        let chosen = try await pair(code: code)
        var settings = try await settings()
        settings.enabled = true
        try await save(settings)
        return chosen
    }

    /// Pairs this Mac with your others (the same code every kind of sync
    /// uses: RecordSync.swift) without turning the Notebook's sync on.
    /// Returns the code. A new code makes the pairing on the relay (sealed
    /// with a key from the code); a typed code joins when it opens that
    /// pairing. A Mac paired through iCloud Drive
    /// (Lima 6.4 and earlier) moves its pairing to the relay with its code.
    func pair(code: String?) async throws -> String {
        var settings = try await settings()
        let chosen: String
        if let code, !code.trimmingCharacters(in: .whitespaces).isEmpty {
            chosen = Self.format(try Self.normalize(code))
            try await join(chosen)
        } else if let saved = settings.code, settings.relayPaired {
            chosen = saved
        } else if let saved = settings.code, legacyCodeOpens(saved) {
            chosen = saved
            try await join(saved)
        } else {
            chosen = Self.newCode()
            try await start(chosen)
        }
        settings = try await self.settings()
        if settings.code != chosen {
            settings.cursors = [:]
            settings.generation = nil
            settings.logBytes = 0
        }
        settings.code = chosen
        settings.relayPaired = true
        try await save(settings)
        migrationProblem = nil
        await relay.connect(try RelayCredentials(code: chosen), device: settings.device)
        return chosen
    }

    private func start(_ code: String) async throws {
        let credentials = try RelayCredentials(code: code)
        let sealed = try Self.seal(try JSONEncoder().encode(RelayPairing(made: Note.now())), credentials.pairingKey)
        switch try await Self.relayCall({ try await relay.transport.putPairing(credentials, sealed) }) {
        case .made, .same: return
        case .other: try await join(code, mayStart: false)
        }
    }

    private func join(_ code: String, mayStart: Bool = true) async throws {
        let credentials = try RelayCredentials(code: code)
        guard let sealed = try await Self.relayCall({ try await relay.transport.pairing(credentials) }) else {
            // No pairing on the relay for this code: only a code that paired
            // Macs through iCloud Drive may make it there.
            guard mayStart, legacyCodeOpens(code) else { throw NotebookSyncError.wrongCode }
            return try await start(code)
        }
        guard let plain = try? Self.open(sealed, credentials.pairingKey), let record = try? JSONDecoder().decode(RelayPairing.self, from: plain),
              record.check == RelayPairing.check else { throw NotebookSyncError.wrongCode }
    }

    /// The pairing's code when this Mac is paired. A Mac paired through
    /// iCloud Drive moves to the relay here, at most once a minute until it
    /// can (no network).
    func pairedCode() async throws -> String? {
        try await removeLeftover()
        let settings = try await settings()
        guard let code = settings.code else { return nil }
        if settings.relayPaired {
            // Paired: keep the relay's push connection while this runtime runs.
            if await !relay.connected, let credentials = try? RelayCredentials(code: code) { await relay.connect(credentials, device: settings.device) }
            return code
        }
        guard legacyCodeOpens(code), Date().timeIntervalSince(lastMigration ?? .distantPast) > 60 else { return nil }
        lastMigration = Date()
        do {
            _ = try await pair(code: nil)
            return code
        } catch {
            migrationProblem = (error as? NotebookSyncError)?.description ?? "\(error)"
            return nil
        }
    }

    func deviceID() async throws -> String { try await settings().device }

    func credentials() async throws -> RelayCredentials? {
        guard let code = try await pairedCode() else { return nil }
        return try RelayCredentials(code: code)
    }

    func disable() async throws {
        var settings = try await settings()
        settings.enabled = false
        try await save(settings)
    }

    /// Turns sync off and removes this Mac's logs (on the relay, and any
    /// left in iCloud Drive) and the code from this Mac.
    func forgetThisMac() async throws {
        let old = try await settings()
        // The code goes first, so nothing reconnects in the meantime.
        var settings = NotebookSyncSettings(enabled: false, device: old.device, code: nil, cursors: [:], lastPull: nil)
        settings.leftover = old.relayPaired ? old.code : nil
        try await save(settings)
        await relay.disconnect()
        try? FileManager.default.removeItem(at: legacyLog(old.device))
        try await removeLeftover(now: true)
    }

    private var lastLeftoverTry: Date?

    /// Removes this Mac's copy from a pairing it turned off, once Lima's
    /// server can be reached (tried at most once a minute, unless `now`).
    func removeLeftover(now: Bool = false) async throws {
        var settings = try await settings()
        guard let code = settings.leftover, now || Date().timeIntervalSince(lastLeftoverTry ?? .distantPast) > 60 else { return }
        lastLeftoverTry = Date()
        guard let credentials = try? RelayCredentials(code: code) else {
            settings.leftover = nil
            return try await save(settings)
        }
        do {
            try await relay.transport.forget(credentials, device: credentials.handle(settings.device))
        } catch RelayError.notFound {
            // The pairing is gone there already: nothing of this Mac is left.
        } catch {
            return
        }
        settings = try await self.settings()
        guard settings.leftover == code else { return }
        settings.leftover = nil
        try await save(settings)
    }

    func code() async throws -> String? { try await settings().code }

    /// Whether a pairing this Mac turned off still has its copy on the server.
    func hasLeftover() async throws -> Bool { try await settings().leftover != nil }

    private func activeKey() async throws -> (NotebookSyncSettings, SymmetricKey, RelayCredentials) {
        guard try await settings().enabled, let code = try await pairedCode() else { throw NotebookSyncError.off }
        return (try await settings(), try Self.key(code), try RelayCredentials(code: code))
    }

    // MARK: Logs

    /// A log's header: the magic and a generation, which changes when the
    /// log is compacted so readers start it again.
    static func header(generation: String) -> Data { magic + Data(generation.utf8.prefix(36)) + Data(repeating: 0x20, count: 36 - min(36, generation.utf8.count)) }
    static let headerSize = 8 + 36

    static func frame(_ sealed: Data) -> Data {
        var length = UInt32(sealed.count).bigEndian
        return Data(bytes: &length, count: 4) + sealed
    }

    /// Complete records from `offset` on (a log iCloud is still syncing may
    /// end part-way through one), and where the next one starts.
    static func records(in data: Data, from offset: Int) -> (records: [Data], next: Int) {
        unframe(data, from: max(offset, headerSize))
    }

    /// Length-prefixed records from `position` on, without a header (the
    /// relay's batches), and where the next one starts.
    static func unframe(_ data: Data, from start: Int = 0) -> (records: [Data], next: Int) {
        var position = start, out: [Data] = []
        while position + 4 <= data.count {
            let length = data[data.startIndex + position..<data.startIndex + position + 4].reduce(0) { $0 << 8 | Int($1) }
            guard length > 0, length <= recordLimit * 2, position + 4 + length <= data.count else { break }
            out.append(data[data.startIndex + position + 4..<data.startIndex + position + 4 + length])
            position += 4 + length
        }
        return (out, position)
    }

    private func sealFrames(_ records: [SyncRecord], device: String, key: SymmetricKey) throws -> [Data] {
        try records.map { record in
            var record = record
            record.d = device
            return Self.frame(try Self.seal(try JSONEncoder().encode(record), key))
        }
    }

    /// Adds sealed records to this Mac's log on the relay.
    func push(_ records: [SyncRecord]) async throws {
        guard !records.isEmpty else { return }
        let (settings, key, credentials) = try await activeKey()
        try await write(try sealFrames(records, device: settings.device, key: key), credentials: credentials, replace: false)
    }

    /// Rewrites this Mac's log as one record per note (its whole state), under
    /// a new generation, when it has grown.
    func compact(_ records: [SyncRecord]) async throws {
        let (settings, key, credentials) = try await activeKey()
        try await write(try sealFrames(records, device: settings.device, key: key), credentials: credentials, replace: true)
    }

    private func write(_ frames: [Data], credentials: RelayCredentials, replace: Bool) async throws {
        var settings = try await settings()
        if replace || settings.generation == nil {
            settings.generation = UUID().uuidString
            settings.logBytes = 0
        }
        let generation = settings.generation!
        let sent = try await Self.relayCall {
            try await relay.appendFrames(credentials, channel: "notebook", device: settings.device, generation: generation, frames: frames)
        }
        settings.logBytes += sent
        try await save(settings)
    }

    func logSize() async throws -> Int { try await settings().logBytes }

    /// What the other Macs wrote since the last pull (on the relay, and in
    /// iCloud Drive from Macs that haven't moved yet). Nothing advances
    /// until `acknowledge`, so records the browser couldn't merge come again.
    func pull() async throws -> (records: [SyncRecord], cursors: [String: String]) {
        let (settings, key, credentials) = try await activeKey()
        var records: [SyncRecord] = [], cursors = settings.cursors
        let mine = credentials.handle(settings.device)
        let streams = try await Self.relayCall { try await relay.readAll(credentials, channel: "notebook", cursors: settings.cursors) }
        for stream in streams where stream.device != mine {
            for item in Self.unframe(stream.frames).records {
                // A record sealed with another key (an old sync) is skipped, not fatal.
                guard let plain = try? Self.open(item, key), let record = try? JSONDecoder().decode(SyncRecord.self, from: plain) else { continue }
                records.append(record)
            }
            cursors[stream.device] = "\(stream.generation):\(stream.next)"
        }
        // Asking the relay which Macs moved is one more round trip: only when
        // a Mac's old iCloud Drive log is there to read.
        let legacy = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).contains { $0.hasSuffix(".limasync") }
        let moved = legacy ? Set((try? await relay.transport.devices(credentials))?.map(\.device) ?? []) : []
        records += legacyPull(settings: settings, key: key, moved: moved, credentials: credentials, cursors: &cursors)
        return (records, cursors)
    }

    /// Logs Macs still on iCloud Drive wrote (Lima 6.4 and earlier). A Mac
    /// that has moved to the relay is read there instead. Once every other
    /// Mac has moved, this Mac's own old logs are removed.
    private func legacyPull(settings: NotebookSyncSettings, key: SymmetricKey, moved: Set<String>, credentials: RelayCredentials,
                            cursors: inout [String: String]) -> [SyncRecord] {
        recoverOnce()
        var records: [SyncRecord] = []
        var waiting = 0
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] {
            if name.hasPrefix("."), name.hasSuffix(".limasync.icloud") {
                Self.requestDownload(folder.appendingPathComponent(name))
                continue
            }
            guard name.hasSuffix(".limasync") else { continue }
            let device = String(name.dropLast(".limasync".count))
            guard device != settings.device, !moved.contains(credentials.handle(device)) else { continue }
            waiting += 1
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)), data.count >= Self.headerSize, data.prefix(8) == Self.magic else { continue }
            let generation = String(decoding: data[data.startIndex + 8..<data.startIndex + Self.headerSize], as: UTF8.self).trimmingCharacters(in: .whitespaces)
            let parts = (settings.cursors[device] ?? "").split(separator: ":")
            let offset = parts.count == 2 && String(parts[0]) == generation ? Int(parts[1]) ?? 0 : 0
            let (sealed, next) = Self.records(in: data, from: offset)
            for item in sealed {
                guard let plain = try? Self.open(item, key), let record = try? JSONDecoder().decode(SyncRecord.self, from: plain) else { continue }
                records.append(record)
            }
            cursors[device] = "\(generation):\(next)"
        }
        if waiting == 0 { Self.retireLegacy(folder: folder, device: settings.device) }
        return records
    }

    /// Removes this Mac's iCloud Drive logs once no Mac reads them, and the
    /// folder's key check once no log is left.
    static func retireLegacy(folder: URL, device: String) {
        let fm = FileManager.default
        for suffix in [".limasync", ".limarecords"] { try? fm.removeItem(at: folder.appendingPathComponent("\(device)\(suffix)")) }
        let left = ((try? fm.contentsOfDirectory(atPath: folder.path)) ?? []).filter { $0.contains(".limasync") || $0.contains(".limarecords") }
        if left.isEmpty, fm.fileExists(atPath: folder.appendingPathComponent("key.check").path) {
            try? fm.removeItem(at: folder.appendingPathComponent("key.check"))
            try? fm.removeItem(at: folder)
        }
    }

    func acknowledge(_ cursors: [String: String]) async throws {
        var settings = try await settings()
        let mine = settings.code.flatMap { try? RelayCredentials(code: $0) }?.handle(settings.device)
        for (device, cursor) in cursors where device != settings.device && device != mine { settings.cursors[device] = cursor }
        settings.lastPull = Note.now()
        try await save(settings)
    }

    static func requestDownload(_ placeholder: URL) {
        // `brctl download` asks iCloud for an evicted file without an
        // entitlement; startDownloadingUbiquitousItem needs one.
        let name = String(placeholder.lastPathComponent.dropFirst().dropLast(".icloud".count))
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/brctl")
        process.arguments = ["download", placeholder.deletingLastPathComponent().appendingPathComponent(name).path]
        try? process.run()
    }

    // MARK: Export and import

    /// A file holding every note's state, sealed with a code, for moving a
    /// Notebook by hand (AirDrop, a USB disk) instead of iCloud.
    static func export(_ records: [SyncRecord], code: String, to file: URL) throws {
        let key = try key(code)
        var data = header(generation: "export-\(UUID().uuidString.prefix(8))")
        for record in records { data += frame(try seal(try JSONEncoder().encode(record), key)) }
        try data.write(to: file, options: .atomic)
    }

    static func importFile(_ file: URL, code: String) throws -> [SyncRecord] {
        let key = try key(code)
        let data = try Data(contentsOf: file)
        guard data.prefix(8) == magic else { throw BridgeError(.badRequest, "That isn't a Lima Notebook export.") }
        let sealed = records(in: data, from: 0).records
        var out: [SyncRecord] = []
        for item in sealed {
            guard let plain = try? open(item, key) else { throw NotebookSyncError.wrongCode }
            out.append(try JSONDecoder().decode(SyncRecord.self, from: plain))
        }
        return out
    }
}

extension Runtime {
    func registerNotebookSync() {
        let sync = notebookSync
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, in Lima.") }
        }
        @Sendable func syncError<T>(_ body: () async throws -> T) async throws -> T {
            do { return try await body() } catch let error as NotebookSyncError { throw BridgeError(.badRequest, error.description) }
        }
        @Sendable func records(_ params: JSONValue?) throws -> [SyncRecord] {
            try (params?["records"]?.arrayValue ?? []).map { item in
                guard let note = item["n"]?.stringValue, let update = item["u"]?.stringValue else { throw BridgeError(.badRequest, "A record needs n and u.") }
                return SyncRecord(n: note, u: update, t: item["t"]?.stringValue.map { String($0.prefix(300)) },
                                  s: item["s"]?.boolValue == true ? true : nil, a: Note.now(), d: "")
            }
        }
        @Sendable func encode(_ records: [SyncRecord]) -> JSONValue {
            .array(records.map { .object(["n": .string($0.n), "u": .string($0.u), "t": $0.t.map { .string($0) } ?? .null, "s": .bool($0.s == true),
                                          "a": .number($0.a), "d": .string($0.d)]) })
        }

        // The journal: locked notes keep none (their text never leaves the lock).
        register("notes.crdt.get") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard await !self.notes.isSecured(id) else { return .null }
            return try await sync.journal(id).map { try JSONValue.from($0) } ?? .null
        }
        register("notes.crdt.append") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard await !self.notes.isSecured(id) else { throw BridgeError(.badRequest, "Locked notes keep no edit history.") }
            let count = try await syncError { try await sync.append(id, update: try params.string("update"), pending: params.bool("pending", default: false),
                                                                     revision: params?["revision"]?.intValue) }
            return .object(["count": .number(Double(count))])
        }
        register("notes.crdt.discard") { params, context in
            try userOnly(context)
            try await sync.discardPending(try params.string("id"))
            return .null
        }
        register("notes.crdt.commit") { params, context in
            try userOnly(context)
            let updates = (params?["updates"]?.arrayValue ?? []).compactMap(\.stringValue)
            try await sync.commit(try params.string("id"), updates: updates, revision: params?["revision"]?.intValue)
            return .null
        }
        register("notes.crdt.replace") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            guard await !self.notes.isSecured(id) else { throw BridgeError(.badRequest, "Locked notes keep no edit history.") }
            try await syncError { try await sync.replace(id, state: try params.string("state"), pushed: params.optionalString("pushed"),
                                                         revision: params?["revision"]?.intValue) }
            return .null
        }

        // Sync. Every method is the browser's alone: connected apps never see it.
        register("notes.sync.status") { params, context in
            try userOnly(context)
            return try await sync.status()
        }
        register("notes.sync.enable") { params, context in
            try userOnly(context)
            let code = try await syncError { try await sync.enable(code: params.optionalString("code")) }
            return .object(["code": .string(code)])
        }
        register("notes.sync.disable") { params, context in
            try userOnly(context)
            if params.bool("forget", default: false) { try await sync.forgetThisMac() } else { try await sync.disable() }
            return .null
        }
        register("notes.sync.code") { params, context in
            try userOnly(context)
            return try await sync.code().map { .string($0) } ?? .null
        }
        register("notes.sync.push") { params, context in
            try userOnly(context)
            try await syncError { try await sync.push(try records(params)) }
            return .object(["logBytes": .number(Double(try await sync.logSize()))])
        }
        register("notes.sync.compact") { params, context in
            try userOnly(context)
            try await syncError { try await sync.compact(try records(params)) }
            return .null
        }
        register("notes.sync.pull") { params, context in
            try userOnly(context)
            let (found, cursors) = try await syncError { try await sync.pull() }
            return .object(["records": encode(found), "cursors": .object(cursors.mapValues { .string($0) })])
        }
        register("notes.sync.ack") { params, context in
            try userOnly(context)
            var cursors: [String: String] = [:]
            if case .object(let object)? = params?["cursors"] { for (key, value) in object { if let text = value.stringValue { cursors[key] = text } } }
            try await sync.acknowledge(cursors)
            return .null
        }
        register("notes.sync.export") { params, context in
            try userOnly(context)
            let path = try params.string("path")
            let saved = try await sync.code()
            let code = params.optionalString("code") ?? saved ?? NotebookSync.newCode()
            try await syncError { try NotebookSync.export(try records(params), code: code, to: URL(fileURLWithPath: path)) }
            return .object(["path": .string(path), "code": .string(code)])
        }
        register("notes.sync.import") { params, context in
            try userOnly(context)
            let found = try await syncError { try NotebookSync.importFile(URL(fileURLWithPath: try params.string("path")), code: try params.string("code")) }
            return .object(["records": encode(found)])
        }
        // A note another Mac made, under its own id, so both Macs agree on it.
        register("notes.sync.adopt") { [unowned self] params, context in
            try userOnly(context)
            let id = try params.string("id")
            if let existing = try? await self.notes.get(id) { return try JSONValue.from(existing) }
            return try JSONValue.from(try await self.notes.create(id: id, title: params.optionalString("title") ?? "", kind: .classic,
                                                                    markdown: params.optionalString("markdown") ?? ""))
        }
    }
}
