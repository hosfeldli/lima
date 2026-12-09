#!/usr/bin/env python3
"""The Notebook and capture in packaged Lima (round 4).

Editor: a new note is ready to type in, code blocks (language, Copy,
highlighting), checklist progress, folding, moving blocks, table formulas,
colour rules, Search's calculator in notes, loops named, a table of contents,
pie charts, version history with Restore, unsaved drafts offered back, locked
notes. Notebook: inbox, tags filter, pins, bulk moves, templates, links to
missing notes, merging, the whole-Notebook graph, backups checked. Canvas: a
2,000-block board draws only what's on screen, groups in frames, grows mind
maps and exports SVG. Capture: web highlights that come back after the page
changes, notes about this page in the address field, screenshots and page
snapshots into notes, code captured with its language, Quick Note in a
floating window and from the global shortcut.

  python3 browser/tests/notebook_round4.py build/Lima.app [--json results.json]
"""
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from notes_editor import META, Session, check, wait_for

SHIFT = ""
ARROW_DOWN = ""


def opened(session, markdown, title=""):
    session.editor("structured")
    note = session.create(title, markdown)
    session.open(note["id"], structured=True)
    return note


def editor(session, failures, results):
    print("Editor")
    note = opened(session, "")
    focus = session.content("await wait(300); return !!document.activeElement?.closest?.('.ProseMirror');")
    check(focus, "a new, empty note has the cursor ready", failures)

    opened(session, "Intro\n\n```js\nconst x = 1; // one\n```\n\n- [ ] Parent\n  - [x] a\n  - [ ] b\n\n# A\n\nunder A\n\n# B\n\nunder B")
    state = session.content("""
      await wait(400);
      const select = document.querySelector(".code-host select");
      return { language: select?.value, keyword: !!document.querySelector(".code-host .tok-keyword"), comment: !!document.querySelector(".code-host .tok-comment"),
        copy: !!document.querySelector(".code-host .code-copy"), progress: document.querySelector(".task-progress")?.textContent,
        spell: document.querySelector(".ProseMirror pre")?.spellcheck };
    """)
    results["code_and_progress"] = state
    check(state["language"] == "js" and state["keyword"] and state["comment"] and state["copy"], f"code blocks show language, Copy and highlighting: {state}", failures)
    check(state["spell"] is False, "code isn't spell-checked", failures)
    check(state["progress"] == "1/2", f"a to-do with to-dos under it shows its progress: {state}", failures)
    folded = session.content("""
      const toggles = document.querySelectorAll(".fold-toggle");
      toggles[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      toggles[0].click();
      await wait(100);
      const hidden = [...document.querySelectorAll(".ProseMirror > .folded-away")].map(node => node.textContent);
      return { hidden, markdown: page.limaNoteEditor.markdown() };
    """)
    check(folded["hidden"] == ["under A"], f"folding a heading hides its section only: {folded['hidden']}", failures)
    check("under A" in folded["markdown"], "folding never changes the note", failures)

    opened(session, "First\n\nSecond\n\nThird")
    session.content("""
      const view = page.limaNoteEditor.view;
      const { TextSelection } = page.LimaProseMirror;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
      view.focus();
      return true;
    """)
    session.keys((META, SHIFT, ARROW_DOWN))
    moved = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    session.keys((META, "z"))
    undone = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    results["move_block"] = {"moved": moved, "undone": undone}
    check(moved.startswith("Second\n\nFirst"), f"⇧⌘↓ moves the block down: {moved!r}", failures)
    check(undone.startswith("First\n\nSecond"), f"⌘Z puts it back: {undone!r}", failures)


def interactive(session, failures, results):
    print("Interactive blocks")
    opened(session, "| Qty | Price | Total |\n| --- | --- | --- |\n| 2 | 3 | =qty * price |\n| 4 | 5 | =A3*B3 |\n\nTotal {{total_sum}}\n\n"
           "{{x := -5}} {{x | red < 0}}\n\n{{5 km in mi}}\n\n{{a = b + 1}} {{b = a + 1}}\n\n```toc\n{}\n```\n\n# One\n\n## Two\n\n"
           "```chart\n{\"title\": \"Split\", \"type\": \"pie\", \"values\": [{\"label\": \"A\", \"value\": 3}, {\"label\": \"B\", \"value\": 1}]}\n```\n")
    state = session.content("""
      await wait(800);
      const chips = [...document.querySelectorAll(".note-value.result")];
      return {
        formulas: [...document.querySelectorAll(".cell-formula-value")].map(node => node.textContent),
        totalSum: chips[0]?.querySelector(".note-value-out")?.textContent,
        tone: chips[1]?.dataset.tone,
        km: chips[2]?.querySelector(".note-value-out")?.textContent,
        loop: chips[3]?.title,
        toc: [...document.querySelectorAll(".note-toc a")].map(node => node.textContent),
        pie: !!document.querySelector(".pie-chart"),
      };
    """)
    results["interactive"] = state
    check(state["formulas"] == ["6", "20"], f"table formulas compute from cells and column names: {state['formulas']}", failures)
    check(state["totalSum"] == "26", f"formula results count in the column's sum: {state['totalSum']}", failures)
    check(state["tone"] == "red", "a colour rule colours the result", failures)
    check(state["km"] == "3.11 mi", f"units use Search's calculator: {state['km']}", failures)
    check(str(state["loop"]).startswith("Circular: a → b → a"), f"a loop says which: {state['loop']}", failures)
    check(state["toc"] == ["One", "Two"], f"the table of contents lists the headings: {state['toc']}", failures)
    check(state["pie"], "pie charts draw", failures)

    opened(session, "Guests {{guests := 4}}\n\n")
    session.content("""
      const view = page.limaNoteEditor.view;
      const { TextSelection } = page.LimaProseMirror;
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      view.focus();
      return true;
    """)
    session.keys("@")
    built = session.content("""
      await wait(200);
      [...document.querySelectorAll(".value-picker-item")].find(item => item.textContent.startsWith("Formula…")).click();
      await wait(100);
      const chip = label => [...document.querySelectorAll(".formula-chip")].find(button => button.textContent === label);
      chip("guests").click(); chip("×").click();
      const field = document.querySelector(".value-form input");
      field.value += "3"; field.dispatchEvent(new Event("input", { bubbles: true }));
      return { formula: field.value, preview: document.querySelector(".formula-preview")?.textContent };
    """)
    results["formula_builder"] = built
    check(built["formula"] == "guests * 3" and built["preview"] == "= 12", f"the formula builder types names and operators and previews the result: {built}", failures)


def versions_and_drafts(session, failures, results):
    print("Version history, drafts, locked notes")
    note = session.create("Versions", "My own words")
    # An app changing the note keeps what you wrote as a version.
    session.chrome('await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: "An app rewrote this" } }], author: "agent:test" }); return true;', id=note["id"])
    session.open(note["id"], structured=True)
    restored = session.content("""
      const more = document.querySelector("button[aria-label='More']");
      more.click();
      [...document.querySelectorAll(".fmt-menu-item")].find(item => item.textContent.includes("Version History")).click();
      for (let i = 0; i < 40 && !document.querySelector(".version-entry"); i++) await wait(100);
      const entries = document.querySelectorAll(".version-entry").length;
      // Paragraph by paragraph, the changed words marked (note-panels.js).
      for (let i = 0; i < 40 && !document.querySelector(".revision-change"); i++) await wait(100);
      const diff = !!document.querySelector(".revision-change del, .revision-change.removed, .revision-change.changed");
      [...document.querySelectorAll(".note-sheet button")].find(button => button.textContent === "Restore This Version").click();
      for (let i = 0; i < 40 && page.limaNoteEditor.markdown().trim() !== "My own words"; i++) await wait(100);
      return { entries, diff, markdown: page.limaNoteEditor.markdown() };
    """)
    results["versions"] = restored
    check(restored["entries"] >= 1 and restored["diff"], f"version history lists and compares versions: {restored}", failures)
    check(restored["markdown"].strip() == "My own words", "Restore puts the version back", failures)

    draft = session.create("Draft", "Saved text")
    session.chrome('await LimaBridge.request("notes.draft.put", { id: args.id, revision: 0, markdown: "Saved text, and more I typed", title: "Draft" }); return true;', id=draft["id"])
    session.open(draft["id"], structured=True)
    offered = session.content("""
      for (let i = 0; i < 30 && document.querySelector(".notice.warn[role=status]")?.hidden !== false; i++) await wait(100);
      const notice = [...document.querySelectorAll(".notice.warn")].find(node => !node.hidden && node.textContent.includes("weren't saved"));
      notice?.querySelector("button")?.click();
      await wait(200);
      return { offered: !!notice, markdown: page.limaNoteEditor.markdown() };
    """)
    check(offered["offered"] and "more I typed" in offered["markdown"], f"unsaved edits are offered back: {offered}", failures)

    secret = session.create("Bank", "SECRET-PIN-4321")
    session.chrome('await LimaBridge.request("notes.secure", { id: args.id }); await LimaBridge.request("notes.relock", { id: args.id }); return true;', id=secret["id"])
    locked = session.chrome("""
      const list = await LimaBridge.request("notes.list");
      const row = list.find(note => note.id === args.id);
      const found = await LimaBridge.request("search.query", { query: "SECRET-PIN-4321", limit: 20 });
      const stored = await LimaBridge.request("notes.get", { id: args.id });
      let refused = false;
      try { await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: "x" } }], author: "user" }); } catch { refused = true; }
      return { secured: row.secured, excerpt: row.excerpt, searchHits: found.results.filter(result => result.source === "note").length, markdown: stored.markdown, refused };
    """, id=secret["id"])
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"about:lima?note={secret['id']}"})
    screen = session.content("for (let i = 0; i < 30 && !document.querySelector('.note-locked'); i++) await wait(100); return document.querySelector('.note-locked')?.textContent ?? '';")
    results["locked"] = {**locked, "screen": screen[:120]}
    check(locked["secured"] and locked["excerpt"] == "" and locked["searchHits"] == 0 and locked["markdown"] == "" and locked["refused"],
          f"a locked note's text is sealed, out of search and can't be changed while closed: {locked}", failures)
    check("Open with Touch ID" in screen, "a locked note opens to its lock screen", failures)


def notebook(session, failures, results):
    print("Notebook")
    tagged = session.create("Tagged trip", "Lisbon [[Nowhere note]]")
    session.chrome('const n = await LimaBridge.request("notes.get", { id: args.id }); await LimaBridge.request("notes.apply", { id: args.id, baseRevision: n.revision, edits: [{ setTags: { _0: ["travel"] } }], author: "user" }); return true;', id=tagged["id"])
    hub = session.create("Hub", "[[Tagged trip]] and [[Spoke]]")
    session.create("Spoke", "back to [[Hub]]")
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=notes"})
    state = session.content("""
      for (let i = 0; i < 40 && !document.querySelector(".notebook-collections button[data-collection='inbox']"); i++) await wait(100);
      const inbox = !!document.querySelector(".notebook-collections button[data-collection='inbox']");
      const filter = document.querySelector("input[aria-label='Filter notes']");
      filter.value = "#travel";
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(700);
      const filtered = [...document.querySelectorAll(".list li strong")].map(node => node.textContent);
      const templates = [...document.querySelectorAll("select[aria-label='New note from a template'] option")].map(option => option.textContent);
      filter.value = "";
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(700);
      [...document.querySelectorAll(".bar button")].find(button => button.textContent === "Check Links").click();
      for (let i = 0; i < 30 && !document.querySelector(".broken-links li"); i++) await wait(100);
      const broken = document.querySelector(".broken-links")?.textContent ?? "";
      const ticks = [...document.querySelectorAll(".note-select")].slice(0, 2);
      for (const tick of ticks) { tick.checked = true; tick.dispatchEvent(new Event("change")); }
      const bulk = !document.querySelector(".notebook-bulk").hidden && document.querySelector(".notebook-bulk").textContent.includes("2 selected");
      return { inbox, filtered, templates, broken, bulk };
    """)
    results["notebook"] = state
    check(state["inbox"], "the Notebook has an Inbox", failures)
    check(state["filtered"] == ["Tagged trip"], f"#tag filters by tag: {state['filtered']}", failures)
    check(any("Budget" in name for name in state["templates"]) and any("Meeting" in name for name in state["templates"]), f"templates are offered: {state['templates']}", failures)
    check("Nowhere note" in state["broken"], "Check Links finds links to missing notes", failures)
    check(state["bulk"], "ticking notes shows bulk actions", failures)

    graph_state = session.content("return true;")
    session.send("WebDriver:Navigate", {"url": "about:lima?view=graph"})
    graph_state = session.content("for (let i = 0; i < 30 && !document.querySelector('.note-graph-node'); i++) await wait(100); return [...document.querySelectorAll('.note-graph-node')].map(node => node.textContent).sort();")
    results["graph"] = graph_state
    check({"Hub", "Spoke", "Tagged trip"} <= set(graph_state), f"the Notebook graph shows linked notes: {graph_state}", failures)

    merged = session.chrome("""
      const into = await LimaBridge.request("notes.create", { title: "Merge target", markdown: "One" });
      const from = await LimaBridge.request("notes.create", { title: "Merge source", markdown: "Two" });
      const linker = await LimaBridge.request("notes.create", { title: "Merge linker", markdown: "See [[Merge source]]" });
      const result = await LimaBridge.request("notes.merge", { from: from.id, into: into.id });
      return { changed: result.changed.length, into: (await LimaBridge.request("notes.get", { id: into.id })).markdown,
        linker: (await LimaBridge.request("notes.get", { id: linker.id })).markdown };
    """)
    results["merge"] = merged
    check(merged["into"] == "One\n\n## Merge source\n\nTwo" and merged["linker"] == "See [[Merge target]]", f"merging moves text and links: {merged}", failures)

    backup = session.chrome("""
      const made = await LimaBridge.request("storage.snapshotNow");
      return await LimaBridge.request("storage.verifySnapshot", { name: made.name });
    """)
    results["backup"] = backup
    check(backup.get("ok") and backup.get("databaseOK") and backup.get("records", 0) >= 5 and backup.get("unreadableRecords") == 0, f"a backup checks out: {backup}", failures)


def canvas(session, failures, results):
    print("Canvas")
    board = session.chrome("""
      const note = await LimaBridge.request("notes.create", { title: "Big board", kind: "canvas" });
      const edits = [];
      for (let i = 0; i < 2000; i++) edits.push({ addBlock: { _0: { id: "b" + i, type: i % 3 ? "sticky" : "shape", x: (i % 50) * 260, y: Math.floor(i / 50) * 180, width: 220, height: 140, z: i, content: "Idea " + i, ...(i % 3 ? {} : { style: { shape: "rounded" } }) } } });
      await LimaBridge.request("notes.apply", { id: note.id, edits, author: "user" });
      return note;
    """)
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"about:lima?note={board['id']}"})
    state = session.content("""
      for (let i = 0; i < 60 && !page.limaCanvas; i++) await wait(100);
      const canvas = page.limaCanvas;
      canvas.zoomTo(1);
      canvas.paintNow();
      const drawn = canvas.drawnCount();
      const times = [];
      for (let i = 0; i < 40; i++) { const start = performance.now(); canvas.panBy(37, 23); times.push(performance.now() - start); }
      times.sort((a, b) => a - b);
      canvas.select(["b0", "b1"]);
      canvas.groupSelection();
      await wait(600);
      canvas.select(["b2"]);
      await canvas.addConnected("child");
      await wait(400);
      const svg = canvas.exportSVG();
      const toolbar = [...document.querySelectorAll(".canvas-tool")].map(button => button.getAttribute("aria-label"));
      return { drawn, blocks: Number(document.querySelector(".canvas-board").dataset.blocks), median: times[20], p95: times[38],
        frames: (svg.match(/font-weight="600" fill="#515151">Group</g) ?? []).length, svgBlocks: (svg.match(/<text /g) ?? []).length, toolbar };
    """)
    note = session.get(board["id"])
    results["canvas"] = {**state, "connections": len(note["connections"]), "framed": sum(1 for block in note["blocks"] if block.get("groupID"))}
    check(state["drawn"] < 300 and state["blocks"] >= 2000, f"a 2,000-block board draws only what's on screen: {state['drawn']}", failures)
    check(state["p95"] < 16, f"panning a large board stays under a frame (p95 {state['p95']:.1f} ms)", failures)
    check(results["canvas"]["framed"] == 2 and state["frames"] == 1, "⌘G groups the selection in a frame", failures)
    check(results["canvas"]["connections"] == 1, "Tab adds a connected idea (mind maps)", failures)
    check({"Sticky note", "Shape", "Frame", "Draw", "Connector"} <= set(state["toolbar"]), f"the toolbar adds stickies, shapes, frames and drawings: {state['toolbar']}", failures)


class Pages(http.server.BaseHTTPRequestHandler):
    version = 1

    def do_GET(self):
        lead = "<p>Breaking: a new paragraph was added at the top.</p>" if Pages.version > 1 else ""
        bodies = {
            "/article": f"<html><head><title>Highlights page</title><meta name='author' content='Ana Writer'></head><body>{lead}<p>The quick brown fox jumps over the lazy dog near the river bank today.</p><p>Second paragraph with more words.</p></body></html>",
            "/code": "<html><head><title>Code page</title></head><body><pre class='language-python'><code id='c'>def greet():\n    return 'hi'</code></pre></body></html>",
        }
        body = bodies.get(self.path.split("?")[0], "").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def capture(session, failures, results, root):
    print("Capture")
    # Highlight a passage on a page (the selection is made in the page).
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"{json.loads(root)}/article"})
    selected = session.content("""
      const text = [...document.querySelectorAll("p")].find(p => p.textContent.includes("lazy dog")).firstChild;
      const at = text.data.indexOf("lazy dog");
      const range = document.createRange();
      range.setStart(text, at); range.setEnd(text, at + 8);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      return String(getSelection());
    """)
    made = session.chrome("""
      const { LimaWebNotes } = ChromeUtils.importESModule("resource://lima/LimaWebNotes.sys.mjs");
      const highlight = await LimaWebNotes.highlightSelection(window);
      await new Promise(resolve => window.setTimeout(resolve, 400));
      return highlight;
    """)
    painted = session.content("await wait(300); return CSS.highlights.has('lima-highlight') ? [...CSS.highlights.get('lima-highlight')].map(range => String(range)) : [];")
    # The page changes (a paragraph added above) and is loaded again.
    Pages.version = 2
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"{json.loads(root)}/article?v=2"})
    # Same address without the query: highlights belong to the exact address, so go back to it.
    session.send("WebDriver:Navigate", {"url": f"{json.loads(root)}/article"})
    again = session.content("""
      for (let i = 0; i < 40 && !CSS.highlights.has('lima-highlight'); i++) await wait(100);
      return CSS.highlights.has('lima-highlight') ? [...CSS.highlights.get('lima-highlight')].map(range => String(range)) : [];
    """)
    results["highlights"] = {"selected": selected, "made": bool(made), "painted": painted, "again": again}
    check(selected == "lazy dog" and made and painted == ["lazy dog"], f"a selection becomes a highlight: {results['highlights']}", failures)
    check(again == ["lazy dog"], f"the highlight comes back after the page changed: {again}", failures)

    saved = session.chrome("""
      const { LimaWebNotes } = ChromeUtils.importESModule("resource://lima/LimaWebNotes.sys.mjs");
      const page = gBrowser.selectedBrowser.currentURI.spec;
      const list = await LimaBridge.request("highlights.list", { page });
      await LimaBridge.request("highlights.put", { highlight: { ...list[0], note: "Classic pangram" } });
      const note = await LimaWebNotes.saveHighlights(window);
      const button = document.getElementById("lima-page-notes-button");
      // Navigating again repaints the address field's note icon.
      gBrowser.selectedBrowser.reload();
      for (let i = 0; i < 40 && (button?.hidden ?? true); i++) await new Promise(resolve => window.setTimeout(resolve, 100));
      const shot = await LimaWebNotes.saveScreenshot(window);
      const snapshot = await LimaWebNotes.saveSnapshot(window);
      return { markdown: note?.markdown ?? "", button: button ? !button.hidden : null, label: button?.getAttribute("aria-label"),
        shot: shot?.markdown ?? "", snapshot: snapshot?.markdown ?? "" };
    """)
    results["capture"] = {key: (value[:200] if isinstance(value, str) else value) for key, value in saved.items()}
    check("> lazy dog" in saved["markdown"] and "Classic pangram" in saved["markdown"] and ":~:text=lazy%20dog" in saved["markdown"],
          f"highlights save to a note with your note and a link back: {saved['markdown'][:300]}", failures)
    check(saved["button"] is True, f"the address field shows notes about this page: {saved['label']}", failures)
    check("![Screenshot of" in saved["shot"] and "lima-attachment:" in saved["shot"], "a screenshot goes into a note", failures)
    check(".pdf](lima-attachment:" in saved["snapshot"], "a page snapshot goes into a note as a PDF", failures)

    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"{json.loads(root)}/code"})
    session.content("""
      const code = document.getElementById("c").firstChild;
      const range = document.createRange();
      range.setStart(code, 4); range.setEnd(code, 12);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      return true;
    """)
    code = session.chrome("""
      const { LimaNotebook } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
      const note = await LimaNotebook.capturePage(window);
      return note?.markdown ?? "";
    """)
    results["code_capture"] = code
    check(code.startswith("```python\n") and "*127.0.0.1 · saved" in code, f"code is captured with its language and source: {code!r}", failures)


def quick_note(session, failures, results):
    print("Quick Note")
    state = session.chrome("""
      const { LimaNotebook } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
      await LimaBridge.request("pages.setPref", { key: "notesQuickNotePlace", value: "window" });
      const before = [...Services.wm.getEnumerator("navigator:browser")].length;
      const note = await LimaNotebook.quickNote(window);
      let mini = null;
      for (let i = 0; i < 60 && !mini; i++) {
        mini = [...Services.wm.getEnumerator("navigator:browser")].find(win => win.limaMiniState && !win.closed);
        await new Promise(resolve => window.setTimeout(resolve, 100));
      }
      const pinned = !!mini?.limaMiniState?.pinned;
      for (let i = 0; i < 60 && !mini?.gBrowser?.currentURI?.spec?.includes(note.id); i++) await new Promise(resolve => window.setTimeout(resolve, 100));
      const url = mini?.gBrowser?.currentURI?.spec ?? "";
      mini?.close();
      await LimaBridge.request("pages.setPref", { key: "notesQuickNotePlace", value: "beside" });
      // The global shortcut is off until you choose keys.
      const off = await LimaBridge.request("shortcuts.quickNote", {});
      return { opened: url.includes(note.id), pinned, off, windows: before };
    """)
    results["quick_note"] = state
    check(state["opened"] and state["pinned"], f"Quick Note can open in a floating window above other apps: {state}", failures)
    check(state["off"] == "", "Quick Note from any app is off until you choose a shortcut", failures)


def main(app, report=None):
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-round4-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            root = json.dumps(f"http://127.0.0.1:{server.server_port}")
            try:
                lima.start()
                session = Session(lima)
                for step in (editor, interactive, versions_and_drafts, notebook, canvas, lambda s, f, r: capture(s, f, r, root), quick_note):
                    try:
                        step(session, failures, results)
                    except Exception as error:
                        failures.append(f"{getattr(step, '__name__', 'step')}: {error}")
                        print(f"  FAIL {getattr(step, '__name__', 'step')}: {error}")
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
    if report:
        Path(report).write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(results, indent=1, ensure_ascii=False)[:6000])
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Notebook round 4: editor, interactive blocks, versions, drafts, locked notes, Notebook, canvas, capture and Quick Note passed.")


if __name__ == "__main__":
    arguments = sys.argv[1:]
    main(Path(arguments[0]).resolve(), arguments[arguments.index("--json") + 1] if "--json" in arguments else None)
