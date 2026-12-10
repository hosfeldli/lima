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
// Sync (off by default; Settings → Data) writes the same updates, sealed with
// a key only your Macs know, to a folder in iCloud Drive: one append-only log
// per Mac (`<device>.limasync`), so two Macs never write the same file. Each
// Mac reads the others' logs when the Notebook opens; Yjs merges them. Apple
// sees only sealed bytes. It needs no iCloud entitlement or provisioning
// profile: iCloud Drive syncs the folder like any other file in it.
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
    /// How far each other Mac's log has been read: device → generation:offset.
    var cursors: [String: String] = [:]
    var lastPull: Double?
}

enum NotebookSyncError: Error, CustomStringConvertible {
    case off, noFolder, needsCode, wrongCode, badCode, tooLarge
    var description: String {
        switch self {
        case .off: "Notebook sync is off."
        case .noFolder: "iCloud Drive isn't on for this Mac. Turn it on in System Settings → Apple Account → iCloud → iCloud Drive."
        case .needsCode: "Your Notebook already syncs from another Mac. Enter the code shown in Settings → Data on that Mac."
        case .wrongCode: "That code doesn't match the one your other Mac uses."
        case .badCode: "That isn't a sync code. It has 26 letters and numbers."
        case .tooLarge: "That change is too large to sync."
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

    init(store: EncryptedStore, folder: URL, journal: URL? = nil) {
        self.store = store
        self.folder = folder
        self.journalFolder = journal ?? folder.appendingPathComponent(".lima-journal", isDirectory: true)
    }

    private func recoverOnce() {
        guard !recovered else { return }
        recovered = true
        JournaledFile.recover(journal: journalFolder)
    }

    /// The folder in iCloud Drive, or LIMA_SYNC_DIR for tests.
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

    private var checkFile: URL { folder.appendingPathComponent("key.check") }
    private func log(_ device: String) -> URL { folder.appendingPathComponent("\(device).limasync") }

    /// iCloud Drive is on when its folder exists.
    var available: Bool { FileManager.default.fileExists(atPath: folder.deletingLastPathComponent().path) }

    func status() async throws -> JSONValue {
        let settings = try await settings()
        let others = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [])
            .filter { $0.hasSuffix(".limasync") && !$0.hasPrefix(settings.device) && !$0.hasPrefix(".") }
        return .object(["enabled": .bool(settings.enabled), "available": .bool(available), "folder": .string(folder.path),
                        "otherMacs": .number(Double(others.count)), "configured": .bool(FileManager.default.fileExists(atPath: checkFile.path)),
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

    /// Pairs this Mac with your others (the same code and key check every
    /// kind of sync uses: RecordSync.swift) without turning the Notebook's
    /// sync on. Returns the code.
    func pair(code: String?) async throws -> String {
        guard available else { throw NotebookSyncError.noFolder }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var settings = try await settings()
        let chosen: String
        if let code, !code.trimmingCharacters(in: .whitespaces).isEmpty {
            chosen = Self.format(try Self.normalize(code))
            let key = try Self.key(chosen)
            if let check = try? Data(contentsOf: checkFile) {
                guard (try? Self.open(check, key)) == Self.checkText else { throw NotebookSyncError.wrongCode }
            } else {
                try Self.seal(Self.checkText, key).write(to: checkFile, options: .atomic)
            }
        } else if let saved = settings.code, (try? Data(contentsOf: checkFile)).flatMap({ try? Self.open($0, Self.key(saved)) }) == Self.checkText {
            chosen = saved
        } else {
            guard !FileManager.default.fileExists(atPath: checkFile.path) else { throw NotebookSyncError.needsCode }
            chosen = Self.newCode()
            try Self.seal(Self.checkText, try Self.key(chosen)).write(to: checkFile, options: .atomic)
        }
        settings.code = chosen
        try await save(settings)
        return chosen
    }

    /// The pairing's code when this Mac is paired (its key check still opens).
    func pairedCode() async throws -> String? {
        guard let code = try await settings().code,
              (try? Data(contentsOf: checkFile)).flatMap({ try? Self.open($0, Self.key(code)) }) == Self.checkText else { return nil }
        return code
    }

    func deviceID() async throws -> String { try await settings().device }

    func disable() async throws {
        var settings = try await settings()
        settings.enabled = false
        try await save(settings)
    }

    /// Turns sync off and removes this Mac's log and the code from this Mac.
    func forgetThisMac() async throws {
        var settings = try await settings()
        try? FileManager.default.removeItem(at: log(settings.device))
        settings = NotebookSyncSettings(enabled: false, device: settings.device, code: nil, cursors: [:], lastPull: nil)
        try await save(settings)
    }

    func code() async throws -> String? { try await settings().code }

    private func activeKey() async throws -> (NotebookSyncSettings, SymmetricKey) {
        let settings = try await settings()
        guard settings.enabled, let code = settings.code else { throw NotebookSyncError.off }
        return (settings, try Self.key(code))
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
        var position = max(offset, headerSize), out: [Data] = []
        while position + 4 <= data.count {
            let length = data[data.startIndex + position..<data.startIndex + position + 4].reduce(0) { $0 << 8 | Int($1) }
            guard length > 0, length <= recordLimit * 2, position + 4 + length <= data.count else { break }
            out.append(data[data.startIndex + position + 4..<data.startIndex + position + 4 + length])
            position += 4 + length
        }
        return (out, position)
    }

    /// Adds sealed records to this Mac's log.
    func push(_ records: [SyncRecord]) async throws {
        guard !records.isEmpty else { return }
        let (settings, key) = try await activeKey()
        let file = log(settings.device)
        recoverOnce()
        if !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JournaledFile.write(Self.header(generation: UUID().uuidString), to: file, journal: journalFolder)
        }
        var data = Data()
        for var record in records {
            record.d = settings.device
            data += Self.frame(try Self.seal(try JSONEncoder().encode(record), key))
        }
        try JournaledFile.append(data, to: file, journal: journalFolder)
    }

    /// Rewrites this Mac's log as one record per note (its whole state), under
    /// a new generation, when it has grown.
    func compact(_ records: [SyncRecord]) async throws {
        let (settings, key) = try await activeKey()
        var data = Self.header(generation: UUID().uuidString)
        for var record in records {
            record.d = settings.device
            data += Self.frame(try Self.seal(try JSONEncoder().encode(record), key))
        }
        recoverOnce()
        try JournaledFile.write(data, to: log(settings.device), journal: journalFolder)
    }

    func logSize() async throws -> Int {
        let settings = try await settings()
        return ((try? FileManager.default.attributesOfItem(atPath: log(settings.device).path))?[.size] as? Int) ?? 0
    }

    /// What the other Macs wrote since the last pull. Nothing advances until
    /// `acknowledge`, so records the browser couldn't merge come again.
    func pull() async throws -> (records: [SyncRecord], cursors: [String: String]) {
        let (settings, key) = try await activeKey()
        recoverOnce()
        var records: [SyncRecord] = [], cursors = settings.cursors
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names {
            // A log iCloud hasn't downloaded yet is a placeholder (".x.limasync.icloud"): ask for it.
            if name.hasPrefix("."), name.hasSuffix(".limasync.icloud") {
                Self.requestDownload(folder.appendingPathComponent(name))
                continue
            }
            guard name.hasSuffix(".limasync") else { continue }
            let device = String(name.dropLast(".limasync".count))
            guard device != settings.device, let data = try? Data(contentsOf: folder.appendingPathComponent(name)),
                  data.count >= Self.headerSize, data.prefix(8) == Self.magic else { continue }
            let generation = String(decoding: data[data.startIndex + 8..<data.startIndex + Self.headerSize], as: UTF8.self)
                .trimmingCharacters(in: .whitespaces)
            let parts = (settings.cursors[device] ?? "").split(separator: ":")
            let offset = parts.count == 2 && String(parts[0]) == generation ? Int(parts[1]) ?? 0 : 0
            let (sealed, next) = Self.records(in: data, from: offset)
            for item in sealed {
                // A record sealed with another key (an old sync) is skipped, not fatal.
                guard let plain = try? Self.open(item, key), let record = try? JSONDecoder().decode(SyncRecord.self, from: plain) else { continue }
                records.append(record)
            }
            cursors[device] = "\(generation):\(next)"
        }
        return (records, cursors)
    }

    func acknowledge(_ cursors: [String: String]) async throws {
        var settings = try await settings()
        for (device, cursor) in cursors where device != settings.device { settings.cursors[device] = cursor }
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
                return SyncRecord(n: note, u: update, t: item["t"]?.stringValue.map { String($0.prefix(300)) }, a: Note.now(), d: "")
            }
        }
        @Sendable func encode(_ records: [SyncRecord]) -> JSONValue {
            .array(records.map { .object(["n": .string($0.n), "u": .string($0.u), "t": $0.t.map { .string($0) } ?? .null, "a": .number($0.a), "d": .string($0.d)]) })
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
