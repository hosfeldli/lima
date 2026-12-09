#!/usr/bin/env python3
"""Writing and organizing in the Notes editor, in packaged Lima.

IME composition (Japanese and Chinese), spell-check and VoiceOver roles,
pasting Markdown-looking text (and ⇧⌘V as plain text, Markdown removed), dragging an image to
size it, a fast keyboard slash menu, [[ links, the outline, the word count,
Find and Replace, "Linked from", Export as PDF, Pin to Sidebar, Open Today's
Note, Quick Note beside the page (⌘W closes just the note), and blocks that
say in words why they can't compute.

  python3 browser/tests/notes_writing.py build/Lima.app
"""
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from notes_editor import ARROW_DOWN, ENTER, ESCAPE, META, Session, check, wait_for

SHIFT = "\ue008"
ALT = "\ue00a"
HOME = "\ue011"
END = "\ue010"


def fresh(session, markdown="", title=""):
    session.editor("structured")
    note = session.create(title, markdown)
    session.open(note["id"], structured=True)
    show(session, note["id"])
    session.content("page.limaNoteEditor.focus(); return true;")
    return note


def show(session, note_id):
    """Selects the note's tab, so it's the one in view."""
    session.chrome("""
      const browser = [...gBrowser.browsers].find(item => item.currentURI.spec === "about:lima?note=" + args.id);
      if (browser) gBrowser.selectedTab = gBrowser.getTabForBrowser(browser);
      return true;
    """, id=note_id)


def accessibility(session, failures, results):
    print("Spell-check and VoiceOver roles")
    fresh(session, "Text\n\n```js\nlet x = 1;\n```\n")
    state = session.content("""
      const view = document.querySelector(".ProseMirror");
      return { role: view.getAttribute("role"), multiline: view.getAttribute("aria-multiline"), label: view.getAttribute("aria-label"),
        spellcheck: view.spellcheck, codeSpellcheck: document.querySelector(".ProseMirror pre").spellcheck,
        toolbar: document.querySelector(".page-tools").getAttribute("aria-label"),
        unlabeled: [...document.querySelectorAll(".page-tools button")].filter(button => !button.hidden && !(button.getAttribute("aria-label") || button.textContent.trim())).length,
        title: document.querySelector(".page-title").getAttribute("aria-label") };
    """)
    expected = {"role": "textbox", "multiline": "true", "label": "Note", "spellcheck": True, "codeSpellcheck": False,
                "toolbar": "Formatting", "unlabeled": 0, "title": "Title"}
    check(state == expected, f"roles and spell-check: {state}", failures)
    results["accessibility"] = state


def slash(session, failures, results):
    print("Slash menu by keyboard")
    fresh(session)
    session.keys("/")
    read = 'const view = document.querySelector(".ProseMirror"); return { open: !document.querySelector(".value-picker").hidden, active: view.getAttribute("aria-activedescendant"), expanded: view.getAttribute("aria-expanded"), first: document.querySelector(".value-picker [aria-selected=true] .value-picker-label")?.textContent };'
    opened = session.content(read)
    session.keys(ARROW_DOWN)
    down = session.content(read)
    session.keys(END)
    end = session.content(read)
    session.keys(HOME)
    home = session.content(read)
    check(opened["open"] and opened["active"] == "note-picker-0" and opened["expanded"] == "true", f"slash menu opened: {opened}", failures)
    check(down["active"] == "note-picker-1" and down["first"] == "Checklist", f"↓ moved to {down}", failures)
    check(end["first"] == "Planning template" and home["first"] == "Heading", f"End {end}, Home {home}", failures)
    # Aliases and prefixes rank first.
    session.keys("todo")
    todo = session.content(read)
    session.keys(ESCAPE)
    closed = session.content(read)
    kept = session.markdown()
    check(todo["first"] == "Checklist" and not closed["open"] and closed["expanded"] == "false" and kept == "/todo\n",
          f"/todo: {todo}, Escape: {closed}, text {kept!r}", failures)
    session.keys((META, "a"), "/div", ENTER)
    rule = session.markdown()
    check(rule.startswith("---"), f"/div then Return gave {rule!r}", failures)
    results["slash"] = {"keyboard": down["active"] == "note-picker-1", "aliases": todo["first"] == "Checklist"}


IME = """
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(window)) return { error: "no input transaction" };
  const compose = steps => {
    for (const text of steps) {
      tip.setPendingCompositionString(text);
      tip.appendClauseToPendingComposition(text.length, tip.ATTR_RAW_CLAUSE);
      tip.flushPendingComposition();
    }
  };
  const enter = () => tip.keydown(new KeyboardEvent("", { key: "Enter", code: "Enter", keyCode: 13 }));
"""


def system(session, body, **args):
    """A content script with chrome privileges (for nsITextInputProcessor)."""
    session.send("Marionette:SetContext", {"value": "content"})
    script = "const done = arguments[arguments.length - 1]; const args = arguments[0]; const page = window.wrappedJSObject ?? window;" \
        " const wait = ms => new Promise(resolve => setTimeout(resolve, ms)); const Cc = Components.classes, Ci = Components.interfaces;" \
        f" (async () => {{ {body} }})().then(done, error => done({{ error: String(error) }}));"
    result = session.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": [args], "newSandbox": True, "sandbox": "system"})["value"]
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(result)
    return result


def ime(session, failures, results):
    print("IME composition")
    fresh(session)
    # Japanese: kana typed and converted, committed as kanji.
    system(session, IME + """
      compose(["に", "にほ", "にほん", "にほんご"]);
      tip.setPendingCompositionString("日本語");
      tip.appendClauseToPendingComposition(3, tip.ATTR_SELECTED_CLAUSE);
      tip.flushPendingComposition();
      tip.commitComposition();
      await wait(50);
      return true;
    """)
    japanese = session.markdown()
    # Chinese pinyin, after a space, then Markdown still works after composing.
    session.keys(" ")
    system(session, IME + """
      compose(["z", "zh", "zho", "zhon", "zhong", "zhongw", "zhongwe", "zhongwen"]);
      tip.commitCompositionWith("中文");
      await wait(50);
      return true;
    """)
    chinese = session.markdown()
    # Return while composing belongs to the IME: an open [[ list doesn't take it.
    session.create("ノート計画", "Linked")
    session.keys(ENTER, "[[")
    session.content("await wait(300); return true;")
    during = system(session, IME + """
      compose(["の", "のー", "のーと"]);
      enter();
      tip.commitCompositionWith("ノート");
      await wait(400);
      return { markdown: page.limaNoteEditor.markdown(), open: !document.querySelector(".value-picker").hidden,
        first: document.querySelector(".value-picker [aria-selected=true] .value-picker-label")?.textContent };
    """)
    session.keys(ENTER)
    linked = session.markdown()
    session.keys((META, "z"))
    undone = session.markdown()
    check(japanese == "日本語\n", f"Japanese composition gave {japanese!r}", failures)
    check(chinese == "日本語 中文\n", f"Chinese composition gave {chinese!r}", failures)
    check(during["markdown"] == "日本語 中文\n\n[[ノート\n" and during["open"] and during["first"] == "ノート計画",
          f"Return during composition: {during}", failures)
    check(linked == "日本語 中文\n\n[[ノート計画]]\n", f"choosing after composing gave {linked!r}", failures)
    check(undone != linked, "undo after composing did nothing", failures)
    results["ime"] = {"japanese": japanese == "日本語\n", "chinese": chinese == "日本語 中文\n", "enterWhileComposing": during["markdown"].endswith("[[ノート\n")}


def paste(session, failures, results):
    print("Pasting Markdown-looking text")
    fresh(session)
    text = "# Trip\n\n- passport\n- tickets\n\n> pack light"
    session.chrome("""
      Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(args.text);
      return true;
    """, text=text)
    session.keys((META, "v"))
    converted = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    session.keys((META, "a"), "x", (META, "a"))
    # ⇧⌘V as macOS delivers it, through the window: Lima's Paste as Plain
    # Text (LimaPastePlain) pastes the words without the Markdown.
    session.chrome("""
      const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
      tip.beginInputTransactionForTests(window);
      const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
      const shift = new KeyboardEvent("", { key: "Shift", code: "ShiftLeft" });
      const v = new KeyboardEvent("", { key: "V", code: "KeyV", keyCode: 86 });
      tip.keydown(meta); tip.keydown(shift); tip.keydown(v); tip.keyup(v); tip.keyup(shift); tip.keyup(meta);
      await new Promise(resolve => setTimeout(resolve, 500));
      return true;
    """)
    plain = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    session.chrome("""
      Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(args.text);
      return true;
    """, text="function go() {\n  return 1;\n}")
    session.keys((META, "a"), (META, "v"))
    code = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    check(converted == "# Trip\n\n- passport\n- tickets\n\n> pack light\n", f"⌘V of Markdown gave {converted!r}", failures)
    check(plain.startswith("Trip") and "passport" in plain and "#" not in plain and "- " not in plain
          and session.content('return !document.querySelector(".ProseMirror h1, .ProseMirror li");'),
          f"⇧⌘V should paste plain text without Markdown, gave {plain!r}", failures)
    check(code.startswith("function go() {") and "```" not in code, f"code pasted as {code!r}", failures)
    results["paste"] = {"markdown": converted.startswith("# Trip"), "plainWithShift": not session.content('return !!document.querySelector(".ProseMirror h1");'), "codeKept": "```" not in code}


def image_resize(session, failures, results):
    print("Dragging an image to size it")
    fresh(session)
    session.content("""
      const canvas = document.createElement("canvas");
      canvas.width = 400; canvas.height = 200;
      canvas.getContext("2d").fillRect(0, 0, 400, 200);
      page.limaNoteEditor.insertMarkdown("![box](" + canvas.toDataURL("image/png") + ")");
      await wait(200);
      return true;
    """)
    box = session.content("""
      const handle = document.querySelector(".note-image-handle");
      const image = document.querySelector(".note-image").getBoundingClientRect();
      const rect = handle.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), width: image.width,
        page: document.querySelector(".ProseMirror").getBoundingClientRect().width };
    """)
    target = round(box["page"] * 0.4 - box["width"])
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
        {"type": "pointerMove", "x": box["x"], "y": box["y"]}, {"type": "pointerDown", "button": 0},
        {"type": "pointerMove", "x": box["x"] + target // 2, "y": box["y"], "duration": 50},
        {"type": "pointerMove", "x": box["x"] + target, "y": box["y"], "duration": 50}, {"type": "pointerUp", "button": 0}]}]})
    session.send("WebDriver:ReleaseActions", {})
    sized = session.content("await wait(100); return page.limaNoteEditor.markdown();")
    import re
    width = re.search(r"!\[box\|(\d+)%\]", sized)
    check(width and 36 <= int(width.group(1)) <= 44, f"dragging to 40% gave {sized[:40]!r} (from {box})", failures)
    results["imageResize"] = width.group(0) if width else None


def links_outline_words(session, failures, results):
    print("[[ links, outline and word count")
    session.create("Garden plan", "Beds and seeds")
    session.create("Grocery list", "Milk")
    fresh(session, "# Spring\n\nSome words here.\n\n## Beds\n\nMore words.\n\n### Soil\n")
    session.keys((META, ARROW_DOWN), ENTER, "See [[gar")
    suggestions = session.content('await wait(300); return [...document.querySelectorAll(".value-picker .value-picker-label")].map(node => node.textContent);')
    session.keys(ENTER)
    session.keys("and [[Grocery list]] too")
    linked = session.markdown()
    check(suggestions[:1] == ["Garden plan"], f"[[gar suggested {suggestions}", failures)
    check(linked.endswith("See [[Garden plan]] and [[Grocery list]] too\n"), f"[[ links gave {linked!r}", failures)
    outline = session.content("""
      // The outline is a pane beside the note, with a filter and folding (note-panels.js).
      document.querySelector("button[aria-label='Outline and backlinks']").click();
      await wait(50);
      const items = [...document.querySelectorAll(".note-pane .pane-heading")];
      const texts = items.map(item => item.textContent);
      items[1].click();
      await wait(50);
      const { $from } = page.limaNoteEditor.view.state.selection;
      return { texts, at: $from.parent.textContent };
    """)
    check(outline == {"texts": ["Spring", "Beds", "Soil"], "at": "Beds"}, f"outline: {outline}", failures)
    words = session.content('await wait(1500); return document.querySelector(".note-footer").textContent;')
    # The status line: words, reading time and when it was last edited.
    check(words.startswith("15 words · 1 min read · Edited"), f"word count says {words!r}", failures)
    results["linksOutlineWords"] = {"suggestions": suggestions[:2], "outline": outline["texts"], "words": words}


def find_replace(session, failures, results):
    print("Find and Replace")
    fresh(session, "alpha beta gamma beta\n\n**beta** done\n")
    session.keys((META, ALT, "f"))
    session.content("""
      const find = document.querySelector(".note-find input[aria-label='Find in note']");
      find.value = "beta"; find.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(300);
      document.querySelector(".note-replace input").value = "delta";
      return true;
    """)
    shown = session.content('return { replace: !document.querySelector(".note-replace").hidden, count: document.querySelector(".note-find-count").textContent };')
    session.content('[...document.querySelectorAll(".note-replace button")].find(button => button.textContent === "Replace").click(); await wait(50); return true;')
    one = session.markdown()
    session.content('[...document.querySelectorAll(".note-replace button")].find(button => button.textContent === "Replace All").click(); await wait(50); return true;')
    every = session.markdown()
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys((META, "z"))
    undone = session.markdown()
    check(shown == {"replace": True, "count": "1 of 3"}, f"⌥⌘F showed {shown}", failures)
    check(one == "alpha delta gamma beta\n\n**beta** done\n", f"Replace gave {one!r}", failures)
    check(every == "alpha delta gamma delta\n\n**delta** done\n", f"Replace All kept formatting? {every!r}", failures)
    check(undone == one, f"one ⌘Z undid Replace All: {undone!r}", failures)
    results["findReplace"] = every == "alpha delta gamma delta\n\n**delta** done\n"


def backlinks(session, failures, results):
    print("Linked from")
    target = session.create("Target page", "The page others link to.")
    session.create("Linker", "# Notes\n\n- Read [[Target page]] today.")
    session.open(target["id"], structured=True)
    shown = session.content("""
      for (let i = 0; i < 30 && document.querySelector(".note-backlinks").hidden; i++) await wait(100);
      const section = document.querySelector(".note-backlinks");
      return { hidden: section.hidden, title: section.querySelector(".note-backlink-title")?.textContent, context: section.querySelector(".note-backlink-context")?.textContent };
    """)
    check(shown == {"hidden": False, "title": "Linker", "context": "Read [[Target page]] today."}, f"Linked from: {shown}", failures)
    results["backlinks"] = shown


def export_and_pin(session, folder, failures, results):
    print("Export as PDF and Pin to Sidebar")
    session.chrome("""
      Services.prefs.setIntPref("browser.download.folderList", 2);
      Services.prefs.setStringPref("browser.download.dir", args.folder);
      return true;
    """, folder=str(folder))
    report = fresh(session, "# Report\n\nA paragraph to print.\n", title="Quarterly report")
    status = session.content("""
      const run = label => { document.querySelector("button[aria-label='More']").click(); [...document.querySelectorAll(".fmt-menu:not([hidden]) .fmt-menu-item")].find(item => item.textContent.startsWith(label)).click(); };
      run("Export as PDF");
      for (let i = 0; i < 100 && !/Exported|Couldn|not/.test(document.querySelector(".page-status").textContent); i++) await wait(100);
      const exported = document.querySelector(".page-status").textContent;
      run("Pin to Sidebar");
      await wait(300);
      return exported;
    """)
    pdf = folder / "Quarterly report.pdf"
    made = pdf.exists() and pdf.read_bytes()[:5] == b"%PDF-"
    pinned = session.chrome('return [...gBrowser.tabs].some(tab => tab.pinned && tab.linkedBrowser.currentURI.spec === "about:lima?note=" + args.id);', id=report["id"])
    check(made and "Quarterly report.pdf" in status, f"Export as PDF: {status!r}, file {made}", failures)
    check(pinned, "Pin to Sidebar didn't pin the note's tab", failures)
    session.chrome('for (const tab of gBrowser.tabs) if (tab.pinned && tab.linkedBrowser.currentURI.spec === "about:lima?note=" + args.id) gBrowser.unpinTab(tab); return true;', id=report["id"])
    results["exportPin"] = {"pdf": made, "pinned": pinned}


def today(session, failures, results):
    print("Open Today's Note")
    session.chrome('await LimaBridge.request("pages.setPref", { key: "notesDailyTemplate", value: "Plan for {weekday}\\n\\n- [ ] first" }); return true;')
    run = """
      const { getCommand } = ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs");
      ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
      await getCommand("today-note").run({ win: window, context: {} });
      for (let i = 0; i < 40 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?note="); i++) await new Promise(r => setTimeout(r, 100));
      return decodeURIComponent(gBrowser.selectedBrowser.currentURI.spec.split("note=")[1]);
    """
    first = session.chrome(run)
    session.chrome('gBrowser.selectedTab = gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); return true;')
    second = session.chrome(run)
    note = session.get(first)
    weekday = session.chrome('return new Date().toLocaleDateString(undefined, { weekday: "long" });')
    check(first == second, "Open Today's Note made a second note", failures)
    check(note["markdown"] == f"Plan for {weekday}\n\n- [ ] first" and "daily" in note.get("tags", []), f"today's note: {note['markdown']!r} {note.get('tags')}", failures)
    results["today"] = {"oneNote": first == second, "title": note["title"]}


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<html><head><title>Reading</title></head><body><p>Something to read.</p></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def quick_note(session, failures, results):
    print("Quick Note beside the page")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/reading"
        session.chrome('await LimaBridge.request("pages.takePref", { key: "notesQuickNoteBeside" }); return true;')
        split = session.chrome("""
          const wait = ms => new Promise(r => setTimeout(r, ms));
          const tab = gBrowser.addTab(args.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          gBrowser.selectedTab = tab;
          for (let i = 0; i < 50 && tab.linkedBrowser.contentTitle !== "Reading"; i++) await wait(100);
          const key = document.getElementById("lima-key-quick-note");
          document.getElementById(key.getAttribute("command")).doCommand();
          for (let i = 0; i < 50 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?note="); i++) await wait(100);
          await wait(500);
          const note = gBrowser.selectedTab;
          window.limaTestPage = tab;
          return { noteSelected: note !== tab && note.linkedBrowser.currentURI.spec.startsWith("about:lima?note="),
            split: !!tab.splitView && !!note.splitView, pageOpen: !tab.closing && tab.isConnected,
            noteId: decodeURIComponent(note.linkedBrowser.currentURI.spec.split("note=")[1] ?? "") };
        """, url=url)
        # Marionette types into the tab it's attached to: attach to the new note.
        original = session.send("WebDriver:GetWindowHandle", {})["value"]
        for handle in session.send("WebDriver:GetWindowHandles", {}):
            session.send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
            if session.content("return location.href;").startswith("about:lima?note=" + split["noteId"]):
                break
        focused = session.content("for (let i = 0; i < 50 && !page.limaNoteEditor; i++) await wait(100); await wait(200); return document.activeElement?.classList.contains('ProseMirror') ?? false;")
        session.keys("Notes on what I read")
        typed = session.content("return page.limaNoteEditor.markdown();")
        # ⌘W runs the browser's own close key (Marionette's keys stay in the page's process).
        after = session.chrome("""
          const key = document.getElementById("key_close");
          const command = key.getAttribute("command");
          if (command) document.getElementById(command).doCommand(); else key.doCommand();
          await new Promise(r => setTimeout(r, 600));
          const tab = window.limaTestPage;
          return { pageOpen: tab.isConnected && !tab.closing, pageSelected: gBrowser.selectedTab === tab, split: !!tab.splitView,
            notes: [...gBrowser.tabs].filter(row => row.linkedBrowser.currentURI.spec.startsWith("about:lima?note=") && row.splitView).length };
        """)
        session.send("WebDriver:SwitchToWindow", {"handle": original, "focus": False})
        # With the setting off, the note opens in its own tab.
        normal = session.chrome("""
          const wait = ms => new Promise(r => setTimeout(r, ms));
          await LimaBridge.request("pages.setPref", { key: "notesQuickNoteBeside", value: "off" });
          const before = gBrowser.tabs.length;
          document.getElementById("cmd_limaQuickNote").doCommand();
          for (let i = 0; i < 50 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?note="); i++) await wait(100);
          await wait(300);
          const result = { opened: gBrowser.tabs.length === before + 1, split: !!gBrowser.selectedTab.splitView };
          await LimaBridge.request("pages.takePref", { key: "notesQuickNoteBeside" });
          return result;
        """)
        server.shutdown()
    check({key: split[key] for key in ("noteSelected", "split", "pageOpen")} == {"noteSelected": True, "split": True, "pageOpen": True},
          f"⌥⌘N beside the page: {split}", failures)
    check(focused and typed == "Notes on what I read\n", f"the Quick Note didn't have the cursor (typed {typed!r})", failures)
    check(after == {"pageOpen": True, "pageSelected": True, "split": False, "notes": 0}, f"⌘W in the note: {after}", failures)
    check(normal == {"opened": True, "split": False}, f"setting off: {normal}", failures)
    results["quickNote"] = {"beside": split, "closeNote": after, "settingOff": normal}


def blocks(session, failures, results):
    print("Blocks say why they can't compute")
    fresh(session, '{{guests := 4}}\n\n```chart\n{"title": "Food", "values": [{"label": "Bread", "formula": "guests * 2"}, {"label": "Cake", "formula": "missing * 2"}]}\n```\n\n'
                   '```calculator\n{"title": "Calc", "inputs": [{"id": "n", "label": "N", "type": "number", "value": 2}], "rows": [{"label": "Twice", "value": "n * 2"}, {"label": "Bad", "value": "nope + 1"}]}\n```\n')
    shown = session.content("""
      await wait(500);
      const reason = document.querySelector(".calc-value[data-error]")?.dataset.reason ?? "";
      const words = getComputedStyle(document.querySelector(".calc-value[data-error]"), "::after").content;
      return { chart: document.querySelector(".chart-problems")?.textContent ?? "", calc: reason, shown: words.includes("nope") };
    """)
    check("Cake" in shown["chart"] and "missing" in shown["chart"] and "nope" in shown["calc"] and shown["shown"], f"block errors: {shown}", failures)
    results["blockErrors"] = shown


def main(app, report=None):
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-writing-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        downloads = Path(folder) / "downloads"
        downloads.mkdir()
        try:
            lima.start()
            session = Session(lima)
            for step in (accessibility, slash, ime, paste, image_resize, links_outline_words, find_replace, backlinks, today, quick_note, blocks):
                try:
                    step(session, failures, results)
                except Exception as error:  # Keep going so one failure doesn't hide the rest.
                    failures.append(f"{step.__name__}: {error}")
                    print(f"  FAIL {step.__name__}: {error}")
            try:
                export_and_pin(session, downloads, failures, results)
            except Exception as error:
                failures.append(f"export_and_pin: {error}")
                print(f"  FAIL export_and_pin: {error}")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if report:
        Path(report).write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Notes writing: IME, accessibility, paste, image resize, slash menu, links, outline, word count, find and replace, "
          "backlinks, export, pin, today's note, Quick Note beside the page and block errors passed.")


if __name__ == "__main__":
    arguments = sys.argv[1:]
    main(Path(arguments[0]).resolve(), arguments[arguments.index("--json") + 1] if "--json" in arguments else None)
