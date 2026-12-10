import Foundation
import Testing
@testable import LimaNotes

/// The round 8 fixture the editor tests open and save byte for byte
/// (browser/tests/fixtures/notes/canonical-round8.md).
private let round8 = """
# Project review ^intro1

The launch moves to Friday. ^launch

Energy is $E = mc^2$ and prices like $5 and $10 stay as written.

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

![[Weekly plan#^goals1]]

![[Reading list]]

Ask [@Docs](lima-tab:tab-42) about [@Research](lima-folder:folder-7) and [@Weekly plan](lima-note:note-3).

- [ ] Send the deck 📅 2026-12-12
- [x] Book the room ^room12

<!-- lima:table {"columns":{"Status":{"type":"choice","options":["Todo","Doing","Done"]},"Due":{"type":"date"},"Hours":{"type":"number"},"Done":{"type":"checkbox"}},"view":{"kind":"board","by":"Status"}} -->
| Task | Status | Due | Hours | Done |
| --- | --- | --- | ---: | --- |
| Draft | Doing | 2026-12-10 | 3 | [ ] |
| Review | Todo | 2026-12-14 | 1.5 | [x] |

"""

@Test func theFixtureReadsAsItsOutlineAnchorsTasksTablesMathEmbedsAndMentions() {
    let structure = NoteStructure.read(round8)
    #expect(structure.outline == [NoteStructure.Heading(level: 1, text: "Project review", line: 0, anchor: "intro1")])
    #expect(structure.anchors.map(\.id) == ["intro1", "launch", "room12"])
    #expect(structure.anchors[1].text == "The launch moves to Friday.")
    #expect(structure.tasks.map(\.text) == ["Send the deck", "Book the room"])
    #expect(structure.tasks[0].due == "2026-12-12" && !structure.tasks[0].done && structure.tasks[1].done && structure.tasks[1].anchor == "room12")
    #expect(structure.math.map(\.tex) == ["E = mc^2", "\\int_0^1 x^2\\,dx = \\frac{1}{3}"], "prices aren't math")
    #expect(structure.math.map(\.display) == [false, true])
    #expect(structure.embeds == [NoteStructure.Embed(note: "Weekly plan", block: "goals1", line: 10), NoteStructure.Embed(note: "Reading list", block: nil, line: 12)])
    #expect(structure.mentions.map { "\($0.kind):\($0.id):\($0.label)" } == ["tab:tab-42:Docs", "folder:folder-7:Research", "note:note-3:Weekly plan"])
    let table = try! #require(structure.tables.first)
    #expect(table.columns.map(\.type) == ["text", "choice", "date", "number", "checkbox"])
    #expect(table.columns[1].options == ["Todo", "Doing", "Done"])
    #expect(table.view == NoteStructure.TableView(kind: "board", by: "Status"))
    #expect(table.rows == [["Draft", "Doing", "2026-12-10", "3", "[ ]"], ["Review", "Todo", "2026-12-14", "1.5", "[x]"]])
}

@Test func notesFromBeforeRound8ReadAsTheyAlwaysDid() {
    let old = "# Budget\n\nCoffee is $4 and tea $3.\n\nTotal: $$ cash only\n\n| Price | Qty |\n| --- | --- |\n| $5 | 2 |\n\n- [ ] Pay rent\n\n2^10 is 1024 and x ^ y"
    let structure = NoteStructure.read(old)
    #expect(structure.math.isEmpty, "prices and a $$ mid-line stay text")
    #expect(structure.anchors.isEmpty && structure.mentions.isEmpty && structure.embeds.isEmpty)
    #expect(structure.tasks == [NoteStructure.Task(text: "Pay rent", done: false, due: nil, time: nil, line: 10, anchor: nil)])
    #expect(NoteStructure.searchText(old) == old, "search reads old notes exactly as before")
    #expect(NoteStructure.read("Coffee is $4 and tea $3.").math.isEmpty)
}

@Test func searchReadsTheWordsNotTheSyntax() {
    let text = NoteStructure.searchText(round8)
    #expect(text.contains("Ask Docs about Research and Weekly plan."))
    #expect(!text.contains("lima-tab") && !text.contains("lima:table") && !text.contains("^launch"))
    #expect(text.contains("[[Weekly plan#^goals1]]"), "links stay, so backlinks read the same text")
    #expect(Note(title: "x", kind: .classic, markdown: round8).searchableText.contains("Book the room"))
}

@Test func dueDatesTimesAndBadDates() {
    #expect(NoteStructure.taskDue("Call 📅 2026-12-12 9:30") == ("Call", "2026-12-12", "09:30"))
    #expect(NoteStructure.taskDue("Pay due:2026-01-31").due == "2026-01-31")
    #expect(NoteStructure.taskDue("Nope 📅 2026-02-30").due == nil)
    #expect(NoteStructure.inlineMath("a $x$ b $5 and $10, $ y$") == ["x"])
}

// MARK: Templates

@Test func templatesAskEachQuestionOnceAndFillEverythingIn() {
    let template = "# {ask:Client} kickoff\n\nOwner: {ask:Owner=Me}\nPriority: {ask:Priority|High|Low}\n{ask:client} on {date}, due {date+7}; {title}"
    #expect(NoteTemplates.variables(template) == [.init(name: "Client", default: "", choices: []), .init(name: "Owner", default: "Me", choices: []),
                                                  .init(name: "Priority", default: "High", choices: ["High", "Low"])])
    var parts = DateComponents(); parts.year = 2026; parts.month = 12; parts.day = 9; parts.hour = 9
    let now = Calendar(identifier: .gregorian).date(from: parts)!
    let filled = NoteTemplates.fill(template, values: ["CLIENT": "Acme"], title: "Kickoff", now: now, locale: Locale(identifier: "en_US"))
    #expect(filled == "# Acme kickoff\n\nOwner: Me\nPriority: High\nAcme on December 9, 2026, due 2026-12-16; Kickoff")
}

@Test func builtInTemplatesAndTemplateNotesAreListedWithTheirQuestions() {
    var mine = Note(title: "Retro template", kind: .classic, markdown: "## {ask:Sprint}")
    mine.tags = ["template"]
    let all = NoteTemplates.all(notes: [mine, Note(title: "Not one", kind: .classic, markdown: "{ask:X}")])
    #expect(all.filter { $0.source == "builtin" }.map(\.id) == ["meeting", "project", "reading", "budget", "comparison", "kickoff", "planning"])
    let note = try! #require(all.last)
    #expect(note.source == "note" && note.name == "Retro" && note.variables.map(\.name) == ["Sprint"])
    #expect(all.first { $0.id == "kickoff" }?.variables.map(\.name) == ["Client", "Owner"])
}

// MARK: Revisions

@Test func revisionsPairChangedParagraphsAndRestoreJustOne() throws {
    let old = "# Plan\n\nWe launch on Friday.\n\nBudget is small.\n\n```\ncode\n\nmore\n```\n\nOld closing line."
    let now = "# Plan\n\nWe launch on Monday.\n\nA new idea.\n\nBudget is small.\n\n```\ncode\n\nmore\n```"
    let changes = NoteRevisions.changes(from: old, to: now)
    #expect(changes.map(\.kind) == ["changed", "added", "removed"])
    #expect(changes[0].before == "We launch on Friday." && changes[0].after == "We launch on Monday.")
    #expect(changes[2].before == "Old closing line." && changes[2].after == nil)
    #expect(NoteRevisions.paragraphs(old).count == 5, "a code fence with a blank line inside is one paragraph")

    #expect(NoteRevisions.restore(0, from: old, into: now) == now.replacingOccurrences(of: "Monday", with: "Friday"))
    #expect(NoteRevisions.restore(1, from: old, into: now) == now.replacingOccurrences(of: "A new idea.\n\n", with: ""))
    #expect(NoteRevisions.restore(2, from: old, into: now) == now + "\n\nOld closing line.")
    #expect(NoteRevisions.restore(9, from: old, into: now) == nil)
    // A removed paragraph in the middle comes back where it was.
    let middle = NoteRevisions.restore(0, from: "A\n\nB\n\nC\n", into: "A\n\nC\n")
    #expect(middle == "A\n\nB\n\nC\n")
}

// MARK: Typed blocks

@Test func typedBlocksWriteTheNotebooksSyntax() throws {
    let blocks: [NoteBlockInput] = [
        .init(type: "heading", text: "Plan", level: 2, anchor: "plan01"),
        .init(type: "task", text: "Send the deck", due: "2026-12-12", time: "14:30"),
        .init(type: "math", tex: "a^2 + b^2"),
        .init(type: "table", columns: [.init(name: "Task"), .init(name: "Status", type: "choice", options: ["Todo", "Done"]), .init(name: "Hours", type: "number")],
              rows: [["Draft", "Todo", "3"], ["Ship | go", "Done"]], view: .init(kind: "board", by: "Status")),
        .init(type: "embed", note: "Weekly plan", block: "goals1"),
        .init(type: "mention", text: "Ask", kind: "tab", id: "tab-1", label: "Docs"),
        .init(type: "columns", content: ["Left", "Right"]),
    ]
    let markdown = try NoteMarkdownBuilder.markdown(blocks)
    #expect(markdown == """
    ## Plan ^plan01

    - [ ] Send the deck 📅 2026-12-12 14:30

    $$
    a^2 + b^2
    $$

    <!-- lima:table {"columns":{"Hours":{"type":"number"},"Status":{"options":["Todo","Done"],"type":"choice"}},"view":{"by":"Status","kind":"board"}} -->
    | Task | Status | Hours |
    | --- | --- | ---: |
    | Draft | Todo | 3 |
    | Ship \\| go | Done |  |

    ![[Weekly plan#^goals1]]

    Ask [@Docs](lima-tab:tab-1)

    :::columns
    Left
    :::column
    Right
    :::end
    """)
    let read = NoteStructure.read(markdown)
    #expect(read.tables.first?.rows.last == ["Ship | go", "Done", ""])
    #expect(read.tasks.first?.time == "14:30" && read.embeds.count == 1 && read.mentions.count == 1 && read.columns.first?.count == 2)
    let auto = try NoteMarkdownBuilder.markdown([.init(type: "paragraph", text: "Embed me", anchor: "auto")])
    #expect(NoteStructure.read(auto).anchors.count == 1)
    #expect(throws: NoteMarkdownBuilder.Problem.self) { try NoteMarkdownBuilder.markdown([.init(type: "task", text: "x", due: "tomorrow")]) }
    #expect(throws: NoteMarkdownBuilder.Problem.self) { try NoteMarkdownBuilder.markdown([.init(type: "table", columns: [.init(name: "A")], view: .init(kind: "board", by: "Nope"))]) }
    #expect(throws: NoteMarkdownBuilder.Problem.self) { try NoteMarkdownBuilder.markdown([.init(type: "sparkle")]) }
}

// MARK: Backlinks

@Test func backlinksCountLinksEmbedsAndMentionsWithTheirLine() {
    let target = Note(id: "t", title: "Weekly plan", kind: .classic, markdown: "Goals ^goals1")
    let linker = Note(id: "a", title: "A", kind: .classic, markdown: "- See [[Weekly plan]] today")
    let embedder = Note(id: "b", title: "B", kind: .classic, markdown: "![[Weekly plan#^goals1]]")
    let mentioner = Note(id: "c", title: "C", kind: .classic, markdown: "Ask [@Plan](lima-note:t) ^m1")
    let other = Note(id: "d", title: "D", kind: .classic, markdown: "[[Something else]]")
    let found = NoteRelations.backlinks(to: target, among: [target, linker, embedder, mentioner, other])
    #expect(found.map(\.noteId) == ["a", "b", "c"])
    #expect(found.map(\.via) == ["link", "embed", "mention"])
    #expect(found[0].context == "See [[Weekly plan]] today")
    #expect(found[2].context == "Ask Plan")
    #expect(NoteRelations.links(in: "![[Weekly plan#^goals1]] and [[Other|words]]") == ["Weekly plan", "Other"])
    let related = NoteRelations.related(to: target, among: [target, mentioner], explicit: [])
    #expect(related.first?.linksHere == true, "a mention links here too")
}
