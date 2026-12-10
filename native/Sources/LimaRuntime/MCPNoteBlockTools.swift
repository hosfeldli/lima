import Foundation
import LimaNotes
import LimaProtocol

/// The Notebook's round 8 constructs for apps over MCP: everything a person
/// can make in a note (tasks with due dates, block ids and live embeds,
/// math, mentions, columns, typed tables and their views, templates) an app
/// can read and create, and the reverse (docs/architecture/notes-canvas-parity.md).
/// These only read notes or change their text; none controls the browser.
extension MCPTools {
    static let noteDialect = "Lima's Markdown also holds: tasks with due dates (- [ ] Call Sam 📅 2026-12-12 or 📅 2026-12-12 14:00), "
        + "block ids at the end of a line (Weekly goals ^ab12cd), live embeds of another note's block on their own line (![[Note title#^ab12cd]], edited in both places) or of a whole note (![[Note title]]), "
        + "display math ($$ on its own line, TeX, $$) and inline math ($x^2$), mentions ([@Title](lima-tab:ID), lima-folder:ID or lima-note:ID, with ids from tabs_list, folders_list or notes_list), "
        + "columns (:::columns, :::column between, :::end), and typed tables: a line <!-- lima:table {\"columns\":{\"Status\":{\"type\":\"choice\",\"options\":[\"Todo\",\"Done\"]},\"Due\":{\"type\":\"date\"}},\"view\":{\"kind\":\"board\",\"by\":\"Status\"}} --> "
        + "right above a Markdown table (types text, number, date, choice, checkbox with [x] or [ ]; views table, list, board, calendar). "
        + "Note scripts are ```lima-script code blocks (JavaScript run in Lima's sandbox: functions become table formulas like =vat(B2), render() returns controls). "
        + "An app can write them, but they arrive paused: they run only after the user reviews the code and its permissions in Lima."

    /// One typed block, as `blocks` takes it (NoteMarkdownBuilder).
    static let blockSchema: JSONValue = .object([
        "type": .string("object"),
        "description": .string("A block written as the Notebook writes it."),
        "properties": .object([
            "type": string("What kind of block.", ["paragraph", "heading", "task", "list", "quote", "code", "math", "table", "columns", "embed", "mention", "divider", "script"]),
            "text": string("paragraph, heading, task, quote, code: its text. mention: words before the mention. script: the script's JavaScript (it arrives paused until the user reviews it)."),
            "level": integer("heading: 1–6.", minimum: 1, maximum: 6, default: 2),
            "done": boolean("task: already done.", default: false),
            "due": string("task: due date.", examples: ["2026-12-12"]),
            "time": string("task: due time, 24-hour.", examples: ["14:30"]),
            "items": .object(["type": .string("array"), "items": .object(["type": .string("string")]), "description": .string("list: its items.")]),
            "ordered": boolean("list: numbered.", default: false),
            "language": string("code: its language, such as swift or python."),
            "tex": string("math: TeX, shown as display math.", examples: ["\\frac{a}{b}"]),
            "columns": .object(["type": .string("array"), "description": .string("table: its columns, in order."), "items": .object([
                "type": .string("object"),
                "properties": .object(["name": string("The header."), "type": string("The column's type.", ["text", "number", "date", "choice", "checkbox"]),
                                       "options": .object(["type": .string("array"), "items": .object(["type": .string("string")]), "description": .string("choice: the choices.")])]),
                "required": .array([.string("name")]),
            ])]),
            "rows": .object(["type": .string("array"), "items": .object(["type": .string("array"), "items": .object(["type": .string("string")])]),
                             "description": .string("table: rows of cells, in column order. Dates as 2026-12-12, checkboxes as [x] or [ ].")]),
            "view": .object(["type": .string("object"), "description": .string("table: how it shows, {\"kind\": \"board\", \"by\": \"Status\"}. kind is table, list, board (by a choice column) or calendar (by a date column).")]),
            "filter": .object(["type": .string("object"), "description": .string("table: rows to show, {\"column\": \"Status\", \"op\": \"is not\", \"value\": \"Done\"}. op is one of \(NoteStructure.filterOps.joined(separator: ", ")).")]),
            "content": .object(["type": .string("array"), "items": .object(["type": .string("string")]), "description": .string("columns: Markdown for each of 2 or 3 columns.")]),
            "note": string("embed: the title of the note to embed."),
            "block": string("embed: the block id in that note (from notes_outline); leave it out to embed the whole note."),
            "kind": string("mention: what it mentions.", ["tab", "folder", "note"]),
            "id": string("mention: the id from tabs_list, folders_list or notes_list."),
            "label": string("mention: the title to show."),
            "anchor": string("A block id other notes can embed this by: 2–40 letters, digits or dashes, or \"auto\" for a new one."),
        ]),
        "required": .array([.string("type")]),
    ])
    static let blocksProperty: JSONValue = .object(["type": .string("array"), "items": blockSchema, "maxItems": .number(200),
                                                   "description": .string("Typed blocks, added after any markdown. Use them to make tasks with due dates, typed tables with views, math, embeds, mentions and columns without writing the syntax.")])

    /// Markdown for a call's `blocks`, or "".
    static func blocksMarkdown(_ call: MCPCall, existing: String = "") throws -> String {
        guard let value = call.arguments["blocks"], value != .null else { return "" }
        do { return try NoteMarkdownBuilder.markdown(try value.decode(as: [NoteBlockInput].self), existing: existing) }
        catch let problem as NoteMarkdownBuilder.Problem { throw BridgeError(.badRequest, "invalid blocks: \(problem.description)") }
        catch let error as BridgeError { throw error }
        catch { throw BridgeError(.badRequest, "invalid blocks: each needs a type, and fields of the right kind. See the tool's inputSchema.") }
    }

    // MARK: Output shapes

    static let headingOutput = out(["level": type("integer"), "text": type("string"), "line": type("integer"), "anchor": type("string", nullable: true)], required: ["level", "text", "line"])
    static let anchorOutput = out(["id": type("string"), "text": type("string"), "line": type("integer")], required: ["id", "text", "line"])
    static let taskOutput = out(["text": type("string"), "done": type("boolean"), "due": type("string", nullable: true), "time": type("string", nullable: true),
                                 "line": type("integer"), "anchor": type("string", nullable: true)], required: ["text", "done", "line"])
    static let structureOutput = out([
        "outline": array(headingOutput), "anchors": array(anchorOutput), "tasks": array(taskOutput),
        "tables": array(out(["line": type("integer"), "columns": array(out(["name": type("string"), "type": type("string"), "options": .object(["type": .array([.string("array"), .string("null")])])], required: ["name", "type"])),
                             "rows": array(array(type("string"))), "view": out(["kind": type("string"), "by": type("string", nullable: true)], required: ["kind"]),
                             "filter": .object(["type": .array([.string("object"), .string("null")])])], required: ["line", "columns", "rows", "view"])),
        "math": array(out(["tex": type("string"), "display": type("boolean"), "line": type("integer")], required: ["tex", "display", "line"])),
        "embeds": array(out(["note": type("string"), "block": type("string", nullable: true), "line": type("integer")], required: ["note", "line"])),
        "mentions": array(out(["kind": type("string"), "id": type("string"), "label": type("string"), "line": type("integer")], required: ["kind", "id", "label", "line"])),
        "columns": array(out(["line": type("integer"), "count": type("integer")], required: ["line", "count"])),
        "code": array(out(["language": type("string"), "line": type("integer"), "lines": type("integer")], required: ["language", "line", "lines"])),
    ], required: ["outline", "anchors", "tasks", "tables", "math", "embeds", "mentions", "columns", "code"])
    static let dueTaskOutput = out(["noteId": type("string"), "noteTitle": type("string"), "text": type("string"), "done": type("boolean"),
                                    "due": type("string", nullable: true), "time": type("string", nullable: true), "line": type("integer"),
                                    "anchor": type("string", nullable: true)], required: ["noteId", "noteTitle", "text", "done", "line"])
    static let changeOutput = out(["index": type("integer"), "kind": type("string"), "before": type("string", nullable: true),
                                   "after": type("string", nullable: true), "line": type("integer")], required: ["index", "kind", "line"])

    static func dayArgument(_ call: MCPCall, _ key: String) throws -> String? {
        guard let value = call.string(key) else { return nil }
        guard value.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else { throw BridgeError(.badRequest, "\(key) must be a date like 2026-12-31") }
        return value
    }

    // MARK: Tools

    static let noteBlockTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "notes_outline", grant: .notesRead, title: "Read a note's outline",
            description: "A note's headings (level, text, line) and the block ids in it (text ^id) that other notes embed with ![[Title#^id]]. The same outline the Notebook's Outline panel shows.",
            properties: ["id": string("A note id.")], required: ["id"], hints: .read,
            output: out(["id": type("string"), "title": type("string"), "headings": array(headingOutput), "blocks": array(anchorOutput)], required: ["id", "title", "headings", "blocks"])
        ) { call in
            let (note, _) = try await requireNote(call, .notesRead, id: call.string("id") ?? "")
            let structure = NoteStructure.read(note.markdown)
            return MCPResult("\(plural(structure.outline.count, "heading")) and \(plural(structure.anchors.count, "block id")) in \(quoted(note.title)).",
                             ["id": .string(note.id), "title": .string(note.title), "headings": try JSONValue.from(structure.outline), "blocks": try JSONValue.from(structure.anchors)])
        },
        MCPToolDefinition(
            name: "notes_backlinks", grant: .notesRead, title: "Find what links to a note",
            description: "Notes that link to this one ([[Title]]), embed a block of it (![[Title#^id]]) or mention it ([@Title](lima-note:id)), each with the line that does. Only notes in folders the app can read are listed.",
            properties: ["id": string("A note id.")], required: ["id"], hints: .read,
            output: out(["backlinks": array(out(["id": type("string"), "title": type("string"), "folder": type("string"), "via": type("string"),
                                                 "context": type("string", nullable: true)], required: ["id", "title", "via"]))], required: ["backlinks"])
        ) { call in
            let folders = await noteFolders(call)
            let (note, _) = try await requireNote(call, .notesRead, id: call.string("id") ?? "", folders: folders)
            let allowed = await grantedNoteFolders(call, folders: folders)
            let found = NoteRelations.backlinks(to: note, among: await call.runtime.notes.all()).filter { allowed?.contains(folders[$0.noteId] ?? "Notes") ?? true }
            let rows: [JSONValue] = found.map { link in
                .object(["id": .string(link.noteId), "title": .string(link.title), "folder": .string(folders[link.noteId] ?? "Notes"),
                         "via": .string(link.via), "context": link.context.map(JSONValue.string) ?? .null])
            }
            return MCPResult(rows.isEmpty ? "Nothing links to \(quoted(note.title))." : "\(plural(rows.count, "note")) link to \(quoted(note.title)).", ["backlinks": .array(rows)])
        },
        MCPToolDefinition(
            name: "notes_tasks", grant: .notesRead, title: "List tasks",
            description: "To-dos across the user's notes (or in one note), soonest due first: text, done, due date and time, and the note they're in. By default only open tasks with a due date. Add tasks with notes_append (blocks of type task) or by writing - [ ] Task 📅 2026-12-12.",
            properties: ["id": string("Only tasks in this note."),
                         "due_after": string("Only tasks due on or after this date.", examples: ["2026-12-01"]),
                         "due_before": string("Only tasks due on or before this date.", examples: ["2026-12-31"]),
                         "include_done": boolean("Include tasks already done.", default: false),
                         "include_undated": boolean("Include tasks without a due date.", default: false)].merging(paging(limit: 50)) { $1 },
            hints: .read,
            output: out(["tasks": array(dueTaskOutput)].merging(pageOutput) { $1 }, required: ["tasks", "total", "nextCursor"])
        ) { call in
            let from = try dayArgument(call, "due_after"), to = try dayArgument(call, "due_before")
            var only: String?
            var visible: @Sendable (String) -> Bool = { _ in true }
            if let id = call.string("id") {
                let (note, _) = try await requireNote(call, .notesRead, id: id)
                only = note.id
            } else {
                call.target = "tasks"
                visible = try await readableNotes(call).visible
            }
            let tasks = Runtime.dueTasks(in: await call.runtime.notes.all(), from: from, to: to, includeDone: call.bool("include_done", false),
                                         withoutDates: call.bool("include_undated", false), only: only).filter { visible($0.noteId) }
            let page = try page(try tasks.map { try JSONValue.from($0) }, call)
            return MCPResult(tasks.isEmpty ? "No tasks match." : "\(plural(tasks.count, "task"))\(page.range).", ["tasks": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "notes_templates", grant: .notesRead, title: "List note templates",
            description: "Lima's note templates and the user's own (notes tagged template), each with the questions it asks: {ask:Client}, {ask:Owner=Me} or {ask:Priority|High|Low}. {date}, {weekday}, {time}, {title} and {date+7} fill in themselves. Create a note from one with notes_create's template and variables.",
            hints: .read,
            output: out(["templates": array(out(["id": type("string"), "name": type("string"), "source": type("string"), "markdown": type("string"),
                                                 "variables": array(out(["name": type("string"), "default": type("string"), "choices": array(type("string"))], required: ["name", "default", "choices"]))],
                                                required: ["id", "name", "source", "markdown", "variables"]))], required: ["templates"])
        ) { call in
            call.target = "note templates"
            let (_, visible) = try await readableNotes(call)
            let templates = NoteTemplates.all(notes: await call.runtime.notes.all()).filter { $0.source == "builtin" || visible($0.id) }
            return MCPResult("\(plural(templates.count, "template")).", ["templates": try JSONValue.from(templates)])
        },
        MCPToolDefinition(
            name: "notes_revisions", grant: .notesRead, title: "Read a note's earlier versions",
            description: "Without revision: the note's earlier versions, newest first (revision, when, words, who changed it next). With revision: what differs between that version and now, paragraph by paragraph, each change numbered for notes_restore_paragraph.",
            properties: ["id": string("A note id."),
                         "revision": .object(["type": .string("integer"), "minimum": .number(0), "description": .string("A revision from the list, to compare with now.")])],
            required: ["id"], hints: .read,
            output: out(["id": type("string"), "revision": .object(["type": .string("integer"), "description": .string("The note's revision now.")]),
                         "versions": array(out(["revision": type("integer"), "at": type("string"), "words": type("integer"), "replacedBy": type("string")], required: ["revision", "at"])),
                         "changes": array(changeOutput)], required: ["id", "revision"])
        ) { call in
            let (note, _) = try await requireNote(call, .notesRead, id: call.string("id") ?? "")
            guard note.secured != true else { throw BridgeError(.badRequest, "\(quoted(note.title)) is locked; it keeps no earlier versions.") }
            if let revision = call.arguments["revision"]?.intValue {
                let changes: [NoteRevisions.Change]
                do { changes = try await call.runtime.notes.changes(note.id, since: revision) }
                catch { throw BridgeError(.badRequest, "There's no version \(revision) of \(quoted(note.title)). Call notes_revisions without revision for the list.") }
                return MCPResult(changes.isEmpty ? "Version \(revision) reads the same as \(quoted(note.title)) now." : "\(plural(changes.count, "change")) between version \(revision) and now.",
                                 ["id": .string(note.id), "revision": .number(Double(note.revision)), "changes": try JSONValue.from(changes)])
            }
            let versions = try await call.runtime.notes.history(note.id).map { version -> JSONValue in
                .object(["revision": .number(Double(version.revision)), "at": iso(version.at), "words": .number(Double(version.words)), "replacedBy": .string(version.replacedBy)])
            }
            return MCPResult(versions.isEmpty ? "\(quoted(note.title)) has no earlier versions yet." : "\(plural(versions.count, "earlier version")) of \(quoted(note.title)).",
                             ["id": .string(note.id), "revision": .number(Double(note.revision)), "versions": .array(versions)])
        },
        MCPToolDefinition(
            name: "notes_restore_paragraph", grant: .notesWrite, title: "Restore one paragraph",
            description: "Put back one paragraph from an earlier version (a change from notes_revisions): a changed paragraph reads as it did, an added one goes, a removed one comes back. Everything else in the note stays. The user can undo it.",
            properties: ["id": string("A note id."),
                         "revision": .object(["type": .string("integer"), "minimum": .number(0), "description": .string("The earlier version's revision.")]),
                         "change": .object(["type": .string("integer"), "minimum": .number(0), "description": .string("The change's index from notes_revisions.")]),
                         "base_revision": .object(["type": .string("integer"), "minimum": .number(0), "description": .string("The note's revision notes_revisions returned; refused if it changed since.")])],
            required: ["id", "revision", "change"], hints: .change, output: noteRef
        ) { call in
            let (note, folder) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "")
            let changed: Note
            do {
                changed = try await call.runtime.notes.restoreParagraph(note.id, revision: call.int("revision", -1), change: call.int("change", -1),
                                                                        author: .agent("mcp:\(call.connection.id)"), baseRevision: call.arguments["base_revision"]?.intValue)
            } catch let error as NoteEditError {
                throw BridgeError(.badRequest, "\(error.description). Call notes_revisions again for the current changes.")
            }
            call.undo = .object(["kind": .string("note"), "id": .string(note.id), "revision": .number(Double(changed.revision)), "markdown": .string(note.markdown)])
            return MCPResult("Restored one paragraph of \(quoted(changed.title)). The user can undo it in Settings → Integrations.",
                             ["id": .string(note.id), "title": .string(changed.title), "folder": .string(folder), "revision": .number(Double(changed.revision))])
        },
    ]
}
