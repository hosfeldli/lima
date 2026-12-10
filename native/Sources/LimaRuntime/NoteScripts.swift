import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol

/// Note scripts (```lima-script blocks; browser/overlay/lima/ui/note-scripts.sys.mjs).
///
/// The runtime keeps two things on this Mac only, in the encrypted store,
/// never synced, shared or exported with a note:
/// - each note's script record: the fingerprint (SHA-256) of the scripts you
///   let run, the permissions you granted them, and whether you paused them;
/// - your script library: scripts you saved to insert again, some of them
///   "global" (their functions work in every note's tables).
///
/// A script runs only while the note's scripts read exactly as they did when
/// you approved them. So a note that arrives from anywhere else (sharing,
/// sync, an app over MCP, an import) has no record here and its scripts wait
/// for you, and a script someone else changes pauses again. Only Lima's own
/// pages (origin `.browser`) can read or change any of this: an app over MCP
/// can write a script into a note, never approve or grant it.
struct NoteScriptRecord: Codable, Equatable, Sendable {
    var noteID: String
    /// SHA-256 (hex) of the scripts you approved, joined as
    /// `NoteScripts.text` joins them.
    var approved: String?
    var grants: [String]
    var paused: Bool
    var updatedAt: Double
}

struct ScriptLibraryEntry: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var source: String
    /// "note" (insert it into a note) or "global" (its functions work in
    /// every note's tables, too).
    var scope: String
    var createdAt: Double
    var updatedAt: Double
}

enum NoteScripts {
    static let language = "lima-script"
    static let recordsCollection = "noteScripts.v1"
    static let libraryCollection = "scriptLibrary.v1"
    static let fixedPermissions: Set<String> = ["tables.read", "tables.write", "clipboard.write"]
    static let maxSource = 100_000

    /// The note's script blocks in order, read as note-scripts.sys.mjs
    /// `scriptBlocks` reads them (and note-format.sys.mjs fences).
    static func blocks(_ markdown: String) -> [(line: Int, source: String)] {
        let lines = markdown.components(separatedBy: "\n").map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
        var out: [(Int, String)] = []
        var i = 0
        func opens(_ text: String) -> Bool { text.drop(while: { $0 == " " || $0 == "\t" }).hasPrefix("```") }
        func closes(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespaces) == "```" }
        while i < lines.count {
            guard opens(lines[i]) else { i += 1; continue }
            let kind = String(lines[i].trimmingCharacters(in: .whitespaces).dropFirst(3)).trimmingCharacters(in: .whitespaces).lowercased()
            let start = i
            var code: [String] = []
            i += 1
            while i < lines.count, !closes(lines[i]) { code.append(lines[i]); i += 1 }
            if i >= lines.count { break }
            if kind == language { out.append((start, code.joined(separator: "\n"))) }
            i += 1
        }
        return out
    }

    static func text(_ sources: [String]) -> String { sources.joined(separator: "\n\u{0}\n") }

    /// The fingerprint an approval keeps, or nil for a note without scripts.
    static func hash(_ markdown: String) -> String? {
        let sources = blocks(markdown).map(\.source)
        guard !sources.isEmpty else { return nil }
        return SHA256.hash(data: Data(text(sources).utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// A permission id: tables.read, tables.write, clipboard.write or fetch:<host>.
    static func isPermission(_ id: String) -> Bool {
        if fixedPermissions.contains(id) { return true }
        guard id.hasPrefix("fetch:") else { return false }
        let host = String(id.dropFirst(6))
        return host.count <= 260 && host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$"#, options: .regularExpression) != nil
    }

    static func cleanGrants(_ grants: [String]) -> [String] {
        Array(Set(grants.filter(isPermission))).sorted().prefix(50).map { $0 }
    }

    /// Whether the note's scripts may run on this Mac: "none", "approved",
    /// "paused" or "review".
    static func status(markdown: String, record: NoteScriptRecord?) -> String {
        guard let hash = hash(markdown) else { return "none" }
        if record?.paused == true { return "paused" }
        return record?.approved == hash ? "approved" : "review"
    }

    static func sanitized(_ entry: ScriptLibraryEntry) throws -> ScriptLibraryEntry {
        var entry = entry
        entry.name = String(entry.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !entry.name.isEmpty else { throw BridgeError(.badRequest, "Give the script a name.") }
        guard !entry.source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw BridgeError(.badRequest, "The script is empty.") }
        guard entry.source.count <= maxSource else { throw BridgeError(.badRequest, "The script is longer than 100,000 characters.") }
        guard entry.id.range(of: #"^[A-Za-z0-9-]{1,64}$"#, options: .regularExpression) != nil else { throw BridgeError(.badRequest, "That script id isn't valid.") }
        entry.scope = entry.scope == "global" ? "global" : "note"
        return entry
    }
}

extension Runtime {
    func noteScriptRecord(_ id: String) async -> NoteScriptRecord? {
        try? await store.get(NoteScriptRecord.self, collection: NoteScripts.recordsCollection, id: id)
    }

    /// For the MCP notes tools: whether a note's scripts are waiting for the
    /// person (what an app wrote into a note always is).
    func noteScriptStatus(_ note: Note) async -> String {
        NoteScripts.status(markdown: note.markdown, record: await noteScriptRecord(note.id))
    }

    func scriptLibrary() async -> [ScriptLibraryEntry] {
        ((try? await store.all(ScriptLibraryEntry.self, collection: NoteScripts.libraryCollection)) ?? []).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    func updateNoteScriptRecord(_ id: String, _ change: @Sendable (inout NoteScriptRecord) -> Void) async throws -> NoteScriptRecord {
        var record = await noteScriptRecord(id) ?? NoteScriptRecord(noteID: id, approved: nil, grants: [], paused: false, updatedAt: 0)
        change(&record)
        record.updatedAt = Date().timeIntervalSince1970 * 1000
        try await store.put(record, collection: NoteScripts.recordsCollection, id: id)
        broadcast("notes.scripts.changed", .object(["id": .string(id)]))
        return record
    }

    func registerNoteScripts() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can allow a note's scripts, in Lima.") }
        }
        @Sendable func noteID(_ params: JSONValue?) throws -> String {
            let id = try params.string("id")
            guard !id.isEmpty, id.count <= 128 else { throw BridgeError(.badRequest, "That note id isn't valid.") }
            return id
        }
        @Sendable func reply(_ record: NoteScriptRecord?) -> JSONValue {
            .object(["approved": record?.approved.map { .string($0) } ?? .null,
                     "grants": .array((record?.grants ?? []).map { .string($0) }),
                     "paused": .bool(record?.paused ?? false)])
        }

        register("notes.scripts.state") { [unowned self] params, context in
            try userOnly(context)
            let id = try noteID(params)
            var answer = reply(await self.noteScriptRecord(id))
            if case .object(var fields) = answer, let note = try? await self.notes.get(id) {
                fields["status"] = .string(NoteScripts.status(markdown: note.markdown, record: await self.noteScriptRecord(id)))
                answer = .object(fields)
            }
            return answer
        }
        // You let the scripts as they read now run, with these permissions.
        register("notes.scripts.approve") { [unowned self] params, context in
            try userOnly(context)
            let id = try noteID(params)
            let hash = try params.string("hash")
            guard hash.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil else { throw BridgeError(.badRequest, "That isn't a script fingerprint.") }
            let grants = NoteScripts.cleanGrants((params?["grants"]?.arrayValue ?? []).compactMap(\.stringValue))
            return reply(try await self.updateNoteScriptRecord(id) { record in
                record.approved = hash
                record.grants = grants
                record.paused = false
            })
        }
        // Grants changed from the sheet that asks, or revoked.
        register("notes.scripts.grant") { [unowned self] params, context in
            try userOnly(context)
            let id = try noteID(params)
            let grants = NoteScripts.cleanGrants((params?["grants"]?.arrayValue ?? []).compactMap(\.stringValue))
            return reply(try await self.updateNoteScriptRecord(id) { $0.grants = grants })
        }
        register("notes.scripts.pause") { [unowned self] params, context in
            try userOnly(context)
            let id = try noteID(params)
            let paused = params?["paused"]?.boolValue ?? true
            return reply(try await self.updateNoteScriptRecord(id) { $0.paused = paused })
        }
        // Forget everything about a note's scripts: they wait for review again.
        register("notes.scripts.forget") { [unowned self] params, context in
            try userOnly(context)
            let id = try noteID(params)
            try await self.store.delete(collection: NoteScripts.recordsCollection, id: id)
            self.broadcast("notes.scripts.changed", .object(["id": .string(id)]))
            return .null
        }
        // Settings: notes whose scripts have permissions or approvals here.
        register("notes.scripts.list") { [unowned self] _, context in
            try userOnly(context)
            let records = (try? await self.store.all(NoteScriptRecord.self, collection: NoteScripts.recordsCollection)) ?? []
            var rows: [JSONValue] = []
            for record in records {
                guard let note = try? await self.notes.get(record.noteID), note.trashedAt == nil else { continue }
                rows.append(.object(["id": .string(record.noteID), "title": .string(note.title), "grants": .array(record.grants.map { .string($0) }),
                                     "paused": .bool(record.paused), "status": .string(NoteScripts.status(markdown: note.markdown, record: record))]))
            }
            return .array(rows)
        }

        register("notes.scripts.library.list") { [unowned self] _, context in
            try userOnly(context)
            return try JSONValue.from(await self.scriptLibrary())
        }
        register("notes.scripts.library.save") { [unowned self] params, context in
            try userOnly(context)
            guard let raw = params?["entry"]?.objectValue else { throw BridgeError(.badRequest, "entry is required") }
            let now = Date().timeIntervalSince1970 * 1000
            let id = raw["id"]?.stringValue ?? UUID().uuidString.lowercased()
            let existing = try? await self.store.get(ScriptLibraryEntry.self, collection: NoteScripts.libraryCollection, id: id)
            let entry = try NoteScripts.sanitized(ScriptLibraryEntry(
                id: id, name: raw["name"]?.stringValue ?? existing?.name ?? "", source: raw["source"]?.stringValue ?? existing?.source ?? "",
                scope: raw["scope"]?.stringValue ?? existing?.scope ?? "note", createdAt: existing?.createdAt ?? now, updatedAt: now))
            try await self.store.put(entry, collection: NoteScripts.libraryCollection, id: entry.id)
            self.broadcast("notes.scripts.library", .object([:]))
            return try JSONValue.from(entry)
        }
        register("notes.scripts.library.delete") { [unowned self] params, context in
            try userOnly(context)
            try await self.store.delete(collection: NoteScripts.libraryCollection, id: try params.string("id"))
            self.broadcast("notes.scripts.library", .object([:]))
            return .null
        }
    }
}
