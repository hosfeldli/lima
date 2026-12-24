import CryptoKit
import Foundation
import LimaProtocol
import LimaRelay
import Testing
@testable import Lima

/// The Notebook and the Cookbook between the phone and your Macs, through a relay
/// in memory: a Mac played by writing its records log exactly as RecordSync
/// writes it, and a second device running the phone's own Notebook sync (the
/// merge is note-crdt either way). phone/scripts/notebook_sync_e2e.py checks the
/// same against a real packaged Lima.
@MainActor
struct NotebookCookbookSyncTests {
    static let code = SyncTests.code

    /// A device: its pairing, Notebook, Cookbook and both syncs, in its own folder.
    @MainActor
    struct Device {
        let sync: PhoneSync
        let notebook: NotebookStore
        let cookbook: CookbookStore
        let notes: PhoneNotebookSync
        let records: PhoneRecordSync

        init(_ relay: MemoryRelay) throws {
            let folder = try SyncTests.folder()
            sync = PhoneSync(root: folder.appendingPathComponent("Sync"), transport: relay)
            notebook = NotebookStore(root: folder.appendingPathComponent("Notebook"))
            cookbook = CookbookStore(root: folder.appendingPathComponent("Cookbook"))
            notes = PhoneNotebookSync(file: folder.appendingPathComponent("Sync/notebook.json"), sync: sync, store: notebook)
            records = PhoneRecordSync(file: folder.appendingPathComponent("Sync/records.json"), sync: sync, cookbook: cookbook)
        }

        func pair() async throws {
            try await sync.pair(NotebookCookbookSyncTests.code)
            sync.stopListening()
        }
    }

    /// The Mac's side of the records channel, written as RecordSync writes it.
    struct Mac {
        let relay: MemoryRelay
        let credentials = try! RelayCredentials(code: "7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a")
        let key = try! RelaySyncKeys.records("7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a")
        let device = "MAC-UUID-1"

        func write(_ records: [RecordItem], generation: String = "g1") async throws {
            let frames = try records.map { RelayFrames.frame(try RelaySyncKeys.seal(try JSONEncoder().encode($0), key)) }
            _ = try await relay.appendFrames(credentials, channel: "records", device: device, generation: generation, frames: frames)
        }

        /// What every other device wrote, opened with the records key.
        func read() async throws -> [RecordItem] {
            try await relay.readAll(credentials, channel: "records", cursors: [:]).filter { $0.device != credentials.handle(device) }.flatMap { stream in
                RelayFrames.unframe(stream.frames).records.compactMap { box in
                    (try? RelaySyncKeys.open(box, key)).flatMap { try? JSONDecoder().decode(RecordItem.self, from: $0) }
                }
            }
        }
    }

    static func recipe(_ id: String, _ title: String, at: Double = 1_800_000_000_000) -> JSON {
        ["id": .string(id), "title": .string(title), "chapter": "", "note": "", "savedAt": .number(at), "updatedAt": .number(at), "state": [:],
         "recipe": ["title": .string(title), "ingredients": [["text": "1 l stock"]], "steps": [["text": "Simmer for 10 minutes."]]]]
    }

    static func macRecord(kinds: [String]) -> RecordItem {
        RecordItem(k: "macs", i: "MAC-UUID-1", v: .object(["name": .string("Studio"), "containers": .array([]), "kinds": .array(kinds.map(JSONValue.string)),
                                                          "version": .string("6.5.12")]), t: 1, d: "MAC-UUID-1")
    }

    @Test func recipesSyncBothWaysAndADeletedOneStaysDeleted() async throws {
        let (relay, _) = try await SyncTests.macPaired()
        let mac = Mac(relay: relay)
        let soup = try JSONValue.from(Self.recipe("mac-soup", "Mac Soup"))
        try await mac.write([Self.macRecord(kinds: ["cookbook", "notebook"]),
                             RecordItem(k: "cookbook", i: "mac-soup", v: soup, t: 10, d: mac.device),
                             RecordItem(k: "containerTabs", i: "c:work", v: .object(["items": .array([])]), t: 10, d: mac.device, l: true)])
        let phone = try Device(relay)
        try phone.cookbook.put(Self.recipe("phone-bread", "Phone Bread"))
        try await phone.pair()

        // The Mac's recipe arrives exactly as the Mac kept it; nothing else does.
        let adopted = try #require(phone.cookbook.record("mac-soup"))
        #expect(adopted["updatedAt"] == 1_800_000_000_000 && adopted["title"] == "Mac Soup")
        // The phone's recipe and its own map record reach the Mac; no live pages.
        var sent = try await mac.read()
        #expect(sent.contains { $0.k == "cookbook" && $0.i == "phone-bread" && $0.v?["title"] == .string("Phone Bread") })
        #expect(!sent.contains { $0.k == "cookbook" && $0.i == "mac-soup" && $0.d == phone.sync.device }, "what came from the Mac isn't sent back as new")
        #expect(!sent.contains { $0.k == "containerTabs" })
        let me = try #require(sent.first { $0.k == "macs" && $0.i == phone.sync.device })
        #expect(me.v?["name"] == .string("iPhone") && me.v?["device"] == .string("iPhone") && me.v?["kinds"] == .array([.string("cookbook"), .string("notebook")]))
        #expect(me.v?["containers"] == .array([]))
        #expect(phone.records.coverage("cookbook") == "Syncs with Studio.")

        // Deleted on the Mac: a tombstone, and it stays deleted here.
        try await mac.write([RecordItem(k: "cookbook", i: "mac-soup", v: nil, t: 20, d: mac.device)])
        await phone.records.syncNow()
        #expect(phone.cookbook.record("mac-soup") == nil)
        try await mac.write([RecordItem(k: "cookbook", i: "mac-soup", v: soup, t: 15, d: mac.device)])
        await phone.records.syncNow()
        #expect(phone.cookbook.record("mac-soup") == nil, "an older copy can't bring it back")

        // Deleted on the phone: its tombstone reaches the Mac.
        phone.cookbook.delete("phone-bread")
        await phone.records.syncNow()
        sent = try await mac.read()
        let gone = try #require(sent.last { $0.k == "cookbook" && $0.i == "phone-bread" })
        #expect(gone.v == nil)
    }

    @Test func theCookbookSwitchOffKeepsRecipesOnThePhone() async throws {
        let (relay, _) = try await SyncTests.macPaired()
        let mac = Mac(relay: relay)
        try await mac.write([Self.macRecord(kinds: ["notebook"])])
        let phone = try Device(relay)
        try await phone.pair()
        await phone.sync.setKind("cookbook", on: false)
        try phone.cookbook.put(Self.recipe("phone-only", "Phone Only"))
        try await mac.write([RecordItem(k: "cookbook", i: "mac-only", v: try JSONValue.from(Self.recipe("mac-only", "Mac Only")), t: 30, d: mac.device)])
        await phone.records.syncNow()
        #expect(phone.cookbook.record("mac-only") == nil)
        var sent = try await mac.read()
        #expect(!sent.contains { $0.i == "phone-only" })
        #expect(sent.last { $0.k == "macs" }?.v?["kinds"] == .array([.string("notebook")]), "the Macs see the phone has it off")
        #expect(phone.records.coverage("cookbook") == "Kept on this iPhone. Off on your Macs too.")
        #expect(phone.records.coverage("notebook") == "Syncs with Studio.")

        // On again: what came meanwhile is read from the start, and the phone's goes.
        await phone.sync.setKind("cookbook", on: true)
        #expect(phone.cookbook.record("mac-only")?["title"] == "Mac Only")
        sent = try await mac.read()
        #expect(sent.contains { $0.i == "phone-only" && $0.v != nil })
        #expect(phone.records.coverage("cookbook") == "On here, but off on Studio: turn it on there to sync.")
    }

    @Test func notesMergeBetweenDevicesAndADeleteFollows() async throws {
        let (relay, _) = try await SyncTests.macPaired()
        let a = try Device(relay), b = try Device(relay)
        try await a.pair()
        let note = try a.notebook.create(markdown: "# Soup\n\nStock first.\n\nThen the leeks.")
        await a.notebook.settle()
        try await b.pair()
        let copy = try #require(b.notebook.note(note.id))
        // Lima's note format writes a note back with its closing newline.
        let text = { (note: Note?) in note?.markdown.trimmingCharacters(in: .newlines) }
        #expect(text(copy) == "# Soup\n\nStock first.\n\nThen the leeks.")
        #expect(copy.title == "Soup")

        // Both edit at once, different paragraphs: each keeps the other's.
        try a.notebook.save(note.id, markdown: "# Soup\n\nStock first, hot.\n\nThen the leeks.")
        try b.notebook.save(note.id, markdown: "# Soup\n\nStock first.\n\nThen the leeks, sliced.")
        await a.notebook.settle()
        await b.notebook.settle()
        await a.notes.pull()
        await b.notes.pull()
        let merged = "# Soup\n\nStock first, hot.\n\nThen the leeks, sliced."
        #expect(text(a.notebook.note(note.id)) == merged)
        #expect(text(b.notebook.note(note.id)) == merged)

        // Nothing comes back as new once both have it.
        let before = try await relay.readAll(try RelayCredentials(code: Self.code), channel: "notebook", cursors: [:]).map(\.next)
        await a.notes.pull()
        await b.notes.pull()
        let after = try await relay.readAll(try RelayCredentials(code: Self.code), channel: "notebook", cursors: [:]).map(\.next)
        #expect(before == after)

        // A locked note never leaves the phone, and edits to it don't either.
        let secret = try a.notebook.create(markdown: "Locked away")
        try a.notebook.lock(secret.id)
        await a.notebook.settle()
        await b.notes.pull()
        #expect(b.notebook.note(secret.id) == nil)

        // Moved to Recently Deleted on one, it goes there on the other.
        a.notebook.trash(note.id)
        try await Task.sleep(for: .milliseconds(300))
        await b.notes.pull()
        #expect(b.notebook.note(note.id)?.trashedAt != nil)
        #expect(!b.notebook.list.contains { $0.id == note.id })
    }
}
