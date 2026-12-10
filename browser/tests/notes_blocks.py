#!/usr/bin/env python3
"""Round 8's Notebook editing in packaged Lima, by hand: real keys where a
person types, the editor's own handlers where a person drags or clicks.

Block handles (⌘D, ⌥⇧↓, drag to move, ⌥-drag to copy, drop beside for
columns), block ids and live embeds edited in both notes, math typed as
`$…$` and `$$`, code line numbers, typed tables (types, sort, filter, CSV
export, list/board/calendar views), @-mentions of tabs and notes, the ⌘O
switcher, the outline and backlinks pane, a revision diff with one paragraph
restored, Focus Mode and the status line, a template's questions, and due
dates with Send to Reminders (macOS stood in for: once allowed, once denied).

  python3 browser/tests/notes_blocks.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima
from notes_editor import ARROW_DOWN, ENTER, META, Session, check, wait_for

ALT = "\ue00a"
SHIFT = "\ue008"
CONTROL = "\ue009"
SPACE = " "


def note_markdown(session, note_id):
    return session.get(note_id)["markdown"]


def handles(session, failures):
    print("Block handles: duplicate, move, drag, ⌥-drag and columns")
    note = session.create("Blocks", "First\n\nSecond\n\nThird")
    session.open(note["id"], structured=True)
    # ⌘D duplicates the block the cursor is in; ⌥⇧↓ moves it down.
    session.content("""
      const view = page.limaNoteEditor.view;
      const PM = page.LimaProseMirror;
      view.dispatch(view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, 2)));
      view.focus(); return true;""")
    session.keys((META, "d"))
    check(session.markdown() == "First\n\nFirst\n\nSecond\n\nThird", f"⌘D gave {session.markdown()!r}", failures)
    session.keys((ALT, SHIFT, ARROW_DOWN))
    check(session.markdown() == "First\n\nSecond\n\nFirst\n\nThird", f"⌥⇧↓ gave {session.markdown()!r}", failures)
    # The handle's drag: plain moves, ⌥ copies, and a drop at a block's right edge makes columns.
    dropped = session.content("""
      const view = page.limaNoteEditor.view;
      const PM = page.LimaProseMirror;
      const drag = (fromIndex, toIndex, { alt = false, edge = "middle" } = {}) => {
        let from = 0; for (let i = 0; i < fromIndex; i++) from += view.state.doc.child(i).nodeSize;
        let to = 0; for (let i = 0; i < toIndex; i++) to += view.state.doc.child(i).nodeSize;
        const selection = PM.NodeSelection.create(view.state.doc, from);
        view.dispatch(view.state.tr.setSelection(selection));
        view.dragging = { slice: selection.content(), move: true, node: selection };
        const target = view.nodeDOM(to).getBoundingClientRect();
        const x = edge === "right" ? target.right - 4 : edge === "left" ? target.left + 4 : target.left + target.width / 2;
        const event = new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: target.top + target.height / 2 + (edge === "middle" ? target.height / 2 + 2 : 0),
          altKey: alt, dataTransfer: new DataTransfer() });
        view.nodeDOM(to).dispatchEvent(event);
        return page.limaNoteEditor.markdown();
      };
      const copied = drag(0, 3, { alt: true });
      const columns = drag(0, 1, { edge: "right" });
      return { copied, columns };""")
    check(dropped["copied"].count("First") == 3, f"⌥-drag didn't copy: {dropped['copied']!r}", failures)
    check(":::columns" in dropped["columns"] and ":::column\n" in dropped["columns"], f"a drop at the side didn't make columns: {dropped['columns']!r}", failures)
    # The handle's menu offers the block's actions.
    menu = session.content("""
      const handle = document.querySelector(".block-handle");
      const block = page.limaNoteEditor.view.dom.firstElementChild.getBoundingClientRect();
      page.limaNoteEditor.view.dom.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: block.left + 10, clientY: block.top + 4 }));
      handle.click();
      await wait(50);
      const items = [...document.querySelectorAll(".block-menu .fmt-menu-item")].map(item => item.textContent);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      return items;""")
    check(any("Duplicate" in item for item in menu) and any("Copy Embed Link" in item for item in menu), f"the handle's menu: {menu}", failures)


def embeds(session, failures):
    print("Block ids and live embeds, edited in both notes")
    source = session.create("Weekly plan", "# Weekly plan\n\nShip the beta.")
    session.open(source["id"], structured=True)
    anchor = session.content("return page.limaNoteEditor.blocks.anchor(page.limaNoteEditor.view.state.doc.child(0).nodeSize);")
    check(bool(anchor), "Copy Embed Link gave no block id", failures)
    session.flush()
    saved = wait_for(lambda: f"Ship the beta. ^{anchor}" in note_markdown(session, source["id"]), 4)
    check(saved, f"the block id wasn't saved: {note_markdown(session, source['id'])!r}", failures)
    target = session.create("Monday", "")
    session.open(target["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys(f"![[Weekly plan#^{anchor}]]")
    check(session.markdown().strip() == f"![[Weekly plan#^{anchor}]]", f"typing the embed gave {session.markdown()!r}", failures)
    shown = session.content("""
      for (let i = 0; i < 60 && !document.querySelector(".transclusion-text"); i++) await wait(100);
      return document.querySelector(".transclusion-text")?.textContent.trim() ?? document.querySelector(".note-transclusion")?.textContent;""")
    check(shown == "Ship the beta.", f"the embed shows {shown!r}", failures)
    # Editing it here changes the source note.
    session.content("""
      document.querySelector(".transclusion-text").click();
      await wait(50);
      const input = document.querySelector(".transclusion-input");
      input.value = "Ship the beta on Friday.";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
      return true;""")
    changed = wait_for(lambda: f"Ship the beta on Friday. ^{anchor}" in note_markdown(session, source["id"]), 5)
    check(changed, f"editing the embed didn't change the source: {note_markdown(session, source['id'])!r}", failures)
    # And a change in the source shows here.
    session.chrome("""const note = await LimaBridge.request("notes.get", { id: args.id });
      await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: note.markdown.replace("on Friday", "on Monday") } }], baseRevision: note.revision, author: "agent:test" });
      return true;""", id=source["id"])
    updated = wait_for(lambda: session.content('return document.querySelector(".transclusion-text")?.textContent.trim() ?? "";') == "Ship the beta on Monday.", 5)
    check(updated, "a change to the source didn't show in the embed", failures)
    return source, target


def math_and_code(session, failures):
    print("Math and code line numbers")
    note = session.create("Physics", "")
    session.open(note["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys("Energy is $E=mc^2$ ", "and money is $5 and $10.", ENTER, "$$", ENTER)
    session.content("""
      for (let i = 0; i < 30 && !document.querySelector(".math-edit textarea"); i++) await wait(50);
      const input = document.querySelector(".math-edit textarea");
      input.value = "\\\\frac{a}{b}";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
      return true;""")
    got = session.markdown()
    check("Energy is $E=mc^2$ and money is $5 and $10." in got, f"inline math or prices: {got!r}", failures)
    check("$$\n\\frac{a}{b}\n$$" in got, f"display math: {got!r}", failures)
    drawn = session.content("return [...document.querySelectorAll('.math-host math')].length;")
    check(drawn == 2, f"{drawn} formulas drawn as MathML, not 2", failures)
    session.content('page.limaNoteEditor.appendMarkdown("```js\\nlet a = 1;\\nlet b = 2;\\nlet c = 3;\\n```"); return true;')
    lines = session.content("return document.querySelector('.code-lines')?.textContent ?? '';")
    check(lines == "1\n2\n3", f"code line numbers: {lines!r}", failures)


def tables(session, failures):
    print("Typed tables: types, sort, filter, CSV, list, board and calendar")
    note = session.create("Tasks", '<!-- lima:table {"columns":{"Status":{"type":"choice","options":["Todo","Doing","Done"]},"Due":{"type":"date"},"Hours":{"type":"number"},"Done":{"type":"checkbox"}}} -->\n'
                          "| Task | Status | Due | Hours | Done |\n| --- | --- | --- | ---: | --- |\n| Draft | Doing | 2026-12-10 | 3 | [ ] |\n| Review | Todo | 2026-12-14 | 1.5 | [x] |\n| Plan | Done | 2026-12-01 | 8 | [ ] |")
    session.open(note["id"], structured=True)
    typed = session.content("""
      await wait(100);
      return { boxes: document.querySelectorAll(".cell-checkbox").length, pills: document.querySelectorAll(".cell-choice").length,
        numbers: document.querySelectorAll("td.typed-cell.number").length };""")
    check(typed == {"boxes": 3, "pills": 3, "numbers": 3}, f"typed cells drawn: {typed}", failures)
    # Tick a checkbox cell: the Markdown cell changes.
    session.content("""const box = document.querySelectorAll(".cell-checkbox")[0]; box.click(); return true;""")
    check("| Draft | Doing | 2026-12-10 | 3 | [x] |" in session.markdown(), f"ticking a checkbox cell: {session.markdown()!r}", failures)
    # Sort by Hours, descending, from the table's bar.
    session.content("""
      const button = [...document.querySelectorAll(".table-bar-button")].find(item => item.textContent === "Sort");
      button.click(); await wait(50);
      const form = document.querySelector(".table-popover form");
      const [column, dir] = form.querySelectorAll("select");
      column.value = "3"; dir.value = "desc";
      form.requestSubmit(); return true;""")
    order = [line.split("|")[1].strip() for line in session.markdown().splitlines() if line.startswith("| ") and "---" not in line][1:]
    check(order == ["Plan", "Draft", "Review"], f"sorting by Hours: {order}", failures)
    # Filter: Status is not Done hides a row and says so in the note.
    session.content("""
      const button = [...document.querySelectorAll(".table-bar-button")].find(item => item.textContent.startsWith("Filter"));
      button.click(); await wait(50);
      const form = document.querySelector(".table-popover form");
      const [column, op] = form.querySelectorAll("select");
      column.value = "Status"; op.value = "is not"; form.querySelector("input").value = "Done";
      form.requestSubmit(); return true;""")
    hidden = session.content("await wait(50); return document.querySelectorAll('tr.row-filtered').length;")
    check(hidden == 1 and '"filter":{"column":"Status","op":"is not","value":"Done"}' in session.markdown(), f"the filter: {hidden} hidden, {session.markdown()!r}", failures)
    # CSV export gives the rows as CSV.
    csv = session.content("""
      let text = null;
      // The page's own URL.createObjectURL, watched for the file it makes.
      const original = page.URL.createObjectURL;
      page.URL.createObjectURL = blob => { blob.text().then(value => { text = value; }); return original.call(page.URL, blob); };
      const button = [...document.querySelectorAll(".table-bar-button")].find(item => item.textContent === "CSV");
      button.click(); await wait(50);
      [...document.querySelectorAll(".table-popover button")].find(item => item.textContent.includes("Export as CSV")).click();
      for (let i = 0; i < 20 && text === null; i++) await wait(50);
      page.URL.createObjectURL = original;
      return text;""")
    check(csv and csv.startswith("Task,Status,Due,Hours,Done\r\nPlan,Done,2026-12-01,8,[ ]"), f"CSV export: {csv!r}", failures)
    # Board: lanes by Status; moving a card's choice writes the cell.
    views = session.content("""
      const press = label => [...document.querySelectorAll(".table-bar-button")].find(item => item.textContent === label).click();
      press("Board"); await wait(100);
      const lanes = [...document.querySelectorAll(".table-lane header strong")].map(item => item.textContent);
      const select = document.querySelector(".table-lane .table-card .table-choice");
      if (select) { select.value = "Done"; select.dispatchEvent(new Event("change", { bubbles: true })); }
      await wait(100);
      press("Calendar"); await wait(100);
      const calendar = !!document.querySelector(".table-calendar-grid");
      const items = document.querySelectorAll(".table-calendar-item").length;
      press("List"); await wait(100);
      const cards = document.querySelectorAll(".table-list .table-card").length;
      press("Table"); await wait(50);
      return { lanes, calendar, items, cards, markdown: page.limaNoteEditor.markdown() };""")
    check(views["lanes"][:3] == ["Todo", "Doing", "Done"], f"board lanes: {views['lanes']}", failures)
    check(views["calendar"] and views["items"] >= 1 and views["cards"] >= 1, f"calendar and list views: {views}", failures)
    check('"view"' not in views["markdown"], "going back to Table didn't clear the view", failures)


def mentions_and_switcher(session, failures, others):
    print("Mentions, the ⌘O switcher and the outline pane")
    note = session.create("Mentions", "# Mentions\n\n## Links\n\nSee [[Weekly plan]].")
    session.open(note["id"], structured=True)
    session.content("""
      const view = page.limaNoteEditor.view;
      view.dispatch(view.state.tr.setSelection(page.LimaProseMirror.TextSelection.atEnd(view.state.doc)));
      view.focus(); return true;""")
    session.keys(SPACE, "@Weekly")
    picked = session.content("""
      for (let i = 0; i < 40 && document.querySelector("#note-picker")?.dataset.mode !== "mentions"; i++) await wait(50);
      return [...document.querySelectorAll("#note-picker [role='option']")].map(item => item.textContent);""")
    check(any("Weekly plan" in item for item in picked), f"@ offers notes: {picked}", failures)
    session.keys(ENTER)
    check("[@Weekly plan](lima-note:" in session.markdown(), f"the mention: {session.markdown()!r}", failures)
    state = session.content("for (let i = 0; i < 30 && !document.querySelector('.note-mention')?.dataset.state; i++) await wait(50); return document.querySelector('.note-mention')?.dataset.state;")
    check(state == "here", f"the note mention's state: {state}", failures)
    # The pane: outline and backlinks.
    session.keys((CONTROL, META, "o"))
    outline = session.content("""
      for (let i = 0; i < 30 && document.querySelector(".note-pane")?.hidden !== false; i++) await wait(50);
      return [...document.querySelectorAll(".pane-heading")].map(item => item.textContent);""")
    check(outline == ["Mentions", "Links"], f"the outline pane: {outline}", failures)
    source = others[0]
    session.open(source["id"], structured=True)
    links = session.content("""
      // The pane remembers it was open; open it on Backlinks either way.
      for (let i = 0; i < 40 && !page.limaNoteEditor?.blocks; i++) await wait(50);
      if (document.querySelector(".note-pane").hidden) page.limaNoteEditor.blocks.pane.toggle("backlinks");
      else [...document.querySelectorAll(".pane-tab")].find(item => item.textContent.startsWith("Backlinks"))?.click();
      for (let i = 0; i < 40 && !document.querySelector(".pane-backlink"); i++) await wait(50);
      return [...document.querySelectorAll(".pane-backlink strong")].map(item => item.textContent).sort();""")
    check(links == ["Mentions", "Monday"], f"backlinks: {links}", failures)
    session.content("if (!document.querySelector('.note-pane').hidden) page.limaNoteEditor.blocks.pane.toggle(); return true;")
    # ⌘O: a few letters, Return, and that note opens here.
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys((META, "o"))
    shown = session.content("for (let i = 0; i < 30 && !document.querySelector('.note-switcher'); i++) await wait(50); return !!document.querySelector('.note-switcher');")
    check(shown, "⌘O didn't open the switcher", failures)
    session.keys("mntns")
    first = session.content("await wait(300); return document.querySelector('.switcher-item[aria-selected=\"true\"] .switcher-title')?.textContent;")
    check(first == "Mentions", f"fuzzy match for 'mntns': {first}", failures)
    session.keys(ENTER)
    opened = wait_for(lambda: session.content(f"return location.search.includes({json.dumps(note['id'])}) && !!page.limaNoteEditor;"), 5)
    check(opened, "Return in the switcher didn't open the note", failures)


def revisions(session, failures):
    print("Version history: a paragraph restored on its own")
    note = session.create("Plan", "# Plan\n\nWe launch on Friday.\n\nBudget is small.")
    # Another author's edit keeps a version first.
    session.chrome("""const note = await LimaBridge.request("notes.get", { id: args.id });
      await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: "# Plan\\n\\nWe launch on Monday.\\n\\nBudget is small.\\n\\nA new idea." } }], baseRevision: note.revision, author: "agent:test" });
      return true;""", id=note["id"])
    session.open(note["id"], structured=True)
    restored = session.content("""
      [...document.querySelectorAll(".fmt-menu-button")].find(item => item.getAttribute("aria-label") === "More").click();
      await wait(50);
      [...document.querySelectorAll(".fmt-menu-item")].find(item => item.textContent.includes("Version History")).click();
      for (let i = 0; i < 60 && !document.querySelector(".revision-change"); i++) await wait(50);
      const kinds = [...document.querySelectorAll(".revision-change")].map(item => item.className.replace("revision-change ", ""));
      const marked = document.querySelector(".revision-change.changed del")?.textContent + "|" + document.querySelector(".revision-change.changed ins")?.textContent;
      document.querySelector(".revision-change.changed .revision-restore").click();
      for (let i = 0; i < 60 && !page.limaNoteEditor.markdown().includes("Friday"); i++) await wait(50);
      document.querySelector(".revisions-sheet header button").click();
      return { kinds, marked, markdown: page.limaNoteEditor.markdown() };""")
    check(restored["kinds"] == ["changed", "added"], f"the changes: {restored['kinds']}", failures)
    check(restored["marked"] == "Friday|Monday", f"the words marked: {restored['marked']}", failures)
    check("We launch on Friday." in restored["markdown"] and "Monday" not in restored["markdown"] and "A new idea." in restored["markdown"],
          f"restoring one paragraph gave {restored['markdown']!r}", failures)


def focus_status_templates(session, failures):
    print("Focus Mode, the status line and a template's questions")
    note = session.create("Focus", "# Focus\n\n" + "Words here. " * 300)
    session.open(note["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys((SHIFT, META, "f"))
    focus = session.content("await wait(100); return { on: document.body.classList.contains('note-focus'), current: !!document.querySelector('.pm-note > .focus-current') };")
    check(focus == {"on": True, "current": True}, f"Focus Mode: {focus}", failures)
    session.keys("")
    line = wait_for(lambda: session.content("return page.limaNoteEditor.blocks.words();"), 3)
    check(line and "601 words" in line and "3 min read" in line and "Edited" in line, f"the status line: {line!r}", failures)
    # / → Client kickoff asks for the client, then fills the template in.
    blank = session.create("From a template", "")
    session.open(blank["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys("/kickoff")
    session.keys(ENTER)
    asked = session.content("for (let i = 0; i < 30 && !document.querySelector('.template-sheet'); i++) await wait(50); return [...document.querySelectorAll('.template-sheet .value-form-field span')].map(item => item.textContent);")
    check(asked == ["Client", "Owner"], f"the template's questions: {asked}", failures)
    session.content("""
      const sheet = document.querySelector(".template-sheet");
      sheet.querySelector("input").value = "Acme";
      sheet.requestSubmit(); await wait(100); return true;""")
    got = session.markdown()
    check(got.startswith("# Acme kickoff") and "Owner: Me" in got and "Send the summary to Acme 📅 " in got, f"the filled template: {got!r}", failures)


def due_dates(session, failures, answer):
    print(f"Due dates and Send to Reminders (macOS stands in: {answer})")
    note = session.create("Errands", "- [ ] Pay rent 📅 2026-12-01\n- [ ] Call Sam")
    session.open(note["id"], structured=True)
    chip = session.content("await wait(100); return document.querySelector('.task-due')?.textContent ?? '';")
    check(chip.startswith("Overdue"), f"the due chip: {chip!r}", failures)
    reply = session.content("""
      document.querySelector(".task-due").click();
      await wait(50);
      const popover = document.querySelector(".due-popover");
      [...popover.querySelectorAll("button")].find(item => item.textContent.includes("Send to Reminders")).click();
      for (let i = 0; i < 60 && !/Reminders|System Settings|Couldn/.test(popover.querySelector("[role=status]").textContent); i++) await wait(50);
      const text = popover.querySelector("[role=status]").textContent;
      const settings = !![...popover.querySelectorAll("button")].find(item => item.textContent.includes("Open Privacy Settings"));
      popover.querySelector("input[type=date]").value = "2026-12-24";
      popover.requestSubmit();
      return { text, settings };""")
    if answer == "fullAccess":
        check("Added to Stand-in" in reply["text"], f"Send to Reminders: {reply}", failures)
    else:
        check("System Settings" in reply["text"] and reply["settings"], f"a No says where to change it: {reply}", failures)
    check("Pay rent 📅 2026-12-24" in session.markdown(), f"changing the date: {session.markdown()!r}", failures)
    # Today lists it.
    session.flush()
    tasks = session.chrome('return await LimaBridge.request("notes.tasks", { to: "2026-12-31" });')
    check(any(task["text"] == "Pay rent" and task["due"] == "2026-12-24" for task in tasks), f"notes.tasks: {tasks}", failures)


def main(app):
    failures = []
    for answer in ("fullAccess", "denied"):
        with tempfile.TemporaryDirectory(prefix="lima-blocks-", dir="/tmp") as folder:
            lima = Lima(app, Path(folder))
            lima.environment["LIMA_TEST_REMINDERS"] = answer
            try:
                lima.start()
                session = Session(lima)
                session.editor("structured")
                if answer == "fullAccess":
                    handles(session, failures)
                    others = embeds(session, failures)
                    math_and_code(session, failures)
                    tables(session, failures)
                    mentions_and_switcher(session, failures, others)
                    revisions(session, failures)
                    focus_status_templates(session, failures)
                due_dates(session, failures, answer)
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Notes blocks: handles, embeds, math, code, typed tables and views, mentions, ⌘O, the pane, revisions, focus, templates and due dates passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
