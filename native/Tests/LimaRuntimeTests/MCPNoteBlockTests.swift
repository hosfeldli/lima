import Foundation
import Testing
import LimaNotes
@testable import LimaProtocol
@testable import LimaRuntime

/// The round 8 note constructs over MCP: each new tool, the new fields on
/// notes_get, notes_create and notes_append, and the Notebook's own methods
/// (Today's due tasks, Reminders, the paragraph restore) that share them.

private func app() async throws -> (Runtime, TestApp, URL) {
    let (runtime, dir) = try await openRuntime()
    FakeBrowser().install(on: runtime)
    return (runtime, try await TestApp.connect(runtime), dir)
}

private func data(_ response: BridgeResponse) -> JSONValue {
    #expect(response.ok, "\(response.error?.message ?? "")")
    return response.result?["structuredContent"] ?? .null
}

private let plan = """
# Weekly plan ^top001

## Goals ^goals1

Ship the beta. ^beta01

- [ ] Send the deck 📅 2026-12-12 14:00
- [ ] Book travel 📅 2027-01-05
- [x] Draft 📅 2026-12-01
- [ ] Someday

$$
a^2 + b^2 = c^2
$$
"""

@Test(.timeLimit(.minutes(1))) func appsReadTheOutlineStructureAndTasks() async throws {
    let (runtime, app, dir) = try await app()
    defer { try? FileManager.default.removeItem(at: dir) }
    let note = try await runtime.notes.create(title: "Weekly plan", kind: .classic, markdown: plan)

    let outline = data(try await app.quiet("notes_outline", ["id": .string(note.id)]).0)
    #expect(outline["headings"]?.arrayValue?.map { $0["text"]?.stringValue ?? "" } == ["Weekly plan", "Goals"])
    #expect(outline["blocks"]?.arrayValue?.map { $0["id"]?.stringValue ?? "" } == ["top001", "goals1", "beta01"])

    let read = try await app.quiet("notes_get", ["id": .string(note.id), "structure": .bool(true)]).0
    let structure = data(read)["structure"]
    #expect(structure?["tasks"]?.arrayValue?.count == 4 && structure?["math"]?.arrayValue?.first?["display"] == .bool(true))
    #expect(TestApp.text(read).contains("Structure: {"), "clients that read only text see it too")
    #expect(data(try await app.quiet("notes_get", ["id": .string(note.id)]).0)["structure"] == nil, "only when asked")

    let due = data(try await app.quiet("notes_tasks", ["due_before": .string("2026-12-31")]).0)
    #expect(due["tasks"]?.arrayValue?.map { $0["text"]?.stringValue ?? "" } == ["Send the deck"])
    #expect(due["tasks"]?.arrayValue?.first?["time"]?.stringValue == "14:00" && due["tasks"]?.arrayValue?.first?["noteTitle"]?.stringValue == "Weekly plan")
    let all = data(try await app.quiet("notes_tasks", ["id": .string(note.id), "include_done": .bool(true), "include_undated": .bool(true)]).0)
    #expect(all["tasks"]?.arrayValue?.map { $0["text"]?.stringValue ?? "" } == ["Draft", "Send the deck", "Book travel", "Someday"])
    #expect(try await app.quiet("notes_tasks", ["due_after": .string("next week")]).0.error?.message.contains("2026-12-31") == true)
}

@Test(.timeLimit(.minutes(1))) func appsCreateTypedTablesTasksMathEmbedsAndMentionsAsBlocks() async throws {
    let (runtime, app, dir) = try await app()
    defer { try? FileManager.default.removeItem(at: dir) }
    let blocks: [JSONValue] = [
        .object(["type": .string("heading"), "text": .string("Launch"), "anchor": .string("launch")]),
        .object(["type": .string("task"), "text": .string("Write the post"), "due": .string("2026-12-20")]),
        .object(["type": .string("table"), "columns": .array([
            .object(["name": .string("Task")]), .object(["name": .string("Status"), "type": .string("choice"), "options": .array([.string("Todo"), .string("Done")])]),
            .object(["name": .string("Due"), "type": .string("date")])]),
                 "rows": .array([.array([.string("Post"), .string("Todo"), .string("2026-12-20")])]),
                 "view": .object(["kind": .string("calendar"), "by": .string("Due")])]),
        .object(["type": .string("math"), "tex": .string("\\frac{1}{2}")]),
        .object(["type": .string("mention"), "text": .string("See"), "kind": .string("tab"), "id": .string("t1"), "label": .string("Lima on GitHub")]),
        .object(["type": .string("columns"), "content": .array([.string("Left"), .string("Right")])]),
    ]
    let made = data(try await app.quiet("notes_create", ["title": .string("Launch"), "blocks": .array(blocks)]).0)
    let id = try #require(made["id"]?.stringValue)
    let structure = NoteStructure.read(try await runtime.notes.get(id).markdown)
    #expect(structure.anchors.map(\.id) == ["launch"] && structure.tasks.first?.due == "2026-12-20")
    #expect(structure.tables.first?.view.kind == "calendar" && structure.tables.first?.view.by == "Due")
    #expect(structure.tables.first?.columns.map(\.type) == ["text", "choice", "date"])
    #expect(structure.math.first?.tex == "\\frac{1}{2}" && structure.mentions.first?.id == "t1" && structure.columns.first?.count == 2)

    // An embed of that heading, appended to another note.
    let other = try await runtime.notes.create(title: "Index", kind: .classic, markdown: "Start")
    #expect(try await app.quiet("notes_append", ["id": .string(other.id), "blocks": .array([
        .object(["type": .string("embed"), "note": .string("Launch"), "block": .string("launch")]),
        .object(["type": .string("paragraph"), "text": .string("Embed me"), "anchor": .string("auto")])])]).0.ok)
    let appended = try await runtime.notes.get(other.id).markdown
    #expect(appended.hasPrefix("Start\n\n![[Launch#^launch]]\n\nEmbed me ^"))
    // Bad blocks say what's wrong and change nothing.
    let bad = try await app.quiet("notes_append", ["id": .string(other.id), "blocks": .array([.object(["type": .string("task"), "text": .string("x"), "due": .string("soon")])])]).0
    #expect(bad.error?.message.contains("due must be a date") == true)
    #expect(try await app.quiet("notes_append", ["id": .string(other.id)]).0.error?.message.contains("give markdown, blocks or both") == true)
    #expect(try await runtime.notes.get(other.id).markdown == appended)
    let rows = try await app.quiet("notes_append", ["id": .string(other.id), "blocks": .array([.object(["type": .string("table"), "columns": .array([.object(["name": .string("A")])]),
                                                                                                    "rows": .array([.string("not a row")])])])]).0
    #expect(rows.error?.message.contains("list of lists of strings") == true)
}

@Test(.timeLimit(.minutes(1))) func appsListTemplatesAndCreateFromOneWithVariables() async throws {
    let (runtime, app, dir) = try await app()
    defer { try? FileManager.default.removeItem(at: dir) }
    var mine = try await runtime.notes.create(title: "Retro template", kind: .classic, markdown: "## Sprint {ask:Sprint}\n\n- [ ] Follow up 📅 {date+1}")
    mine = try await runtime.notes.apply([.setTags(["template"])], to: mine.id, author: .user)
    let templates = data(try await app.quiet("notes_templates").0)["templates"]?.arrayValue ?? []
    #expect(templates.contains { $0["id"]?.stringValue == "kickoff" && $0["variables"]?.arrayValue?.count == 2 })
    #expect(templates.contains { $0["id"]?.stringValue == mine.id && $0["source"]?.stringValue == "note" })

    let kickoff = data(try await app.quiet("notes_create", ["title": .string("Acme kickoff"), "template": .string("kickoff"),
                                                            "variables": .array([.object(["name": .string("Client"), "value": .string("Acme")])])]).0)
    let text = try await runtime.notes.get(try #require(kickoff["id"]?.stringValue)).markdown
    #expect(text.hasPrefix("# Acme kickoff\n\nDate: ") && text.contains("Owner: Me") && text.contains("Send the summary to Acme 📅 20"))
    let retro = data(try await app.quiet("notes_create", ["title": .string("Retro 12"), "template": .string(mine.id), "variables": .array([.object(["name": .string("sprint"), "value": .string("12")])]),
                                                          "markdown": .string("Extra")]).0)
    let retroText = try await runtime.notes.get(try #require(retro["id"]?.stringValue)).markdown
    #expect(retroText.hasPrefix("## Sprint 12\n\n- [ ] Follow up 📅 20") && retroText.hasSuffix("\n\nExtra"))
    let plain = try await runtime.notes.create(title: "Plain", kind: .classic, markdown: "x")
    #expect(try await app.quiet("notes_create", ["title": .string("Y"), "template": .string(plain.id)]).0.error?.message.contains("isn't a template") == true)
}

@Test(.timeLimit(.minutes(1))) func appsSeeBacklinksFromLinksEmbedsAndMentions() async throws {
    let (runtime, app, dir) = try await app()
    defer { try? FileManager.default.removeItem(at: dir) }
    let target = try await runtime.notes.create(title: "Weekly plan", kind: .classic, markdown: "Goals ^goals1")
    _ = try await runtime.notes.create(title: "Monday", kind: .classic, markdown: "- Read [[Weekly plan]] first")
    _ = try await runtime.notes.create(title: "Board", kind: .classic, markdown: "![[Weekly plan#^goals1]]")
    _ = try await runtime.notes.create(title: "Chat", kind: .classic, markdown: "Ask about [@the plan](lima-note:\(target.id))")
    let links = data(try await app.quiet("notes_backlinks", ["id": .string(target.id)]).0)["backlinks"]?.arrayValue ?? []
    #expect(Set(links.map { "\($0["title"]?.stringValue ?? ""):\($0["via"]?.stringValue ?? "")" }) == ["Monday:link", "Board:embed", "Chat:mention"])
    #expect(links.first { $0["title"]?.stringValue == "Monday" }?["context"]?.stringValue == "Read [[Weekly plan]] first")
    // The Notebook's panel reads the same list.
    let panel = await call(runtime, "notes.backlinks", ["id": .string(target.id)])
    #expect(panel.result?.arrayValue?.count == 3)
    #expect(await call(runtime, "notes.backlinks", ["id": .string(target.id)], origin: .mcp).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func appsCompareRevisionsAndRestoreOneParagraph() async throws {
    let (runtime, app, dir) = try await app()
    defer { try? FileManager.default.removeItem(at: dir) }
    await runtime.notes.setVersionGap(0)
    var note = try await runtime.notes.create(title: "Plan", kind: .classic, markdown: "# Plan\n\nWe launch on Friday.\n\nBudget is small.")
    note = try await runtime.notes.apply([.setMarkdown("# Plan\n\nWe launch on Monday.\n\nBudget is small.\n\nA new idea.")], to: note.id, author: .user)
    let versions = data(try await app.quiet("notes_revisions", ["id": .string(note.id)]).0)["versions"]?.arrayValue ?? []
    let revision = try #require(versions.first?["revision"])
    let compared = data(try await app.quiet("notes_revisions", ["id": .string(note.id), "revision": revision]).0)
    let changes = compared["changes"]?.arrayValue ?? []
    #expect(changes.map { $0["kind"]?.stringValue ?? "" } == ["changed", "added"])
    #expect(changes.first?["before"]?.stringValue == "We launch on Friday.")

    // A stale base revision is refused; the right one restores only that paragraph.
    let stale = try await app.quiet("notes_restore_paragraph", ["id": .string(note.id), "revision": revision, "change": .number(0), "base_revision": .number(0)]).0
    #expect(stale.error?.message.contains("notes_revisions") == true)
    #expect(try await app.quiet("notes_restore_paragraph", ["id": .string(note.id), "revision": revision, "change": .number(0), "base_revision": compared["revision"]!]).0.ok)
    #expect(try await runtime.notes.get(note.id).markdown == "# Plan\n\nWe launch on Friday.\n\nBudget is small.\n\nA new idea.")
    // The user can undo it.
    let activity = await runtime.mcpAccess.activity(connection: nil, limit: 5).first { $0.tool == "notes_restore_paragraph" && $0.result == "done" }
    #expect(activity?.undo?["markdown"]?.stringValue?.contains("Monday") == true)
    #expect(MCPTools.tool("notes_restore_paragraph")?.kind == .create && MCPTools.tool("notes_revisions")?.kind == .read)

    // The Notebook's Version History uses the same pieces.
    let diff = await call(runtime, "notes.revisionDiff", ["id": .string(note.id), "revision": revision])
    #expect(diff.result?.arrayValue?.map { $0["kind"]?.stringValue ?? "" } == ["added"])
    let restored = await call(runtime, "notes.restoreParagraph", ["id": .string(note.id), "revision": revision, "change": .number(0)])
    #expect(restored.ok && restored.result?["markdown"]?.stringValue == "# Plan\n\nWe launch on Friday.\n\nBudget is small.")
}

/// Reminders as macOS would answer: asked once, then whatever you chose.
final class FakeReminders: RemindersSink, @unchecked Sendable {
    private let lock = NSLock()
    var state: String
    var answer: String
    var added: [(title: String, due: DateComponents?)] = []
    var asked = 0
    init(state: String, answer: String) { self.state = state; self.answer = answer }
    func access() -> String { lock.withLock { state } }
    func requestAccess() async -> String { lock.withLock { asked += 1; if state == "notDetermined" { state = answer }; return state } }
    func add(title: String, notes: String?, due: DateComponents?, alarm: Date?) throws -> String { lock.withLock { added.append((title, due)) }; return "Reminders" }
}

@Test(.serialized, arguments: ["fullAccess", "denied"])
func aTaskGoesToRemindersOnlyAfterMacOSSaysYes(_ answer: String) async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir); RemindersGate.shared.sink = EventKitReminders() }
    let fake = FakeReminders(state: "notDetermined", answer: answer)
    RemindersGate.shared.sink = fake
    let note = try await runtime.notes.create(title: "Plan", kind: .classic, markdown: plan)
    let task = try #require(NoteStructure.read(plan).tasks.first)
    let result = await call(runtime, "notes.tasks.remind", ["id": .string(note.id), "line": .number(Double(task.line))])
    #expect(result.ok && fake.asked == 1, "macOS's prompt shows once, when you ask")
    if answer == "fullAccess" {
        #expect(result.result?["added"] == .bool(true) && fake.added.first?.title == "Send the deck")
        #expect(fake.added.first?.due?.day == 12 && fake.added.first?.due?.hour == 14)
    } else {
        #expect(result.result?["added"] == .bool(false) && result.result?["message"]?.stringValue?.contains("System Settings") == true && fake.added.isEmpty)
        // Lima never asks again itself.
        _ = await call(runtime, "notes.tasks.remind", ["id": .string(note.id), "line": .number(Double(task.line))])
        #expect(fake.asked == 1)
    }
    #expect(await call(runtime, "notes.tasks.remind", ["id": .string(note.id), "line": .number(1)]).error?.message.contains("isn't in the note") == true)
    #expect(await call(runtime, "notes.tasks.remind", ["id": .string(note.id), "line": .number(Double(task.line))], origin: .mcp).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func todayListsDueTasksFromUnlockedNotesOnly() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = try await runtime.notes.create(title: "Plan", kind: .classic, markdown: plan)
    let trashed = try await runtime.notes.create(title: "Old", kind: .classic, markdown: "- [ ] Gone 📅 2026-12-10")
    try await runtime.notes.trash(trashed.id)
    let due = await call(runtime, "notes.tasks", ["to": .string("2026-12-31")])
    #expect(due.result?.arrayValue?.map { $0["text"]?.stringValue ?? "" } == ["Send the deck"])
    #expect(await call(runtime, "notes.tasks", [:], origin: .mcp).error?.code == .notAuthorized)
}

@Test func theNewToolsOnlyReadOrChangeNoteText() {
    for name in ["notes_outline", "notes_backlinks", "notes_tasks", "notes_templates", "notes_revisions"] {
        let tool = MCPTools.tool(name)
        #expect(tool?.kind == .read && tool?.hints.readOnly == true, "\(name)")
    }
    #expect(MCPTools.tool("notes_restore_paragraph")?.grant == .notesWrite)
    #expect(MCPTools.tool("notes_create")?.properties["blocks"] != nil && MCPTools.tool("notes_append")?.properties["blocks"] != nil)
    #expect(MCPTools.tool("notes_get")?.output?["properties"]?["structure"] != nil)
}
