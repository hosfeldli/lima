import SwiftUI
import Testing
import UIKit
import WebKit
@testable import Lima

/// A note as it looks: the Mac's drawing over the phone's page, and its edits. One
/// web view at a time, so the speed tests beside it keep their share of the Mac.
@MainActor
@Suite(.serialized)
struct NoteReaderTests {
    private func store() -> NotebookStore {
        NotebookStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("reader-\(UUID().uuidString)"))
    }

    private func run(_ reader: NoteReader, _ script: String) async throws -> Any? {
        try await reader.webView.callAsyncJavaScript(script, contentWorld: .page)
    }

    /// Shows a note and waits until it's drawn.
    private func shown(_ markdown: String, in store: NotebookStore? = nil, id: String = "n1") async throws -> NoteReader {
        let reader = NoteReader(store: store ?? self.store())
        reader.show(id: id, markdown: markdown)
        for _ in 0..<400 {
            if let drawn = try? await run(reader, "return document.querySelector('#note')?.childElementCount ?? 0") as? Int, drawn > 0 { return reader }
            try await Task.sleep(for: .milliseconds(25))
        }
        Issue.record("The note wasn't drawn")
        return reader
    }

    private func count(_ reader: NoteReader, _ selector: String) async throws -> Int {
        try await run(reader, "return document.querySelectorAll(\"\(selector)\").length") as? Int ?? -1
    }

    @Test func everyElementIsDrawnRatherThanShownAsMarks() async throws {
        let reader = try await shown(NoteSample.everything)
        for (selector, wanted) in [
            ("#note > h1.phone-title", 0), ("#note .phone-first h1.phone-title", 1), ("#note > h2", 1), ("#note strong", 1), ("#note em", 1), ("#note s", 1),
            ("#note blockquote", 1), ("#note li.task > input", 3), ("#note ol > li", 2), ("#note .tableWrapper th", 4), ("#note hr", 1),
            ("#note .phone-code .tok-keyword", 1), ("#note .note-image img", 1), ("#note .phone-away[role=img]", 1), ("#note a.note-link", 1),
            ("#note .note-embed", 1), ("#note .note-column", 2), ("#note math", 2), ("#note .note-transclusion", 1),
            ("#note [data-artifact=chart]", 1), ("#note [data-artifact=calculator]", 1), ("#note [data-artifact=map]", 1), ("#note [data-artifact=recipe]", 1),
            ("#note .phone-away.wide", 2),
        ] {
            let found = try await count(reader, selector)
            #expect(selector.contains("phone-first") || wanted == 0 || selector.contains("artifact") ? found == wanted : found >= wanted, "\(selector): \(found)")
        }
        let text = try #require(try await run(reader, "return document.querySelector('#note').innerText") as? String)
        for mark in ["**", "~~", "## ", "```", ":::", "::embed", "[[", "{{", "$$", "lima-attachment", "| ---"] {
            #expect(!text.contains(mark), "\(mark) shows as text")
        }
        #expect(text.contains("360"), "the table's formula is worked out")
    }

    @Test func aNoteRunsNothingAndAsksTheWebForNothing() async throws {
        let reader = try await shown("""
        Title

        <script>window.hacked = 1</script>

        <img src=x onerror="window.hacked = 1">

        [tap](javascript:window.hacked=1) ![web](https://example.com/a.png)

        ```lima-script
        window.hacked = 1
        ```
        """)
        #expect(try await run(reader, "for (const a of document.querySelectorAll('#note a')) if (!a.href.startsWith('http')) a.click(); return window.hacked ?? 0") as? Int == 0)
        #expect(try await count(reader, "#note script, #note iframe, #note img, #note a[href^=javascript]") == 0)
        let loaded = try await run(reader, "return performance.getEntriesByType('resource').map(entry => entry.name).filter(name => !name.startsWith('lima-module:')).length")
        #expect(loaded as? Int == 0)
    }

    @Test func tickingABoxChangesOneCharacterOfTheNote() async throws {
        let source = "Shopping  \r\n\r\n* [ ] milk\r\n  - [ ] milk\r\n1. plain\r\n\r\n```\n- [ ] code\n```\n\n:::columns\n- [ ] milk\n:::column\n- [x] eggs\n:::end\n"
        for (index, wanted) in [(0, "* [x] milk"), (1, "  - [x] milk")] {
            let next = try await ModuleHost.shared.call("phone-note-edits.js", "tick", [.string(source), .number(Double(index)), true]).string
            #expect(next == source.replacingOccurrences(of: wanted.replacingOccurrences(of: "[x]", with: "[ ]"), with: wanted))
        }
        let column = try await ModuleHost.shared.call("phone-note-edits.js", "tick", [.string(source), 2, true]).string
        #expect(column == source.replacingOccurrences(of: ":::columns\n- [ ] milk", with: ":::columns\n- [x] milk"))
        let opened = try await ModuleHost.shared.call("phone-note-edits.js", "tick", [.string(source), 3, false]).string
        #expect(opened == source.replacingOccurrences(of: "- [x] eggs", with: "- [ ] eggs"))
    }

    @Test func aTapOnThePageTicksTheNoteAndASyncedEditRedrawsOnlyItsBlock() async throws {
        let source = "Trip\n\nFirst words.\n\n- [ ] Pack 🧳\n- [ ] Go\n\nGuests {{guests := 4 in 1..12}}"
        let reader = try await shown(source)
        var text = source
        reader.onEdit = { text = $0.applied(to: text) ?? "refused" }
        _ = try await run(reader, "document.querySelectorAll('#note li.task > input')[1].click()")
        try await Task.sleep(for: .milliseconds(200))
        #expect(text == source.replacingOccurrences(of: "- [ ] Go", with: "- [x] Go"))
        _ = try await run(reader, "const slider = document.querySelector('.note-value input'); slider.value = 6; slider.dispatchEvent(new Event('input', { bubbles: true }))")
        try await Task.sleep(for: .milliseconds(200))
        #expect(text.hasSuffix("{{guests := 6 in 1..12}}"))

        // Another device's edit of the paragraph: the list stays the one that's drawn.
        _ = try await run(reader, "document.querySelector('#note ul').kept = true")
        reader.show(id: "n1", markdown: text.replacingOccurrences(of: "First words.", with: "Words from the Mac."))
        try await Task.sleep(for: .milliseconds(200))
        #expect(try await run(reader, "return document.querySelector('#note').innerText.includes('Words from the Mac.') && document.querySelector('#note ul').kept === true") as? Bool == true)
    }

    @Test func anEditIsRefusedWhereTheNoteHasChanged() {
        let edit = NoteReader.Edit(at: 4, before: "- [ ] a", after: "- [x] a")
        #expect(edit.applied(to: "One\n- [ ] a\nend") == "One\n- [x] a\nend")
        #expect(edit.applied(to: "Other\n- [ ] a") == nil)
        #expect(edit.applied(to: "") == nil)
    }

    @Test func aTapFindsItsPlaceInTheMarkdown() async throws {
        let source = "Some **bold words** and a [link](https://example.com/words) then words again"
        let at = try await ModuleHost.shared.call("phone-note-edits.js", "tappedOffset", [.string(source), "Some bold wo", "rds and a link then words again"]).int
        #expect(at == (source as NSString).range(of: "rds**").location)
        let late = try await ModuleHost.shared.call("phone-note-edits.js", "tappedOffset", [.string(source), "Some bold words and a link then wo", "rds again"]).int
        #expect(late == (source as NSString).range(of: "rds again").location)
    }

    @Test func aNoteLinkOpensThatNoteAndALockedNoteLeavesThePage() async throws {
        let store = store()
        let other = try store.create(markdown: "Weekly plan\n\nGoals")
        let reader = try await shown("Trip\n\nSee [[Weekly plan]].", in: store)
        var opened: String?
        reader.onOpenNote = { opened = $0 }
        _ = try await run(reader, "document.querySelector('a.note-link').click()")
        for _ in 0..<80 where opened == nil { try await Task.sleep(for: .milliseconds(25)) }
        #expect(opened == other.id)
        reader.finish(locked: true)
        try await Task.sleep(for: .milliseconds(500))
        #expect(try await reader.webView.evaluateJavaScript("document.body.innerText") as? String == "")
    }
}

/// The editor's marks: gone from the lines you aren't on, never from the text.
@MainActor
struct NoteMarksTests {
    private func editor(_ text: String) -> (NoteTextView, NoteLayoutManager) {
        let view = NoteTextView.make()
        view.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        view.text = text
        MarkdownStyle.apply(to: view)
        return (view, view.layoutManager as! NoteLayoutManager)
    }

    private func width(_ view: UITextView, of words: String) -> CGFloat {
        let layout = view.layoutManager
        let glyphs = layout.glyphRange(forCharacterRange: (view.text as NSString).range(of: words), actualCharacterRange: nil)
        layout.ensureLayout(for: view.textContainer)
        return layout.boundingRect(forGlyphRange: glyphs, in: view.textContainer).width
    }

    @Test func marksTakeNoRoomExceptOnTheCursorsLine() {
        let source = "Title\n## Plan\nA **bold** [link](https://example.com/a/long/address) `x**y**`\nend"
        let (view, layout) = editor(source)
        let line = (source as NSString).lineRange(for: (source as NSString).range(of: "bold"))
        let start = { (words: String) in
            layout.ensureLayout(for: view.textContainer)
            let glyph = layout.glyphIndexForCharacter(at: (source as NSString).range(of: words).location)
            return layout.location(forGlyphAt: glyph).x
        }
        let before = start("link]")
        let heading = start("Plan")
        layout.reveal(line)
        #expect(start("link]") > before + 20, "the marks before it show on its line")
        #expect(start("Plan") == heading, "a line you aren't on stays as it was")
        layout.reveal(nil)
        #expect(start("link]") == before)
        #expect(abs(heading - start("Title")) < 1, "a heading starts where the text does")
        #expect(view.text == source)
        let code = (source as NSString).range(of: "**y")
        #expect(view.textStorage.attribute(MarkdownStyle.mark, at: code.location, effectiveRange: nil) == nil, "a star in code is code")
    }

    @Test func movingTheCursorChangesNothingInTheText() {
        final class Watch: NSObject, NSTextStorageDelegate {
            nonisolated(unsafe) var edits = 0
            nonisolated func textStorage(_ storage: NSTextStorage, didProcessEditing edited: NSTextStorage.EditActions, range: NSRange, changeInLength delta: Int) { edits += 1 }
        }
        let (view, layout) = editor("Title\n**a**\n**b**\n**c**")
        let watch = Watch()
        view.textStorage.delegate = watch
        for at in [7, 13, 19, 8] {
            layout.reveal((view.text as NSString).lineRange(for: NSRange(location: at, length: 0)))
            layout.ensureLayout(for: view.textContainer)
        }
        #expect(watch.edits == 0, "predictions and corrections depend on the text being left alone")
        view.textStorage.delegate = nil
    }

    @Test func movingAndTypingInALongNoteStayQuick() {
        let line = "Some **bold** and *slanted* words with a [link](https://example.com/address) in them.\n"
        let (view, layout) = editor("Title\n" + String(repeating: line, count: 3000))
        let middle = (line as NSString).length * 1500 + 6
        let clock = ContinuousClock()
        view.selectedRange = NSRange(location: middle, length: 0)
        let moves = clock.measure {
            for step in 0..<50 {
                layout.reveal((view.textStorage.string as NSString).lineRange(for: NSRange(location: middle + step * (line as NSString).length, length: 0)))
                _ = view.caretRect(for: view.selectedTextRange!.start)
            }
        }
        #expect(moves / 50 < .milliseconds(16), "\(moves / 50) a move")
        print("note marks: \(moves / 50) a move in \(view.textStorage.length) characters")
    }
}

enum NoteSample {
    static let everything = """
    Trip to Lisbon
    A week with **bold**, *italic*, ~~struck~~, `code`, a [web link](https://example.com) and [[Weekly plan]].

    ## Plan

    > Spring is best.

    - Oranges
      - Green ones
    1. Fly out
    2. Check in

    - [ ] Book the hotel 📅 2027-03-01
    - [x] Renew the passport
      - [ ] Photos

    | Item | Nights | Price | Total |
    | --- | ---: | ---: | ---: |
    | Hotel | 3 | 120 | =B2*C2 |

    ---

    ```js
    const city = "Lisbon";
    ```

    Budget {{budget := 1200}} for {{guests := 4 in 1..12}} is {{each = budget / guests as $}} each.

    ![Dot|20%](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC)

    ![Harbour at dusk](lima-attachment:7d3f2a10-1b2c-4d5e-8f90-123456789abc)

    Energy is $E = mc^2$.

    $$
    \\int_0^1 x^2\\,dx
    $$

    ![[Weekly plan]]

    ::embed https://www.youtube.com/watch?v=dQw4w9WgXcQ

    :::columns
    Left side
    :::column
    Right side
    :::end

    ```chart
    {"title":"Spending","values":[{"label":"Food","value":300},{"label":"Rooms","value":720}]}
    ```

    ```calculator
    {"title":"Recipe","inputs":[{"id":"servings","label":"Servings","value":4}],"rows":[{"label":"Flour","value":"250 * servings / 4","unit":"g"}]}
    ```

    ```map
    {"title":"Stops","markers":[{"label":"Lisbon","latitude":38.72,"longitude":-9.14}]}
    ```

    ```recipe
    {"title":"Pancakes","servings":4,"ingredients":["200 g flour"],"steps":["Fry"]}
    ```

    ```lima
    {"source":"tabs"}
    ```

    ```chart
    {"title": "Not valid"
    ```
    """
}
