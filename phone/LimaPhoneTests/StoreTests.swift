import CryptoKit
import Foundation
import Testing
@testable import Lima

private func temporaryFolder() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("lima-tests-\(UUID().uuidString)", isDirectory: true)
}

/// A recipe as recipe-detect finds one on a page.
private let pageRecipe: JSON = [
    "title": "Weeknight Dal", "author": "Test Kitchen", "image": "", "description": "Red lentils, quickly.",
    "source": ["url": "https://example.com/dal", "site": "example.com"],
    "servings": 4, "yieldText": "4 servings", "totalMinutes": 35,
    "ingredients": [
        ["text": "200 g red lentils", "quantity": 200, "max": nil, "unit": "g", "kind": "weight", "name": "red lentils", "note": ""],
        ["text": "1 tsp salt", "quantity": 1, "max": nil, "unit": "tsp", "kind": "volume", "name": "salt", "note": ""],
        ["text": "2 cloves garlic", "quantity": 2, "max": nil, "unit": "", "kind": "count", "name": "cloves garlic", "note": ""],
    ],
    "steps": [
        ["text": "Rinse the lentils.", "minutes": nil, "timers": []],
        ["text": "Simmer for 20 minutes until soft.", "minutes": 20, "timers": [["minutes": 20, "max": nil, "label": "20 minutes", "perSide": false, "passive": true]]],
    ],
]

@MainActor
struct CookbookStoreTests {
    @Test func aSavedRecipeIsTheMacsRecordAndSurvivesARestart() async throws {
        let root = temporaryFolder()
        let store = CookbookStore(root: root)
        let record = try await ModuleHost.shared.call("phone-cookbook.js", "record", [pageRecipe, 1_700_000_000_000])
        #expect(record["id"].textValue.hasPrefix("weeknight-dal-"))
        #expect(record["chapter"] == "")
        #expect(record["recipe"]["title"] == "Weeknight Dal")
        var kept = record
        kept["fromTheMac"] = "kept as it is"
        let saved = try store.put(kept, now: 1_700_000_000_500)
        #expect(saved["savedAt"] == 1_700_000_000_000)
        #expect(saved["updatedAt"] == 1_700_000_000_500)

        let again = CookbookStore(root: root)
        let read = try #require(again.record(record["id"].textValue))
        #expect(read == saved)
        #expect(read["fromTheMac"] == "kept as it is")
        #expect(again.record(fromPage: "https://www.example.com/dal#top")?["id"] == record["id"])
    }

    @Test func filesAreWrittenWithCompleteProtection() throws {
        let root = temporaryFolder()
        let store = CookbookStore(root: root)
        try store.put(["id": "dal-abc123", "title": "Dal", "recipe": pageRecipe])
        let file = root.appendingPathComponent("recipes/dal-abc123.json")
        let protection = try FileManager.default.attributesOfItem(atPath: file.path)[.protectionKey] as? FileProtectionType
        // The Simulator doesn't keep protection classes; a device does.
        #if !targetEnvironment(simulator)
        #expect(protection == .complete)
        #else
        _ = protection
        #endif
    }

    @Test func aRecordNeedsAValidIDAndARecipe() {
        let store = CookbookStore(root: temporaryFolder())
        #expect(throws: StoreError.self) { try store.put(["id": "../escape", "recipe": pageRecipe]) }
        #expect(throws: StoreError.self) { try store.put(["id": "fine-id", "title": "No recipe"]) }
    }

    @Test func deletingAndRestoringPutsTheRecipeBackAsItWas() throws {
        let store = CookbookStore(root: temporaryFolder())
        let saved = try store.put(["id": "dal-1", "title": "Dal", "recipe": pageRecipe])
        store.toggleShopping("dal-1")
        let removed = try #require(store.delete("dal-1"))
        #expect(store.record("dal-1") == nil)
        #expect(!store.isShopping("dal-1"))
        store.restore(removed)
        #expect(store.record("dal-1") == saved)
    }
}

@MainActor
struct RecipeScalingTests {
    private func view(_ state: JSON) async throws -> RecipeFacts {
        var record: JSON = ["id": "dal-1", "title": "Dal", "recipe": pageRecipe]
        record["state"] = state
        return try await ModuleHost.shared.call("phone-cookbook.js", "view", [record], as: RecipeFacts.self)
    }

    @Test func doublingTheServingsDoublesAmountsButSeasoningGentler() async throws {
        let base = try await view([:])
        #expect(base.servings == 4)
        #expect(base.ingredients.first { $0.index == 0 }?.amount == "200 g")
        let doubled = try await view(["servings": 8])
        #expect(doubled.scaled)
        #expect(doubled.ingredients.first { $0.index == 0 }?.amount == "400 g")
        let salt = try #require(doubled.ingredients.first { $0.index == 1 })
        #expect(salt.gentle == true)
        #expect(salt.amount != "2 tsp")
        #expect(doubled.ingredients.first { $0.index == 2 }?.amount == "4")
    }

    @Test func cupsConvertWeightsAndStepsKeepTheirTimers() async throws {
        let cups = try await view(["system": "cups"])
        #expect(cups.system == "cups")
        #expect(cups.ingredients.first { $0.index == 0 }?.amount?.hasSuffix("oz") == true)
        let simmer = try #require(cups.steps.first { $0.index == 1 })
        #expect(simmer.timers.first?.seconds == 1200)
        #expect(simmer.timers.first?.typical == false)
    }

    @Test func aShoppingListAddsTheSameIngredientAcrossRecipes() async throws {
        let one: JSON = ["id": "a", "recipe": pageRecipe]
        var two: JSON = ["id": "b", "recipe": pageRecipe]
        two["state"] = ["servings": 8]
        let lines = try await ModuleHost.shared.call("phone-cookbook.js", "shopping", [[one, two]], as: [String].self)
        #expect(lines.contains("600 g red lentils"))
    }
}

@MainActor
struct NotebookStoreTests {
    @Test func notesAreTheMacsRecordAndEverySaveGoesIntoTheJournal() async throws {
        let root = temporaryFolder()
        let store = NotebookStore(root: root)
        let note = try store.create(markdown: "# Groceries\n\n- eggs\n")
        #expect(note.title == "Groceries")
        await store.settle()
        #expect(store.journal(note.id)?.updates.count == 1, "seeded from the note as made")
        try store.save(note.id, markdown: "# Groceries\n\n- eggs\n- milk\n")
        await store.settle()
        let journal = try #require(store.journal(note.id))
        #expect(journal.revision == 1)
        #expect(journal.updates.count == 2, "then one update for the save")

        // The journal replays to exactly the stored note (Lima's note-crdt and note-format).
        let replayed = try await ModuleHost.shared.call("phone-notes.js", "replay", [["journal": try JSON(encoding: journal), "markdown": "# Groceries\n\n- eggs\n- milk\n"]])
        #expect(replayed == "# Groceries\n\n- eggs\n- milk\n")

        let reread = try #require(NotebookStore(root: root).note(note.id))
        #expect(reread.markdown == "# Groceries\n\n- eggs\n- milk\n")
        #expect(reread.revision == 1)
        // The file is the Mac's Note shape.
        let file = try JSON.parse(Data(contentsOf: root.appendingPathComponent("notes/\(note.id).json")))
        for key in ["id", "title", "kind", "markdown", "blocks", "connections", "tags", "pinned", "favorite", "createdAt", "modifiedAt", "revision"] {
            #expect(!file[key].isNull, "\(key)")
        }
    }

    @Test func aNoteSeededHereAndOnTheMacIsOneHistory() async throws {
        // The first update is made by a client named by the note's id and text, so two
        // devices seeding the same note make the same bytes.
        let arguments: JSON = ["id": "ABC", "markdown": "Hello\n", "journal": nil, "revision": 0]
        let a = try await ModuleHost.shared.call("phone-notes.js", "adopt", [arguments])
        let b = try await ModuleHost.shared.call("phone-notes.js", "adopt", [arguments])
        #expect(a["update"] == b["update"])
        #expect(a["update"].string?.isEmpty == false)
    }

    @Test func aLockedNoteIsSealedAtRestAndOpensOnlyWhenAllowed() async throws {
        let root = temporaryFolder()
        let store = NotebookStore(root: root)
        let keys = TestNoteKeys()
        store.makeKeys = { _ in keys }
        let note = try store.create(markdown: "Secret plans\n\nThe surprise party is Friday.\n")
        await store.settle()
        try store.lock(note.id)

        let locked = try #require(store.note(note.id))
        #expect(locked.isLocked)
        #expect(locked.markdown.isEmpty)
        #expect(locked.title == "Secret plans")
        #expect(store.journal(note.id) == nil)
        let onDisk = try String(contentsOf: root.appendingPathComponent("notes/\(note.id).json"), encoding: .utf8)
        #expect(!onDisk.contains("surprise"))

        let opened = try await store.open(note.id)
        #expect(opened.markdown.contains("surprise party"))
        try store.saveLocked(note.id, markdown: opened.markdown + "Bring cake.\n", key: opened.key)
        #expect(try await store.open(note.id).markdown.hasSuffix("Bring cake.\n"))

        keys.allow = false
        await #expect(throws: NoteLockError.cancelled) { _ = try await store.open(note.id) }

        try store.removeLock(note.id, markdown: opened.markdown)
        await store.settle()
        #expect(store.note(note.id)?.isLocked == false)
        #expect(store.journal(note.id) != nil)
    }

    @Test func aSealedNoteOpensWithTheMacsFormat() throws {
        // AES-GCM bound to the note's id, as SecureNotes.swift seals it.
        let key = SymmetricKey(size: .bits256)
        let sealed = try NoteSeal.seal("Text", key: key, noteID: "N1")
        #expect(try NoteSeal.open(sealed, key: key, noteID: "N1") == "Text")
        #expect(throws: (any Error).self) { try NoteSeal.open(sealed, key: key, noteID: "N2") }
    }
}

@MainActor
struct SearchTests {
    @Test func notesAndRecipesRankWithLimasRankingAndTeachingPinsOne() async throws {
        let notes: [JSON] = [
            ["id": "n1", "title": "Pasta night", "text": "Cook the pasta", "modifiedAt": 1],
            ["id": "n2", "title": "Taxes 2026", "text": "Forms to file", "modifiedAt": 2],
            ["id": "n3", "title": "Ideas", "text": "A pasta recipe from Rome", "modifiedAt": 3],
        ]
        let recipes: [JSON] = [["id": "dal-1", "title": "Weeknight Dal", "recipe": pageRecipe, "updatedAt": 1]]
        func rank(_ query: String, _ lessons: [JSON] = []) async throws -> JSON {
            try await ModuleHost.shared.call("phone-search.js", "rank", [["query": .string(query), "notes": .array(notes), "recipes": .array(recipes), "lessons": .array(lessons)]])
        }
        let pasta = try await rank("pasta")
        #expect(pasta["notes"].items.map(\.["id"]) == ["n1", "n3"])
        let lentils = try await rank("lentils")
        #expect(lentils["recipes"].items.first?["id"] == "dal-1")
        #expect(lentils["notes"].items.isEmpty)
        #expect(lentils["offerTeach"] == true)

        let lesson = try await ModuleHost.shared.call("phone-search.js", "teach", [["query": "money", "note": notes[1], "kind": "first"]])
        #expect(lesson["target"] == "note:n2")
        let taught = try await rank("money", [lesson])
        #expect(taught["notes"].items.first?["id"] == "n2")
        #expect(taught["notes"].items.first?["taught"] == true)

        let not = try await ModuleHost.shared.call("phone-search.js", "teach", [["query": "pasta", "note": notes[0], "kind": "not"]])
        let sunk = try await rank("pasta", [not])
        #expect(sunk["notes"].items.map(\.["id"]) == ["n3", "n1"])
    }
}

struct DeviceKeyTests {
    @Test func thisPhonesKeyIsMadeOnceAndWrapsWithoutAsking() throws {
        let file = temporaryFolder().appendingPathComponent("lock-key")
        let keys = try DeviceNoteKeys.load(from: file)
        let wrapped = try keys.wrap(SymmetricKey(size: .bits256))
        #expect(!wrapped.isEmpty)
        let again = try DeviceNoteKeys.load(from: file)
        #expect(again.handle == keys.handle)
    }
}
