#!/usr/bin/env python3
"""The structured Notes editor in packaged Lima.

With the setting off a note opens in the classic editor, unchanged. With it
on, every fixture note opens without being rewritten, saves back byte for
byte, matches the classic editor's save wherever that one keeps the note,
and the writing basics work with real key events. Typing latency is measured
on a 50,000-word note in both editors.

  python3 browser/tests/notes_editor.py build/Lima.app [--json results.json]
"""
import difflib
import json
from pathlib import Path
import statistics
import sys
import tempfile
import time

from lima_fixture import Lima
from perf_budgets import CALIBRATE, CHROME_REFERENCE_CALIBRATION_MS

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "notes"
CANONICAL = sorted(path.name for path in FIXTURES.glob("*.md") if path.name != "legacy.md")
# Where the classic editor loses part of a note, the new one keeps it.
CLASSIC_LOSES = {
    "canonical-tables-code.md": "a code block's language (```js)",
    "canonical-blocks.md": "the language of a fence that isn't a valid block (```calculator)",
    "canonical-text.md": "the line breaks inside a quote (two lines became two quotes)",
    "captures.md": "the line breaks inside a quote",
    "legacy.md": "web image addresses ([image: …]), non-web link addresses, code languages and quote line breaks",
    "canonical-round8.md": "mentions' addresses (they become @Title), display math and embeds as text, and the line between a typed table and its types",
}
META = ""
ENTER = ""
ESCAPE = ""
ARROW_DOWN = ""

CHROME = """
const done = arguments[arguments.length - 1];
const args = arguments[0];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  for (let attempt = 0; attempt < 120 && !window.limaAttached; attempt++) await new Promise(resolve => window.setTimeout(resolve, 250));
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CONTENT = """
const done = arguments[arguments.length - 1];
const args = arguments[0];
const page = window.wrappedJSObject ?? window;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


class Session:
    def __init__(self, lima):
        self.lima = lima
        self.send = lima.send

    def chrome(self, body, **args):
        self.send("Marionette:SetContext", {"value": "chrome"})
        result = self.send("WebDriver:ExecuteAsyncScript", {"script": CHROME.replace("BODY", body), "args": [args],
                                                           "newSandbox": True, "sandbox": "system"})["value"]
        if isinstance(result, dict) and result.get("error"):
            raise RuntimeError(result)
        return result

    def content(self, body, **args):
        self.send("Marionette:SetContext", {"value": "content"})
        result = self.send("WebDriver:ExecuteAsyncScript", {"script": CONTENT.replace("BODY", body), "args": [args], "newSandbox": True})["value"]
        if isinstance(result, dict) and result.get("error"):
            raise RuntimeError(result)
        return result

    def create(self, title, markdown):
        return self.chrome('return await LimaBridge.request("notes.create", { title: args.title, markdown: args.markdown });', title=title, markdown=markdown)

    def get(self, note_id):
        return self.chrome('return await LimaBridge.request("notes.get", { id: args.id });', id=note_id)

    def editor(self, value):
        self.chrome('await LimaBridge.request("pages.setPref", { key: "notesEditor", value: args.value }); return true;', value=value)

    def open(self, note_id, structured):
        self.send("Marionette:SetContext", {"value": "content"})
        self.send("WebDriver:Navigate", {"url": f"about:lima?note={note_id}"})
        selector = ".ProseMirror" if structured else ".page-body[contenteditable='true']"
        ready = self.content("""
          for (let i = 0; i < 100; i++) {
            if (document.querySelector(args.selector) && (!args.structured || page.limaNoteEditor)) return true;
            await wait(100);
          }
          return document.body.innerText.slice(0, 400);
        """, selector=selector, structured=structured)
        if ready is not True:
            raise RuntimeError(f"The note didn't open in the {'new' if structured else 'classic'} editor: {ready}")

    def keys(self, *sequence):
        """Real key events. A tuple is a chord: (META, "z")."""
        actions = []
        for item in sequence:
            if isinstance(item, tuple):
                actions += [{"type": "keyDown", "value": key} for key in item]
                actions += [{"type": "keyUp", "value": key} for key in reversed(item)]
            else:
                for char in item:
                    actions += [{"type": "keyDown", "value": char}, {"type": "keyUp", "value": char}]
        self.send("Marionette:SetContext", {"value": "content"})
        self.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]})
        self.send("WebDriver:ReleaseActions", {})

    def markdown(self):
        return self.content("return page.limaNoteEditor.markdown();")

    def flush(self):
        return self.content("await page.limaNoteEditor.flush(); await wait(50); return true;")


def wait_for(predicate, timeout=4.0):
    end = time.time() + timeout
    while time.time() < end:
        value = predicate()
        if value:
            return value
        time.sleep(0.1)
    return predicate()


def check(condition, message, failures):
    if not condition:
        failures.append(message)
        print(f"  FAIL {message}")


def diff(a, b):
    return "".join(difflib.unified_diff(a.splitlines(True), b.splitlines(True), "classic", "new", n=1))


def round_trips(session, corpus, failures, results):
    print("Round trip over the fixture corpus")
    session.editor("classic")
    classic = {}
    for name, markdown in corpus.items():
        note = session.create(f"Classic {name}", markdown)
        session.open(note["id"], structured=False)
        # The classic editor writes what it shows after any edit.
        session.content('document.querySelector(".page-body").dispatchEvent(new Event("input", { bubbles: true })); return true;')
        saved = wait_for(lambda: session.get(note["id"])["revision"] > note["revision"] and session.get(note["id"]), 3.0)
        classic[name] = saved["markdown"] if saved else markdown
    session.editor("structured")
    for name, markdown in corpus.items():
        note = session.create(f"New {name}", markdown)
        session.open(note["id"], structured=True)
        kept = session.markdown()
        fresh = session.content("return page.limaNoteEditor.canonicalMarkdown();")
        time.sleep(1.2)
        unchanged = session.get(note["id"])
        same_as_classic = fresh.strip() == classic[name].strip()
        results["roundTrip"][name] = {"opensUnchanged": unchanged["revision"] == note["revision"] and unchanged["markdown"] == markdown,
                                      "byteIdentical": kept == markdown, "canonicalByteIdentical": fresh == markdown,
                                      "matchesClassicSave": same_as_classic}
        check(unchanged["revision"] == note["revision"], f"{name}: opening it saved a new revision", failures)
        check(kept == markdown, f"{name}: load then save isn't byte for byte", failures)
        if name in CANONICAL:
            check(fresh == markdown, f"{name}: a fresh save isn't byte-identical", failures)
        if not same_as_classic:
            reason = CLASSIC_LOSES.get(name)
            results["roundTrip"][name]["classicDifference"] = reason or diff(classic[name], fresh)
            check(reason is not None, f"{name}: differs from the classic editor's save\n{diff(classic[name], fresh)}", failures)
        # Adding a block rewrites nothing else.
        if name in CANONICAL:
            session.content('page.limaNoteEditor.appendMarkdown("Z"); return true;')
            session.flush()
            after = wait_for(lambda: session.get(note["id"])["markdown"] != markdown and session.get(note["id"])["markdown"], 3.0)
            check(after == markdown + "\nZ\n", f"{name}: adding a line changed other blocks", failures)
    print(f"  {len(corpus)} notes; " + ", ".join(f"{name} {'same' if value['matchesClassicSave'] else 'keeps more'}" for name, value in results["roundTrip"].items()))


def writing(session, failures, results):
    print("Writing basics with real keys")
    session.editor("structured")
    note = session.create("", "")
    session.open(note["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys("# Plan", ENTER, "- one", ENTER, "two", ENTER, ENTER, "[] buy milk", ENTER, ENTER, "> quoted", ENTER,
                 "```js ", "let x = 1;", (META, ENTER), "**bold** and *it* and `code` done")
    expected = "# Plan\n\n- one\n- two\n\n- [ ] buy milk\n\n> quoted\n\n```js\nlet x = 1;\n```\n\n**bold** and *it* and `code` done\n"
    got = session.markdown()
    results["writing"]["markdownInput"] = got == expected
    check(got == expected, f"Markdown input rules gave {got!r}", failures)
    session.flush()
    saved = wait_for(lambda: session.get(note["id"])["markdown"] == expected, 3.0)
    check(saved, "autosave didn't store the typed note", failures)
    check(session.get(note["id"])["title"] == "Plan", "the first line didn't become the title", failures)

    # Undo takes back a word at a time, across formatting.
    note = session.create("", "")
    session.open(note["id"], structured=True)
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys("alpha beta gamma")
    session.keys((META, "z"))
    one = session.markdown()
    session.keys((META, "z"))
    two = session.markdown()
    session.keys((META, "", "z"))
    redo = session.markdown()
    results["writing"]["undoByWord"] = [one, two, redo]
    check([one, two, redo] == ["alpha beta\n", "alpha\n", "alpha beta\n"], f"undo by word gave {[one, two, redo]}", failures)

    # The slash menu on an empty line.
    session.keys((META, ARROW_DOWN), ENTER, "/")
    menu = session.content('return [...document.querySelectorAll(".value-picker:not([hidden]) .value-picker-label")].slice(0, 9).map(node => node.textContent);')
    first = ["Heading", "Checklist", "Table", "Image", "Code", "Quote", "Link to Note", "Calculator", "Chart"]
    check(menu == first, f"the slash menu starts {menu}", failures)
    session.keys("tab", ENTER)
    table = session.markdown()
    check("| Column 1 | Column 2 |\n| --- | --- |" in table, f"/table didn't insert a table: {table!r}", failures)
    results["writing"]["slashMenu"] = menu == first and "| Column 1 |" in table

    # ⌘F in the note opens Lima's find pill over it (LimaFind with the
    # note's find plugin), not the page's find bar; find_pill.py checks more.
    session.keys((META, "f"))
    time.sleep(0.6)
    found = session.chrome("""
      const { LimaFind } = ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs");
      const pill = LimaFind.session(gBrowser.selectedBrowser);
      if (!pill?.isOpen) return { open: false, count: "", fallbacks: LimaFind.fallbacks };
      pill.input.value = "beta";
      pill.input.dispatchEvent(new InputEvent("input"));
      for (let i = 0; i < 60 && pill.count.textContent !== "1 of 1"; i++) await new Promise(resolve => setTimeout(resolve, 50));
      const shown = { open: pill.isOpen, count: pill.count.textContent };
      pill.close({ keep: false });
      return shown;""")
    pagefind = session.chrome("return gBrowser.isFindBarInitialized() ? !gBrowser.getCachedFindBar().hidden : false;")
    check(found["open"] and found["count"] == "1 of 1" and not pagefind, f"⌘F gave {found}, page find bar open: {pagefind}", failures)
    results["writing"]["findInNote"] = found["open"] and found["count"] == "1 of 1" and not pagefind

    # ⌘/ shows the Markdown source and back.
    session.content("page.limaNoteEditor.focus(); return true;")
    session.keys((META, "/"))
    source = session.content('const area = document.querySelector(".page-source"); return { shown: !area.hidden, text: area.value, editor: document.querySelector(".ProseMirror").hidden };')
    session.keys((META, "/"))
    back = session.content('return !document.querySelector(".ProseMirror").hidden && document.querySelector(".page-source").hidden;')
    check(source["shown"] and source["editor"] and source["text"].startswith("alpha beta") and back, f"⌘/ source view gave {source}, back {back}", failures)
    results["writing"]["sourceView"] = bool(source["shown"] and back)

    # Paste from the web keeps structure and drops the site's styling.
    pasted = session.content("""
      const editor = page.limaNoteEditor;
      editor.focus();
      const PM = page.LimaProseMirror;
      editor.view.dispatch(editor.view.state.tr.setSelection(PM.Selection.atEnd(editor.view.state.doc)));
      editor.view.pasteHTML(args.html);
      await wait(100);
      return editor.markdown();
    """, html=('<meta charset="utf-8"><style>p { color: red }</style><h2 style="color:red;font-family:Comic Sans MS">Pasted head</h2>'
               '<ul><li>first</li><li>second <a href="https://example.com/x" style="font-size:40px">link</a></li></ul>'
               '<table><tr><th><p>Name</p></th><th>Qty</th></tr><tr><td>a</td><td><p>b</p><p>c</p></td></tr></table>'
               '<p><span style="font-weight:700">heavy</span> <i>leaning</i> <img alt="dot" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"></p>'))
    wanted = ["## Pasted head", "- first\n- second [link](https://example.com/x)", "| Name | Qty |\n| --- | --- |\n| a | b c |",
              "**heavy** *leaning* ![dot](data:image/png;base64,"]
    missing = [part for part in wanted if part not in pasted]
    check(not missing and "color" not in pasted and "Comic" not in pasted, f"paste lost {missing}: {pasted!r}", failures)
    results["writing"]["pasteFromWeb"] = not missing


def interactive(session, corpus, failures, results):
    print("Interactive blocks as node views")
    session.editor("structured")
    markdown = corpus["canonical-values.md"]
    note = session.create("Values", markdown)
    session.open(note["id"], structured=True)
    time.sleep(0.5)
    state = session.content("""
      const each = () => document.querySelector(".note-value[data-result-name='each'] .note-value-out")?.textContent;
      const before = each();
      const slider = document.querySelector(".note-value[data-define='guests'] input[type=range]");
      slider.value = "6";
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(300);
      const box = [...document.querySelectorAll("li.task")].find(item => item.textContent.includes("Order cake")).querySelector("input");
      box.click();
      await wait(100);
      const broken = document.querySelector(".note-value.result[data-error]");
      return { before, after: each(), reason: broken?.title ?? "", controls: document.querySelectorAll(".note-value input, .note-value select").length };
    """)
    session.flush()
    saved = wait_for(lambda: "{{guests := 6 in 1..12}}" in session.get(note["id"])["markdown"] and session.get(note["id"])["markdown"], 3.0) or ""
    expected = markdown.replace("{{guests := 4 in 1..12}}", "{{guests := 6 in 1..12}}").replace("- [ ] Order cake", "- [x] Order cake")
    check(state["before"] != state["after"], f"changing the slider didn't recompute: {state}", failures)
    check(saved == expected, f"a slider and a to-do changed more than themselves:\n{diff(expected, saved)}", failures)
    check("missing" in state["reason"], f"a broken formula doesn't say why: {state}", failures)

    note = session.create("Blocks", corpus["canonical-blocks.md"])
    session.open(note["id"], structured=True)
    blocks = session.content("""
      await wait(300);
      return { figures: [...document.querySelectorAll(".artifact-host > figure[data-artifact]")].map(node => node.dataset.artifact),
        calculator: !!document.querySelector(".calculator"), code: document.querySelectorAll(".ProseMirror pre").length };
    """)
    check(blocks["calculator"] and len(blocks["figures"]) >= 10 and blocks["code"] >= 1, f"blocks: {blocks}", failures)
    results["interactive"] = {"sliderRecomputes": state["before"] != state["after"], "savedOnlyWhatChanged": saved == expected,
                              "errorInWords": state["reason"], "liveBlocks": blocks["figures"]}


TYPING_BUDGET_MS = 16


def latency(session, failures, results):
    # One frame on an Apple silicon Mac, scaled like perf_budgets.py on a
    # slower machine (a shared CI runner) by the same calibration workload.
    calibration = session.chrome(CALIBRATE)
    scale = max(1.0, calibration / CHROME_REFERENCE_CALIBRATION_MS)
    print("Typing at 50,000 words")
    words = "the quick brown fox jumps over a lazy dog while notes keep every idea close at hand today".split()
    paragraphs = []
    count = 0
    while count < 50_000:
        if len(paragraphs) % 40 == 0:
            paragraphs.append(f"## Section {len(paragraphs) // 40 + 1}")
        line = " ".join(words[(len(paragraphs) + i) % len(words)] for i in range(25))
        paragraphs.append(line + ".")
        count += 25
    big = "\n\n".join(paragraphs) + "\n"
    results["latency"] = {"words": len(big.split()), "calibrationMs": round(calibration, 2), "typingBudgetMs": round(TYPING_BUDGET_MS * scale, 1)}
    # Opening an everyday note (a few hundred words), warm: under 150 ms.
    session.editor("structured")
    everyday = session.create("Everyday", "\n\n".join(paragraphs[:16]) + "\n")
    times = []
    for _ in range(5):
        session.open(everyday["id"], structured=True)
        times.append(session.content("return page.limaNoteEditor.openedMs;"))
    times.sort()
    results["latency"]["openEverydayMs"] = {"median": round(times[2], 1), "max": round(times[-1], 1), "words": len(" ".join(paragraphs[:16]).split())}
    check(times[2] < 150 * scale, f"opening an everyday note took {times[2]:.0f} ms (median), over {150 * scale:.0f} ms", failures)
    # Whole milliseconds hide too much; Lima's own pages aren't fingerprinted.
    session.chrome('Services.prefs.setBoolPref("privacy.reduceTimerPrecision", false); return true;')

    def summary(values):
        if not values:
            return {"keystrokes": 0}
        return {"keystrokes": len(values), "medianMs": round(statistics.median(values), 2),
                "p95Ms": round(values[max(0, int(len(values) * .95) - 1)], 2), "maxMs": round(values[-1], 2)}

    for mode in ("classic", "structured"):
        structured = mode == "structured"
        session.editor(mode)
        note = session.create(f"Large {mode}", big)
        started = time.time()
        session.open(note["id"], structured=structured)
        opened = time.time() - started
        session.content("""
          const body = document.querySelector(args.structured ? ".ProseMirror" : ".page-body");
          body.focus();
          const target = [...body.querySelectorAll("p")][Math.floor(body.querySelectorAll("p").length / 2)];
          const range = document.createRange();
          range.setStart(target.firstChild, 10);
          range.collapse(true);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          await wait(200);
          // Key event to the laid-out page, after every handler and microtask has run.
          window.limaSamples = [];
          const channel = new MessageChannel();
          let stamp = null;
          channel.port1.onmessage = () => {
            if (stamp === null) return;
            void body.offsetHeight;
            window.limaSamples.push(performance.now() - stamp);
            stamp = null;
          };
          document.addEventListener("keydown", event => { stamp = event.timeStamp; }, true);
          document.addEventListener("input", () => channel.port2.postMessage(0));
          return true;
        """, structured=structured)
        entry = {"openSeconds": round(opened, 2)}
        if structured:
            # The page's own clock: from the start of its load to the laid-out editor.
            entry["openMs"] = round(session.content("return page.limaNoteEditor.openedMs;"), 1)
        # A fast burst, then single keys 400 ms apart so each one autosaves.
        for phase, keys, pause in (("burst", "lima " * 30, 0), ("withAutosave", "autosaving", 0.4)):
            session.content("window.limaSamples = []; if (args.structured) page.limaNoteEditor.timing.start(); return true;", structured=structured)
            if pause:
                for key in keys:
                    session.keys(key)
                    time.sleep(pause)
            else:
                session.keys(keys)
            time.sleep(0.6)
            samples = session.content("return { page: window.limaSamples, editor: args.structured ? JSON.parse(page.limaNoteEditor.timing.stop()) : null };",
                                      structured=structured)
            entry[phase] = summary(sorted(samples["page"]))
            if samples["editor"]:
                entry[phase]["editor"] = summary(sorted(samples["editor"]))
            check(entry[phase]["keystrokes"] >= len(keys) * .8, f"{mode} {phase}: the typing didn't land ({entry[phase]['keystrokes']} of {len(keys)})", failures)
            if structured:
                limit = TYPING_BUDGET_MS * scale
                check(entry[phase].get("p95Ms", 99) < limit, f"{phase}: typing p95 {entry[phase].get('p95Ms')} ms is over {limit:.1f} ms at 50,000 words", failures)
        landed = session.content('return document.querySelector(args.structured ? ".ProseMirror" : ".page-body").textContent.includes("lima lima lima");',
                                 structured=structured)
        check(landed, f"{mode}: the typed words aren't in the note", failures)
        if structured:
            entry["serializeMs"] = session.content("""
              const time = run => {
                const times = [];
                for (let i = 0; i < 5; i++) { const start = performance.now(); run(); times.push(performance.now() - start); }
                return Math.round(times.sort((a, b) => a - b)[2] * 100) / 100;
              };
              return { keepingUntouchedBlocks: time(() => page.limaNoteEditor.markdown()), fresh: time(() => page.limaNoteEditor.canonicalMarkdown()) };
            """)
            session.flush()
            stored = wait_for(lambda: "autosaving" in session.get(note["id"])["markdown"] and session.get(note["id"])["markdown"], 4.0) or ""
            check(stored.replace("lima " * 30, "", 1).replace("autosaving", "", 1) == big, "the large note didn't save just the typed words", failures)
        results["latency"][mode] = entry
        print(f"  {mode}: {entry}")


def setting(session, corpus, failures, results):
    print("The setting")
    # With no setting saved, a note opens in the new editor (the default).
    session.chrome('await LimaBridge.request("pages.takePref", { key: "notesEditor" }); return true;')
    note = session.create("Default", corpus["canonical-text.md"])
    session.open(note["id"], structured=True)
    default = session.content('return !!document.querySelector(".ProseMirror") && !document.querySelector(".page-body[contenteditable=true]:not(.ProseMirror)");')
    check(default, "with no setting, a note didn't open in the new editor", failures)
    session.editor("classic")
    note = session.create("Setting", corpus["canonical-text.md"])
    session.open(note["id"], structured=False)
    classic = session.content('return { classic: !!document.querySelector(".page-body[contenteditable=true]"), pm: !!document.querySelector(".ProseMirror"), handle: !!page.limaNoteEditor, script: !!document.querySelector("script[src$=\'vendor/prosemirror.js\']") };')
    check(classic == {"classic": True, "pm": False, "handle": False, "script": False}, f"classic editor chosen: {classic}", failures)
    session.chrome('await LimaBridge.request("pages.takePref", { key: "notesEditor" }); return true;')
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=notes"})
    toggle = session.content("""
      for (let i = 0; i < 50; i++) {
        const label = [...document.querySelectorAll("label.toggle")].find(node => node.textContent.includes("Use the classic editor"));
        if (label) return { found: true, checked: label.querySelector("input").checked, inAdvanced: !!label.closest("details") };
        await wait(100);
      }
      return { found: false };
    """)
    check(toggle == {"found": True, "checked": False, "inAdvanced": True}, f"Settings → Notes → Advanced: {toggle}", failures)
    results["setting"] = {"newEditorByDefault": bool(default), "classicStillOpens": classic["classic"] and not classic["pm"], "toggle": toggle}


def main(app, report=None):
    corpus = {path.name: path.read_text() for path in sorted(FIXTURES.glob("*.md"))}
    failures = []
    results = {"roundTrip": {}, "writing": {}}
    with tempfile.TemporaryDirectory(prefix="lima-editor-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            session = Session(lima)
            setting(session, corpus, failures, results)
            round_trips(session, corpus, failures, results)
            writing(session, failures, results)
            interactive(session, corpus, failures, results)
            latency(session, failures, results)
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if report:
        Path(report).write_text(json.dumps(results, indent=2) + "\n")
    print(json.dumps(results["latency"], indent=2))
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Notes editor: setting, round trip, writing basics, interactive blocks and latency passed.")


if __name__ == "__main__":
    arguments = sys.argv[1:]
    out = arguments[arguments.index("--json") + 1] if "--json" in arguments else None
    main(Path(arguments[0]).resolve(), out)
