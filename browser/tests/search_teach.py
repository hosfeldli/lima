#!/usr/bin/env python3
"""Teaching Lima Search from a miss, in a packaged Lima, with learning off.

A query that misses ends its results with "Not what you're looking for?",
reached with the arrow keys. ↩ opens the teach view (a "Teach “tax”" token,
the field starting with your words); other words find the note, and a page
closed into Browsing Rewind; ↩ teaches Lima, and you're back at the results
with it first and marked "taught", with Undo in the toast. Close variants
("taxes", "my tax") put it first too; other words don't. Not This sinks a
result below the rest and out of Best Match; Show Again brings it back.
Settings lists what you taught, and Forget removes it. Private windows
offer nothing and use nothing. Learning stays off throughout.

    python3 browser/tests/search_teach.py build/Lima.app [--shots DIR]

With --shots, pictures of each step in light and dark go to DIR.
"""
import base64
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima, run_script

COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, tries = 80) => { for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await wait(100); } return null; };
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
const { LimaLearning } = ChromeUtils.importESModule("resource://lima/LimaLearning.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const panel = (win = window) => LimaSearchPanel.panelFor(win);
const rows = (win = window) => [...win.document.querySelectorAll("#lima-search-results .lima-s-row")].map(node => ({ key: node.dataset.key,
  kind: node.dataset.kind, why: node.querySelector(".lima-s-why")?.dataset.why ?? null, section: node.closest("[data-section]")?.dataset.section ?? null,
  text: node.textContent }));
const type = async (text, win = window) => {
  const p = panel(win);
  p.input.value = text;
  p.input.dispatchEvent(new win.Event("input", { bubbles: true }));
  await wait(60);
  await until(() => p.settled() && !p.pending);
  await wait(300);
};
const key = (name, extra = {}) => panel().input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }));
const toasts = () => [...document.querySelectorAll(".lima-toast")].map(node => node.textContent);
const run = task => task().then(value => done(value ?? true), error => done({ error: String(error), stack: error.stack }));
"""

SETUP = COMMON + r"""
run(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
  await gZenStartup.promiseInitialized;
  Services.prefs.setBoolPref("browser.search.suggest.enabled", false);
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const snapshot = await LimaBridge.request("learning.snapshot");
  const note = await LimaBridge.request("notes.create", { title: "Blue folder", markdown: "Everything from the kitchen drawer, sorted by month." });
  await LimaBridge.request("browsing.record", { entries: [{ id: "rw-teach", url: "https://forms.example.org/w2-archive", title: "W-2 form archive",
    at: Date.now() - 3_600_000, reason: "closed" }] });
  const now = new Date();
  await PlacesUtils.history.insertMany([
    { url: "https://budget.example.com/planner", title: "Budget planner", visits: [{ date: now }] },
    { url: "https://sheets.example.net/budget", title: "Budget sheet", visits: [{ date: now }] },
  ]);
  window.__teach = { note: note.id };
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  return { off: snapshot.enabled === false && !Services.prefs.getBoolPref("lima.learning.enabled", false), note: note.id,
    command: LimaCommands.list({ win: window, isPrivate: false }).some(command => command.id === "search:taught") };
});
"""

# A query that misses: the quiet last row, reached from the keyboard.
MISS = COMMON + r"""
run(async () => {
  LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
  LimaSearchPanel.open(window, "");
  await until(() => panel()?.isOpen);
  await type("tax");
  const last = await until(() => rows().at(-1)?.kind === "teach");
  const before = rows().map(row => row.key);
  for (let i = 0; i < 60 && panel().selectedKey !== "teach"; i++) { key("ArrowDown"); await wait(40); }
  return { teachLast: !!last, reached: panel().selectedKey === "teach", firstBefore: before[0], rows: before };
});
"""

# ↩ on it: the teach view, then other words find the note.
FIND = COMMON + r"""
run(async () => {
  const p = panel();
  key("Enter");
  await until(() => p.teaching);
  await wait(300);
  const chip = document.getElementById("lima-search-teach-chip");
  const opened = { teaching: p.teaching?.query, chip: chip.hidden ? "" : chip.textContent, value: p.input.value,
    title: document.getElementById("lima-search-list-title").textContent };
  await type("blue folder");
  const found = await until(() => rows().find(row => row.key.includes(window.__teach.note)));
  if (found) p.select(found.key);
  await wait(300);
  const foot = document.getElementById("lima-search-foot").textContent;
  return { ...opened, found: !!found, foot };
});
"""

# ↩ teaches Lima: back at "tax" with the note first, and Undo in the toast.
TEACH = COMMON + r"""
run(async () => {
  const p = panel();
  key("Enter");
  await until(() => !p.teaching);
  await until(() => p.settled() && !p.pending);
  await wait(400);
  const first = rows()[0] ?? {};
  const said = await until(() => toasts().find(text => /Taught: “tax” →/.test(text) && /Undo/.test(text)));
  const snapshot = await LimaBridge.request("learning.snapshot");
  return { back: p.input.value === "tax", first: first.key, why: first.why, noteFirst: first.key?.startsWith("taught:") && /Blue folder/.test(first.text),
    toast: said ?? toasts(), stillOff: snapshot.enabled === false, lessons: snapshot.lessons?.map(lesson => lesson.text) };
});
"""

# Undo takes it back; teaching it again; close variants; other words.
VARIANTS = COMMON + r"""
run(async () => {
  const p = panel();
  const undo = [...document.querySelectorAll(".lima-toast")].find(node => /Taught: “tax”/.test(node.textContent))?.querySelector(".lima-toast-undo");
  undo?.click();
  const undone = !!await until(() => !LimaLearning.lessons(window).length);
  await type("tax");
  const afterUndo = rows()[0]?.why !== "taught";
  // Teach it again, all from the keyboard and the teach view.
  p.openTeach("tax");
  await type("blue folder");
  const found = await until(() => rows().find(row => row.key.includes(window.__teach.note)));
  p.select(found.key);
  key("Enter");
  await until(() => !p.teaching);
  const firstFor = async text => { await type(text); return rows()[0]?.why === "taught" && /Blue folder/.test(rows()[0].text); };
  const result = { undone, afterUndo, again: await firstFor("tax"), plural: await firstFor("taxes"), small: await firstFor("my tax"),
    tooShort: !(await firstFor("ta")), otherWords: !(await firstFor("tax return")) };
  // A page closed into Browsing Rewind, taught for "forms".
  await type("forms");
  p.openTeach("forms");
  await type("W-2 form archive");
  const rewind = await until(() => rows().find(row => row.key === "rewind:rw-teach"));
  if (rewind) { p.select(rewind.key); key("Enter"); await until(() => !p.teaching); }
  await until(() => p.settled() && !p.pending);
  await wait(300);
  result.rewindFound = !!rewind;
  result.rewindFirst = rows()[0]?.why === "taught" && /W-2 form archive/.test(rows()[0]?.text ?? "");
  return result;
});
"""

# Not This: the result sinks below the rest and out of Best Match.
NOT_THIS = COMMON + r"""
run(async () => {
  const p = panel();
  await type("budget");
  // History answers after the quick sources; wait for its rows.
  await until(() => rows().some(row => row.kind === "history" || row.kind === "bookmark"));
  const pick = rows().find(row => row.kind === "history" || row.kind === "bookmark");
  const item = p.items.find(entry => entry.key === pick?.key);
  const action = item && p.previewActions(item).find(entry => entry.key === "act:not-this");
  if (action) await p.runPreviewAction(action);
  await until(() => p.settled() && !p.pending);
  const sunk = await until(() => rows().find(row => row.why === "sunk"));
  await wait(300);
  const list = rows().filter(row => row.kind !== "teach");
  const said = await until(() => toasts().find(text => /Not this for “budget”/.test(text) && /Undo/.test(text)));
  return { offered: !!action, label: action?.title, sunk: !!sunk && sunk.text.includes(pick.text.slice(0, 12)), last: list.at(-1)?.why === "sunk",
    notBest: !rows().some(row => row.section === "best" && row.why === "sunk"), toast: said ?? toasts(), keys: list.map(row => `${row.key}:${row.why}`) };
});
"""

SHOW_AGAIN = COMMON + r"""
run(async () => {
  const p = panel();
  const sunk = p.items.find(entry => entry.sunk);
  const action = sunk && p.previewActions(sunk).find(entry => entry.key === "act:show-again");
  if (action) await p.runPreviewAction(action);
  await until(() => p.settled() && !p.pending);
  await wait(300);
  return { offered: !!action, back: !rows().some(row => row.why === "sunk") };
});
"""

# Private windows offer nothing and use nothing.
PRIVATE = COMMON + r"""
run(async () => {
  const win = OpenBrowserWindow({ private: true });
  await new Promise(resolve => win.addEventListener("load", resolve, { once: true }));
  await until(() => win.gBrowser && win.document.getElementById("tabbrowser-tabbox"), 80);
  await wait(800);
  LimaSearchPanel.open(win, "");
  await until(() => panel(win)?.isOpen);
  await type("tax", win);
  const list = rows(win);
  const taught = await LimaLearning.teach(win, { kind: "first", query: "weather", target: "url:https://weather.example.com/", title: "Weather" });
  const result = { quiet: !list.some(row => row.kind === "teach" || row.why === "taught"), noLessons: LimaLearning.lessons(win).length === 0, refused: taught === null,
    keys: list.map(row => row.key) };
  panel(win).close({ restoreFocus: false });
  win.close();
  return result;
});
"""

# Settings lists them; Forget removes one, and Search stops using it.
FORGET = COMMON + r"""
run(async () => {
  const snapshot = await LimaBridge.request("learning.snapshot");
  const tax = snapshot.lessons.find(lesson => lesson.kind === "first" && lesson.query === "tax");
  const listed = !!tax && /^Taught: “tax” → .*Blue folder/.test(tax.text) && snapshot.lessons.some(lesson => /^Taught: “forms” → .*W-2 form archive/.test(lesson.text))
    && snapshot.totals.lessons === snapshot.lessons.length;
  const after = await LimaBridge.request("learning.forget", { lesson: tax.id });
  panel().close({ restoreFocus: false });
  LimaSearchPanel.open(window, "");
  await until(() => panel()?.isOpen);
  await until(() => !LimaLearning.lessons(window).some(lesson => lesson.id === tax.id));
  await type("tax");
  const forgotten = !after.lessons.some(lesson => lesson.id === tax.id) && rows()[0]?.why !== "taught";
  panel().close({ restoreFocus: false });
  return { listed, forgotten, texts: snapshot.lessons.map(lesson => lesson.text) };
});
"""

OPEN_SETTINGS = COMMON + r"""
run(async () => {
  const tab = gBrowser.addTrustedTab("about:lima?view=integrations&section=privacy");
  gBrowser.selectedTab = tab;
  await wait(3500);
  return true;
});
"""

SETTINGS_LIST = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 60 && !document.querySelector(".learning-taught [data-lesson]"); i++) await new Promise(resolve => setTimeout(resolve, 150));
  const items = [...document.querySelectorAll(".learning-taught [data-lesson]")];
  return { count: items.length, text: items.map(item => item.textContent), forget: items.every(item => item.querySelector("button")?.textContent === "Forget") };
})().then(done, error => done({ error: String(error) }));
"""

THEME = r"""
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.theme", arguments[0]);
setTimeout(() => done(document.getElementById("lima-search-scrim")?.getAttribute("lima-theme")), 500);
"""


def main(app, shots=None):
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f": {detail}"))
        if not ok:
            failures.append(name)

    with tempfile.TemporaryDirectory(prefix="lima-teach-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})

            def chrome(script, args=None):
                value = lima.run(script) if args is None else lima.run_args(script, args)
                if isinstance(value, dict) and "error" in value:
                    raise RuntimeError(value)
                return value

            def shoot(name):
                if not shots:
                    return
                for theme in ("light", "dark"):
                    chrome(THEME, theme)
                    time.sleep(0.3)
                    lima.send("Marionette:SetContext", {"value": "chrome"})
                    picture = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                    shots.mkdir(parents=True, exist_ok=True)
                    (shots / f"{name}-{theme}.png").write_bytes(base64.b64decode(picture))
                chrome(THEME, "system")

            setup = chrome(SETUP)
            expect("learning is off", setup["off"], setup)
            expect("⌘K has What You Taught Search", setup["command"], setup)

            miss = chrome(MISS)
            expect("a miss ends with “Not what you're looking for?”", miss["teachLast"], miss["rows"])
            expect("the arrow keys reach it", miss["reached"], miss)
            shoot("teach-row")

            find = chrome(FIND)
            expect("↩ opens the teach view with the words", find["teaching"] == "tax" and find["value"] == "tax" and "Teach “tax”" in find["chip"], find)
            expect("the teach view asks what you meant", find["title"] == "What did you mean by “tax”?", find["title"])
            expect("other words find the note", find["found"], find)
            expect("the footer says ↩ Teach Lima", "Teach Lima" in find["foot"] and "Back to the results" in find["foot"], find["foot"])
            shoot("teach-view")

            teach = chrome(TEACH)
            expect("teaching puts it first, marked taught", teach["back"] and teach["noteFirst"] and teach["why"] == "taught", teach)
            expect("the toast says what was taught, with Undo", isinstance(teach["toast"], str), teach["toast"])
            expect("learning stayed off", teach["stillOff"], teach)
            shoot("taught")

            variants = chrome(VARIANTS)
            expect("Undo takes it back", variants["undone"] and variants["afterUndo"], variants)
            expect("teaching again from the teach view", variants["again"], variants)
            expect("close variants put it first", variants["plural"] and variants["small"], variants)
            expect("too few letters and other words don't", variants["tooShort"] and variants["otherWords"], variants)
            expect("Browsing Rewind's pages can be taught", variants["rewindFound"] and variants["rewindFirst"], variants)

            not_this = chrome(NOT_THIS)
            expect("Not This is offered", not_this["offered"] and not_this["label"] == "Not This for “budget”", not_this)
            expect("Not This sinks it below the rest", not_this["sunk"] and not_this["last"] and not_this["notBest"], not_this["keys"])
            expect("its toast has Undo", isinstance(not_this["toast"], str), not_this["toast"])
            shoot("not-this")
            again = chrome(SHOW_AGAIN)
            expect("Show Again brings it back", again["offered"] and again["back"], again)

            private = chrome(PRIVATE)
            expect("private windows offer and use nothing", private["quiet"] and private["noLessons"] and private["refused"], private)

            chrome(OPEN_SETTINGS)
            lima.send("Marionette:SetContext", {"value": "content"})
            handles = lima.send("WebDriver:GetWindowHandles", {})
            listed = None
            for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                if lima.send("WebDriver:GetCurrentURL", {})["value"].startswith("about:lima?view=integrations"):
                    listed = run_script(lima.send, "content", SETTINGS_LIST)
                    break
            expect("Settings lists what you taught, each with Forget", isinstance(listed, dict) and listed.get("count", 0) >= 2 and listed.get("forget"), listed)
            lima.send("Marionette:SetContext", {"value": "chrome"})

            forget = chrome(FORGET)
            expect("the snapshot lists lessons in words", forget["listed"], forget["texts"])
            expect("Forget removes one, and Search stops using it", forget["forgotten"], forget)
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if failures:
        print(f"\n{len(failures)} teaching check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print("\nTeaching Lima Search passed: a miss offers “Not what you're looking for?”, the teach view finds notes and Rewind pages, Teach Lima "
          "puts them first for close variants with Undo, Not This sinks and Show Again restores, Settings lists and Forget removes, private windows "
          "stay out, all with learning off.")


if __name__ == "__main__":
    arguments = sys.argv[1:]
    out = None
    if "--shots" in arguments:
        index = arguments.index("--shots")
        out = Path(arguments[index + 1]).resolve()
        del arguments[index:index + 2]
    main(Path(arguments[0]).resolve(), out)
