import Foundation
import LimaRelay
import Testing
@testable import Lima

/// The Mac's Cookbook page on the phone: every `window.lima` call it makes is
/// answered from the phone's stores (RecipePageBridge), anything else is refused,
/// and its timers are the phone's CookTimers.
@MainActor
struct RecipePageBridgeTests {
    private static let soup: JSON = [
        "id": "soup-1", "title": "Soup", "chapter": "", "note": "", "state": [:],
        "recipe": ["title": "Soup", "servings": 4, "source": ["url": "https://example.com/soup", "site": "example.com"],
                   "ingredients": [["text": "1 l stock", "name": "stock", "quantity": 1, "unit": "l"]],
                   "steps": [["text": "Boil the stock for 5 minutes."], ["text": "Simmer for 10 minutes."]]],
        "photo": "data:image/jpeg;base64,AAAA",
    ]

    private struct Fixture {
        let store: CookbookStore
        let timers: CookTimers
        let prefs: PhonePagePrefs
        let bridge: RecipePageBridge
    }

    private func fixture(pending: JSON? = nil, inCookbook: Bool = true) throws -> Fixture {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("lima-page-\(UUID().uuidString)", isDirectory: true)
        let store = CookbookStore(root: folder.appendingPathComponent("Cookbook"))
        if inCookbook { try store.put(Self.soup) }
        let timers = CookTimers(file: folder.appendingPathComponent("timers.json"),
                                sync: PhoneSync(root: folder.appendingPathComponent("Sync"), transport: MemoryRelay()),
                                cookbook: { store.record($0) != nil })
        let prefs = PhonePagePrefs(file: folder.appendingPathComponent("Pages/prefs.json"))
        return Fixture(store: store, timers: timers, prefs: prefs, bridge: RecipePageBridge(store: store, timers: timers, prefs: prefs, pending: pending))
    }

    // MARK: Every call the page makes

    @Test func theCookbookCallsAnswerFromTheStoreInTheMacsShape() async throws {
        let f = try fixture()
        let list = try await f.bridge.answer(kind: "request", name: "cookbook.list", params: .null)
        #expect(list.items.map { $0["id"] } == ["soup-1"])
        #expect(list[0]["photo"] == true, "the list carries a photo as true, as Cookbook.swift's summary does")
        let record = try await f.bridge.answer(kind: "request", name: "cookbook.get", params: ["id": "soup-1"])
        #expect(record["recipe"]["steps"].items.count == 2)
        #expect(try await f.bridge.answer(kind: "request", name: "cookbook.get", params: ["id": "nothing"]) == .null)

        var changed = record
        changed["note"] = "More salt"
        changed["state"] = ["servings": 6, "checked": [0]]
        let saved = try await f.bridge.answer(kind: "request", name: "cookbook.put", params: ["recipe": changed])
        #expect(saved["note"] == "More salt" && saved["savedAt"] == record["savedAt"])
        #expect(f.store.record("soup-1")?["state"]["servings"] == 6)
        #expect(try await f.bridge.answer(kind: "browser", name: "cookbook", params: ["op": "changed"]) == true)
    }

    @Test func thePagePrefsAreKeptAndReadBack() async throws {
        let f = try fixture()
        #expect(try await f.bridge.answer(kind: "request", name: "pages.prefs", params: .null) == [:])
        _ = try await f.bridge.answer(kind: "request", name: "pages.setPref", params: ["key": "cookbook.view", "value": "grams"])
        #expect(try await f.bridge.answer(kind: "request", name: "pages.pref", params: ["key": "cookbook.view"]) == "grams")
        #expect(try await f.bridge.answer(kind: "request", name: "pages.prefs", params: .null) == ["cookbook.view": "grams"])
        #expect(PhonePagePrefs(file: f.prefs.file).get("cookbook.view") == "grams", "kept on disk")
        await #expect(throws: RecipePageBridge.Failure.self) {
            try await f.bridge.answer(kind: "request", name: "pages.setPref", params: ["key": "", "value": "x"])
        }
    }

    @Test func deletingAsksFirstAndKeepsTheRecipeWhenTheAnswerIsNo() async throws {
        let f = try fixture()
        var removed = 0
        f.bridge.onRemoved = { removed += 1 }
        f.bridge.confirmRemove = { false }
        await #expect(throws: RecipePageBridge.Failure.self) {
            try await f.bridge.answer(kind: "browser", name: "cookbook", params: ["op": "remove", "id": "soup-1"])
        }
        #expect(f.store.record("soup-1") != nil && removed == 0)
        f.bridge.confirmRemove = { true }
        #expect(try await f.bridge.answer(kind: "browser", name: "cookbook", params: ["op": "remove", "id": "soup-1"]) == true)
        #expect(f.store.record("soup-1") == nil && removed == 1)
    }

    // MARK: What the phone refuses

    @Test func callsThePhoneCantAnswerAreRefusedWithAReason() async throws {
        let f = try fixture()
        for (kind, name, params) in [("request", "notes.list", JSON.null), ("request", "capabilities.typed", .null),
                                     ("browser", "createNote", ["kind": "classic"]), ("browser", "openBeside", ["url": "https://example.com"]),
                                     ("browser", "cookbook", ["op": "migrate"]), ("browser", "cookbook", ["op": "sync"]),
                                     ("browser", "cookbook", ["op": "nonsense"]), ("browser", "recipeTimers", ["op": "explode"]),
                                     ("phone", "nonsense", .null)] {
            do {
                _ = try await f.bridge.answer(kind: kind, name: name, params: params)
                Issue.record("\(kind) \(name) \(params.text) should be refused")
            } catch let failure as RecipePageBridge.Failure {
                #expect(!(failure.errorDescription ?? "").isEmpty, "a refusal says why")
            }
        }
    }

    // MARK: Timers

    @Test func aTimerStartedThroughThePageReachesCookTimers() async throws {
        let f = try fixture()
        let started = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: [
            "op": "start", "id": "cookbook:soup-1:1:0", "recipe": "cookbook:soup-1", "title": "Soup", "label": "Step 2, 10 minutes",
            "step": 1, "minutes": 10, "cookbook": "soup-1",
        ])
        let timer = try #require(f.timers.timer(recipe: "soup-1", step: 1, index: 0))
        #expect(timer.sid == "soup-1/1/0" && timer.state == .running && timer.seconds == 600 && timer.title == "Soup")
        // The page's picture, in LimaRecipeTimers' shape.
        let shown = try #require(started["timers"].items.first)
        #expect(shown["id"] == "cookbook:soup-1:1:0" && shown["state"] == "running" && shown["cookbook"] == "soup-1" && shown["step"] == 1)
        #expect(shown["recipe"] == "cookbook:soup-1" && (shown["endsAt"].number ?? 0) > LocalFiles.now())

        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "pause", "id": "cookbook:soup-1:1:0"])
        #expect(f.timers.timer(recipe: "soup-1", step: 1, index: 0)?.state == .paused)
        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "add", "id": "cookbook:soup-1:1:0", "minutes": 5])
        #expect((f.timers.timer(recipe: "soup-1", step: 1, index: 0)?.left(at: Date()) ?? 0) > 800)
        // Start on a paused timer resumes it, as LimaRecipeTimers does.
        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "start", "id": "cookbook:soup-1:1:0", "minutes": 10])
        #expect(f.timers.timer(recipe: "soup-1", step: 1, index: 0)?.status(at: Date()) == .running)
        let reset = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "reset", "id": "cookbook:soup-1:1:0"])
        #expect(f.timers.timer(recipe: "soup-1", step: 1, index: 0) == nil && reset["timers"].items.isEmpty)
    }

    @Test func aTimerFromAnotherDeviceShowsOnThePageUnderTheMacsId() async throws {
        let f = try fixture()
        let now = LocalFiles.now()
        await f.timers.adopt([["timers": [["sid": "soup-1/0/0", "cookbook": "soup-1", "step": 0, "index": 0, "state": "running", "rev": .number(now),
                                           "by": "mac-1", "title": "Soup", "label": "Step 1, 5 minutes", "durationMs": 300_000, "endsAt": .number(now + 300_000)]],
                               "runs": [["cookbook": "soup-1", "rev": .number(now), "by": "mac-1", "stopped": false, "steps": 2, "step": 0, "startedAt": .number(now), "title": "Soup"]]]])
        let snapshot = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "list"])
        #expect(snapshot["timers"].items.map { $0["id"] } == ["cookbook:soup-1:0:0"])
        #expect(snapshot["runs"].items.first?["recipe"] == "cookbook:soup-1", "the Mac's Cook along shows here")
    }

    @Test func cookAlongsRunGoesThroughCookTimersAndStops() async throws {
        let f = try fixture()
        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "run", "recipe": "cookbook:soup-1", "steps": 2, "step": 0, "title": "Soup", "cookbook": "soup-1"])
        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "run", "recipe": "cookbook:soup-1", "steps": 2, "step": 1, "title": "Soup", "cookbook": "soup-1"])
        let run = try #require(f.timers.runs.first)
        #expect(run["cookbook"] == "soup-1" && run["step"] == 1 && run["steps"] == 2 && run["stopped"] == false)
        // As timer-sync carries it, so the Macs take it.
        let merged = try await ModuleHost.shared.call("timer-sync.sys.mjs", "mergeTimers", [[["timers": [], "runs": .array(f.timers.runs)]], .number(LocalFiles.now())])
        #expect(merged["runs"].items.first?["step"] == 1)
        let stopped = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "run", "recipe": "cookbook:soup-1", "stop": true])
        #expect(stopped["runs"].items.isEmpty && f.timers.runs.first?["stopped"] == true, "a stop is a tombstone for the Macs")
    }

    // MARK: A recipe found on a page

    @Test func anUnsavedRecipeKeepsItsChangesUntilSaveToCookbook() async throws {
        var found = Self.soup
        found["id"] = "found-1"
        found["recipe"]["source"]["url"] = "https://example.com/found"
        let f = try fixture(pending: found, inCookbook: false)
        #expect(!f.bridge.isSaved)
        #expect(try await f.bridge.answer(kind: "request", name: "cookbook.list", params: .null).items.map { $0["id"] } == ["found-1"])
        var changed = found
        changed["state"] = ["servings": 8]
        _ = try await f.bridge.answer(kind: "request", name: "cookbook.put", params: ["recipe": changed])
        #expect(f.store.record("found-1") == nil, "not in the Cookbook until it's saved")
        #expect(try await f.bridge.answer(kind: "request", name: "cookbook.get", params: ["id": "found-1"])["state"]["servings"] == 8)
        // Its timers stay on this phone.
        _ = try await f.bridge.answer(kind: "browser", name: "recipeTimers", params: ["op": "start", "id": "cookbook:found-1:0:0", "minutes": 5, "label": "5 minutes"])
        #expect(f.timers.timer(recipe: "found-1", step: 0, index: 0)?.state == .running)

        let saved = try #require(try f.bridge.save())
        #expect(f.bridge.isSaved && saved["id"] == "found-1" && f.store.record("found-1")?["state"]["servings"] == 8)
    }

    // MARK: Serving the page

    @Test func theSchemeServesTheMacsPageAndThePhonesLayer() throws {
        let (html, htmlType) = try #require(ModuleScheme.resource(for: "/cookbook.html"))
        #expect(htmlType.hasPrefix("text/html") && String(decoding: html, as: UTF8.self).contains("shared/cookbook.css"))
        let (page, pageType) = try #require(ModuleScheme.resource(for: "/shared/cookbook.js"))
        #expect(pageType.hasPrefix("text/javascript") && String(decoding: page, as: UTF8.self).contains("export async function renderCookbook"),
                "the Mac's cookbook.js, unchanged")
        #expect(ModuleScheme.resource(for: "/shared/icons.js") != nil, "icons.js is made from icons.json")
        #expect(try #require(ModuleScheme.resource(for: "/shared/cookbook.css")).1.hasPrefix("text/css"))
        #expect(try #require(ModuleScheme.resource(for: "/phone-cookbook.css")).1.hasPrefix("text/css"))
        #expect(ModuleScheme.resource(for: "/phone-cookbook-page.js") != nil && ModuleScheme.resource(for: "/phone-bridge.js") != nil)
        #expect(ModuleScheme.resource(for: "/../Info.plist") == nil && ModuleScheme.resource(for: "/Info.plist") == nil)
    }

    @Test func aPageTimersIdNamesItsRecipeStepAndPlace() {
        #expect(RecipePageBridge.parts("cookbook:soup-1:2:99")! == ("soup-1", 2, 99))
        #expect(RecipePageBridge.parts("note-key:2:0") == nil)
        #expect(RecipePageBridge.parts("cookbook:../x:1:0") == nil)
        #expect(RecipePageBridge.parts("cookbook:soup-1:-1:0") == nil)
    }
}
