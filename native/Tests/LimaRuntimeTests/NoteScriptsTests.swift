import Foundation
import Testing
import LimaNotes
@testable import LimaProtocol
@testable import LimaRuntime

/// Note scripts in the runtime: the record that lets a note's scripts run on
/// this Mac (only Lima's own pages can make or change it), the script library,
/// the Automations step that runs one, and what apps see over MCP: scripts as
/// text, written but never approved, so they arrive paused.

private let twoScripts = "```lima-script\nfunction vat(x) { return x * 0.21 }\n```\n\n```lima-script\nfunction render() { return [] }\n```"

@Test func scriptBlocksAndTheirFingerprintMatchTheBrowsers() {
    let markdown = "# Prices\n\n```lima-script\nfunction vat(x) { return x * 0.21 }\n```\n\n```js\nnot = a script\n```\n\n```LIMA-SCRIPT\nfunction render() { return [] }\n```\n\n```lima-script\nopen fence"
    #expect(NoteScripts.blocks(markdown).map(\.line) == [2, 10])
    #expect(NoteScripts.blocks(markdown).map(\.source) == ["function vat(x) { return x * 0.21 }", "function render() { return [] }"])
    // The same value browser/tests/note-scripts.test.mjs pins for scriptsHash.
    #expect(NoteScripts.hash(twoScripts) == "9cb324fef5af516b2bb5af868cc1ad0be915b741713e7fd2a37173efa381af42")
    #expect(NoteScripts.hash("no scripts") == nil)
    #expect(NoteScripts.isPermission("fetch:api.github.com") && NoteScripts.isPermission("tables.read"))
    #expect(!NoteScripts.isPermission("files.read") && !NoteScripts.isPermission("fetch:") && !NoteScripts.isPermission("fetch:a b"))
}

@Test func onlyLimaPagesApproveOrGrantAndApprovalCoversExactlyTheCodeApproved() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await runtime.notes.create(title: "Prices", kind: .classic, markdown: twoScripts)
    let hash = try #require(NoteScripts.hash(twoScripts))

    let fresh = try #require(await call(runtime, "notes.scripts.state", ["id": .string(note.id)]).result)
    #expect(fresh["status"]?.stringValue == "review" && fresh["approved"] == .null)
    // An app can't approve or grant.
    for (method, params) in [("notes.scripts.approve", ["id": JSONValue.string(note.id), "hash": .string(hash)]),
                             ("notes.scripts.grant", ["id": .string(note.id), "grants": .array([.string("tables.read")])]),
                             ("notes.scripts.state", ["id": .string(note.id)]), ("notes.scripts.library.list", [:])] {
        #expect(await call(runtime, method, params, origin: .mcp).error?.code == .notAuthorized, "\(method)")
    }
    let approved = try #require(await call(runtime, "notes.scripts.approve", ["id": .string(note.id), "hash": .string(hash),
        "grants": .array([.string("tables.read"), .string("files.read"), .string("fetch:api.github.com")])]).result)
    #expect(approved["grants"]?.arrayValue?.compactMap(\.stringValue) == ["fetch:api.github.com", "tables.read"], "unknown permissions are dropped")
    #expect(await call(runtime, "notes.scripts.state", ["id": .string(note.id)]).result?["status"]?.stringValue == "approved")
    #expect(await call(runtime, "notes.scripts.approve", ["id": .string(note.id), "hash": .string("nope")]).error?.code == .badRequest)

    // Someone else changes the code (an app, sync): it waits for review again.
    let changed = twoScripts.replacingOccurrences(of: "0.21", with: "0.5")
    _ = try await runtime.notes.apply([.setMarkdown(changed)], to: note.id, author: EditAuthor(label: "agent:test"))
    #expect(await call(runtime, "notes.scripts.state", ["id": .string(note.id)]).result?["status"]?.stringValue == "review")

    // Revoke and pause.
    let revoked = try #require(await call(runtime, "notes.scripts.grant", ["id": .string(note.id), "grants": .array([.string("tables.read")])]).result)
    #expect(revoked["grants"]?.arrayValue?.count == 1)
    let paused = try #require(await call(runtime, "notes.scripts.pause", ["id": .string(note.id), "paused": .bool(true)]).result)
    #expect(paused["paused"] == .bool(true))
    let listed = try #require(await call(runtime, "notes.scripts.list").result?.arrayValue)
    #expect(listed.first?["title"]?.stringValue == "Prices" && listed.first?["paused"] == .bool(true))
    #expect(await call(runtime, "notes.scripts.forget", ["id": .string(note.id)]).error == nil)
    #expect(await call(runtime, "notes.scripts.list").result?.arrayValue?.isEmpty == true)
}

@Test func theScriptLibraryKeepsNamedScriptsOnThisMac() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let saved = try #require(await call(runtime, "notes.scripts.library.save", ["entry": .object([
        "name": .string("VAT"), "source": .string("function vat(x) { return x * 0.21 }"), "scope": .string("global")])]).result)
    let id = try #require(saved["id"]?.stringValue)
    #expect(saved["scope"]?.stringValue == "global")
    _ = await call(runtime, "notes.scripts.library.save", ["entry": .object(["id": .string(id), "name": .string("Tax")])])
    let list = try #require(await call(runtime, "notes.scripts.library.list").result?.arrayValue)
    #expect(list.map { $0["name"]?.stringValue } == ["Tax"] && list.first?["source"]?.stringValue == "function vat(x) { return x * 0.21 }")
    #expect(await call(runtime, "notes.scripts.library.save", ["entry": .object(["name": .string(""), "source": .string("x")])]).error?.code == .badRequest)
    #expect(await call(runtime, "notes.scripts.library.save", ["entry": .object(["name": .string("Big"), "source": .string(String(repeating: "x", count: 100_001))])]).error?.code == .badRequest)
    _ = await call(runtime, "notes.scripts.library.delete", ["id": .string(id)])
    #expect(await call(runtime, "notes.scripts.library.list").result?.arrayValue?.isEmpty == true)
}

@Test func automationsRunANoteScriptStepWithANoteAndAFunction() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let automation: (JSONValue) -> JSONValue = { step in
        .object(["id": .string("a1"), "title": .string("Prices hourly"), "trigger": .object(["kind": .string("interval"), "every": .number(60)]),
                 "steps": .array([step]), "createdAt": .number(0), "updatedAt": .number(0)])
    }
    let saved = await call(runtime, "automation.save", ["automation": automation(.object(["id": .string("s1"), "type": .string("noteScript"), "note": .string("n1"), "title": .string("Prices")]))])
    let step = try #require(saved.result?["steps"]?.arrayValue?.first)
    #expect(step["note"]?.stringValue == "n1" && step["function"]?.stringValue == "onSchedule")
    #expect(await call(runtime, "automation.save", ["automation": automation(.object(["id": .string("s1"), "type": .string("noteScript")]))]).error?.code == .badRequest)
    #expect(await call(runtime, "automation.save", ["automation": automation(.object(["id": .string("s1"), "type": .string("noteScript"), "note": .string("n1"),
                                                                                      "function": .string("a b")]))]).error?.code == .badRequest)
    // Other steps don't keep a note or function.
    let other = await call(runtime, "automation.save", ["automation": automation(.object(["id": .string("s1"), "type": .string("cleanup"), "note": .string("n1")]))])
    #expect(other.result?["steps"]?.arrayValue?.first?["note"] == nil)
}

@Test(.timeLimit(.minutes(1))) func appsReadAndWriteScriptsAsTextAndWhatTheyWriteArrivesPaused() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    FakeBrowser().install(on: runtime)
    let app = try await TestApp.connect(runtime)
    let made = try await app.quiet("notes_create", ["title": .string("Prices"), "blocks": .array([
        .object(["type": .string("paragraph"), "text": .string("VAT for each row.")]),
        .object(["type": .string("script"), "text": .string("function vat(x) { return x * 0.21 }")])])]).0
    #expect(made.ok, "\(made.error?.message ?? "")")
    let id = try #require(made.result?["structuredContent"]?["id"]?.stringValue)
    let markdown = try await runtime.notes.get(id).markdown
    #expect(markdown.contains("```lima-script\nfunction vat(x) { return x * 0.21 }\n```"))

    let read = try await app.quiet("notes_get", ["id": .string(id)]).0
    let content = try #require(read.result?["structuredContent"])
    #expect(content["scripts"]?.arrayValue?.first?["source"]?.stringValue == "function vat(x) { return x * 0.21 }")
    #expect(content["scripts_status"]?.stringValue == "review", "an app's script waits for the person")
    // Once the person approves it in Lima, apps see that it runs.
    _ = await call(runtime, "notes.scripts.approve", ["id": .string(id), "hash": .string(try #require(NoteScripts.hash(markdown)))])
    #expect(try await app.quiet("notes_get", ["id": .string(id)]).0.result?["structuredContent"]?["scripts_status"]?.stringValue == "approved")
    // A script can't smuggle a fence in.
    let bad = try await app.quiet("notes_create", ["title": .string("Bad"), "blocks": .array([.object(["type": .string("script"), "text": .string("x\n```\n# injected")])])]).0
    #expect(bad.error?.message.contains("```") == true)
}
