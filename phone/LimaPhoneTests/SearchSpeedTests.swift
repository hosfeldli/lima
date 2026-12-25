import Foundation
import Testing
@testable import Lima

/// A seeded Notebook and Cookbook the size of a well-used phone: 1,000 notes and
/// 300 recipes, written straight to disk as the stores keep them.
@MainActor
enum SpeedSeed {
    static let vocabulary = """
    garlic onion lentil pasta chicken tomato basil lemon butter flour sugar oven simmer roast \
    taxes invoice meeting travel passport flight hotel budget garden tulip compost ladder paint \
    school homework piano guitar concert ticket birthday cake candle present river mountain trail \
    tent jacket boots coffee bean grinder kettle teapot morning evening weekend holiday market
    """.split(separator: " ").map(String.init)

    static func words(_ count: Int, seed: Int) -> String {
        var state = UInt64(truncatingIfNeeded: seed &* 2_654_435_761 &+ 97)
        return (0..<count).map { _ in
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return vocabulary[Int(state >> 33) % vocabulary.count]
        }.joined(separator: " ")
    }

    static func folder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("lima-speed-\(UUID().uuidString)", isDirectory: true)
    }

    /// Writes `notes` notes and `recipes` recipes under `root` and returns the
    /// two stores, not yet loaded.
    static func stores(notes: Int = 1_000, recipes: Int = 300, root: URL = folder()) throws -> (NotebookStore, CookbookStore) {
        let notesFolder = try LocalFiles.folder(root.appendingPathComponent("Notebook/notes", isDirectory: true))
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        for index in 0..<notes {
            var note = Note(id: "note-\(index)", markdown: "# \(words(4, seed: index))\n\n\(words(220, seed: index + 7))\n",
                            now: 1_700_000_000_000 + Double(index) * 60_000)
            note.title = Note.title(from: note.markdown)
            try encoder.encode(note).write(to: notesFolder.appendingPathComponent("\(note.id).json"))
        }
        let recipesFolder = try LocalFiles.folder(root.appendingPathComponent("Cookbook/recipes", isDirectory: true))
        for index in 0..<recipes {
            let title = words(3, seed: index + 50_000).capitalized
            let ingredients: [JSON] = (0..<10).map { item in
                let name = words(2, seed: index * 31 + item)
                return ["text": .string("200 g \(name)"), "quantity": 200, "max": nil, "unit": "g", "kind": "weight", "name": .string(name), "note": ""]
            }
            let steps: [JSON] = (0..<6).map { step in ["text": .string(words(25, seed: index * 17 + step)), "minutes": nil, "timers": []] }
            let recipe: JSON = [
                "title": .string(title), "author": "Test Kitchen", "image": "", "description": .string(words(20, seed: index + 9_000)),
                "source": ["url": .string("https://example.com/recipe-\(index)"), "site": "example.com"],
                "servings": 4, "yieldText": "4 servings", "totalMinutes": 35, "ingredients": .array(ingredients), "steps": .array(steps),
            ]
            let record: JSON = ["id": .string("recipe-\(index)"), "title": .string(title), "chapter": "", "drawing": "soup", "note": "", "recipe": recipe,
                                "state": [:], "savedAt": .number(1_700_000_000_000), "updatedAt": .number(1_700_000_000_000 + Double(index) * 1000)]
            try record.data.write(to: recipesFolder.appendingPathComponent("recipe-\(index).json"))
        }
        return (NotebookStore(root: root.appendingPathComponent("Notebook", isDirectory: true)),
                CookbookStore(root: root.appendingPathComponent("Cookbook", isDirectory: true)))
    }

    /// Typing "chicken garlic" one letter at a time.
    static let keystrokes: [String] = {
        let query = "chicken garlic"
        return (1...query.count).map { String(query.prefix($0)) }.filter { !$0.hasSuffix(" ") }
    }()

    static func milliseconds(_ duration: Duration) -> Double {
        Double(duration.components.seconds) * 1000 + Double(duration.components.attoseconds) / 1e15
    }

    static func median(_ values: [Double]) -> Double {
        let sorted = values.sorted()
        return sorted.isEmpty ? 0 : sorted[sorted.count / 2]
    }
}

/// How long typing in Search takes with a seeded store. Prints its numbers
/// (`LimaSpeed …`) so a regression shows; docs/architecture/phone.md "Speed".
@MainActor
@Suite(.serialized)
struct SearchSpeedTests {
    /// The request as Search sent it on every keystroke before the index:
    /// every note's text and every recipe, each time.
    static func everythingRequest(_ text: String, notebook: NotebookStore, cookbook: CookbookStore) -> JSON {
        let notes = notebook.list.filter { $0.kind == .classic }.map { note -> JSON in
            ["id": .string(note.id), "title": .string(note.title), "text": .string(note.isLocked ? "" : note.markdown), "modifiedAt": .number(note.modifiedAt)]
        }
        return ["query": .string(text), "notes": .array(notes), "recipes": .array(cookbook.newestFirst), "tabs": [], "lessons": [],
                "now": .number(1_800_000_000_000)]
    }

    /// The old way, kept as the yardstick: what Search cost before its index.
    @Test func typingWithEverythingSentEachKeystroke() async throws {
        let (notebook, cookbook) = try SpeedSeed.stores()
        let clock = ContinuousClock()
        let loaded = clock.measure { notebook.load(); cookbook.load() }
        try await ModuleHost.shared.start()
        var times: [Double] = []
        for text in SpeedSeed.keystrokes {
            let took = try await clock.measure {
                let request = Self.everythingRequest(text, notebook: notebook, cookbook: cookbook)
                let result = try await ModuleHost.shared.call("phone-search.js", "rank", [request])
                _ = try result["notes"].decode([SearchModel.Row].self)
            }
            times.append(SpeedSeed.milliseconds(took))
        }
        print("LimaSpeed everything load=\(Int(SpeedSeed.milliseconds(loaded)))ms keystroke median=\(Int(SpeedSeed.median(times)))ms max=\(Int(times.max() ?? 0))ms all=\(times.map { Int($0) })")
        #expect(notebook.list.count == 1_000 && cookbook.newestFirst.count == 300)
    }

    /// Search's index: everything once, then only the words for each keystroke.
    /// The same rows as the old way, and well inside a frame per keystroke.
    @Test func typingWithTheIndexIsFastAndRanksTheSame() async throws {
        let root = SpeedSeed.folder()
        let (notebook, cookbook) = try SpeedSeed.stores(root: root)
        let lessons = SearchLessons(file: root.appendingPathComponent("Search/lessons.json"))
        let index = SearchIndex(notebook: notebook, cookbook: cookbook, lessons: lessons)
        let clock = ContinuousClock()
        try await ModuleHost.shared.start()
        let loaded = await clock.measure { await notebook.preload(); await cookbook.preload() }
        let primed = await clock.measure { await index.prime() }
        var times: [Double] = []
        for text in SpeedSeed.keystrokes {
            var ranked = SearchIndex.Ranked()
            let took = try await clock.measure { ranked = try await index.search(text, tabs: [], now: 1_800_000_000_000) }
            times.append(SpeedSeed.milliseconds(took))
            let old = try await ModuleHost.shared.call("phone-search.js", "rank", [Self.everythingRequest(text, notebook: notebook, cookbook: cookbook)])
            #expect(ranked.notes == (try old["notes"].decode([SearchModel.Row].self)), "\(text)")
            #expect(ranked.recipes == (try old["recipes"].decode([SearchModel.Row].self)), "\(text)")
            #expect(ranked.offerTeach == old["offerTeach"].bool)
        }
        #expect(times.contains { $0 > 0 })
        print("LimaSpeed index load=\(Int(SpeedSeed.milliseconds(loaded)))ms prime=\(Int(SpeedSeed.milliseconds(primed)))ms keystroke median=\(Int(SpeedSeed.median(times)))ms max=\(Int(times.max() ?? 0))ms all=\(times.map { Int($0) })")
        // ~3 ms alone on this Mac's Simulator (the old way took 60-85 ms); room for a busy Mac.
        #expect(SpeedSeed.median(times) < 40, "typing in Search got slow: \(times)")

        // A note changed, one deleted and a recipe removed: only those go, and Search sees them.
        try notebook.save("note-3", markdown: "# Zanzibar spice list\n\ncardamom\n")
        notebook.trash("note-4")
        let removedTitle = cookbook.record("recipe-0")?["title"].textValue ?? ""
        #expect(try await index.cookbookSearch(removedTitle).contains("recipe-0"))
        cookbook.delete("recipe-0")
        let after = try await index.search("zanzibar", tabs: [], now: 1_800_000_000_000)
        #expect(after.notes.map(\.id) == ["note-3"])
        let gone = try await index.search(SpeedSeed.words(4, seed: 4), tabs: [], now: 1_800_000_000_000)
        #expect(!gone.notes.contains { $0.id == "note-4" })
        #expect(try await index.cookbookSearch(cookbook.record("recipe-1")?["title"].textValue ?? "").contains("recipe-1"))
        #expect(!(try await index.cookbookSearch(removedTitle)).contains("recipe-0"))
        await notebook.settle()
    }

    /// The module host starting again (WebKit ended its page) loses the index:
    /// the next search sends it all again instead of finding nothing.
    @Test func aRestartedModuleHostGetsTheIndexAgain() async throws {
        let root = SpeedSeed.folder()
        let (notebook, cookbook) = try SpeedSeed.stores(notes: 20, recipes: 5, root: root)
        let index = SearchIndex(notebook: notebook, cookbook: cookbook, lessons: SearchLessons(file: root.appendingPathComponent("Search/lessons.json")))
        let title = try #require(notebook.note("note-7")?.title)
        #expect(try await index.search(title, tabs: []).notes.first?.id == "note-7")
        // Another index under a different generation stands in for a fresh page.
        _ = try await ModuleHost.shared.callText("phone-search.js", "update", arguments: #"[{"generation":"another"}]"#)
        #expect(try await index.search(title, tabs: []).notes.first?.id == "note-7")
    }
}
