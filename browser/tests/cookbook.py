#!/usr/bin/env python3
"""The Cookbook in a packaged Lima: recipes saved from fixture pages land in
the Cookbook's own store (not the Notebook); recipe notes move in once, with
Undo putting them back in Recipes; the contents list chapters with page
numbers, search finds by ingredient, ← turns the page; a recipe in parts asks
which part first and names the order; a long recipe keeps the current step in
view and a very long step wraps inside its page; the drawn timer starts and
Add 5 min adds five minutes; deleting a recipe has Undo; a narrow window
shows one page at a time; LimaCookbook.list answers Lima Search.

  python3 browser/tests/cookbook.py build/Lima.app
"""
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "recipes"

SETUP = r"""
const [fixtures] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
  const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { detectRecipe } = ChromeUtils.importESModule("resource://lima/ui/recipe-detect.sys.mjs");
  const { recipeMarkdown } = ChromeUtils.importESModule("resource://lima/ui/recipe.sys.mjs");
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => window.setTimeout(resolve, 250));
  const read = async name => detectRecipe(new DOMParser().parseFromString(await IOUtils.readUTF8(`${fixtures}/${name}`), "text/html"),
    { url: `https://recipes.example/${name}` });
  const ids = {};
  for (const name of ["wprm-yoast-graph.html", "microdata-classic.html", "rdfa-lite.html", "blog-no-schema.html", "plugin-markup-only.html",
    "sections/headings-per-part.html", "sections/tasty-groups.html"]) {
    const { record } = await LimaCookbook.save(await read(name));
    ids[name] = record.id;
  }
  // Saving the same page again updates it, never a second copy.
  const again = await LimaCookbook.save(await read("rdfa-lite.html"));
  // A long recipe, and one very long step.
  const long = await read("blog-no-schema.html");
  long.title = "Thirty-step cassoulet";
  long.source = { url: "https://recipes.example/cassoulet", site: "recipes.example" };
  long.steps = Array.from({ length: 30 }, (_, index) => ({ text: index === 12
    ? "Now the long one: " + "stir the beans gently with a wooden spoon, scraping the bottom of the pot so nothing catches, ".repeat(9) + "and simmer for 20 minutes."
    : `Step ${index + 1}: stir the pot and simmer for ${index % 5 + 2} minutes.` }));
  ids.long = (await LimaCookbook.save(long)).record.id;
  // A recipe note saved before the Cookbook, filed in Recipes, and a plain note.
  const old = await read("partial-schema.html");
  const recipeNote = await LimaNotesBookmarks.createNote({ title: old.title, markdown: recipeMarkdown(old) + "\nExtra lime next time.\n" });
  await LimaNotesBookmarks.organize(recipeNote.id, "Recipes");
  const plain = await LimaNotesBookmarks.createNote({ title: "Groceries", markdown: "Eggs, milk" });
  Services.prefs.clearUserPref("lima.cookbook.migrated");
  return { ids, updated: again.updated, sameId: again.record.id === ids["rdfa-lite.html"], recipeNote: recipeNote.id, plain: plain.id };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

MIGRATE = r"""
const [noteId, plainId] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
  const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const inBookmarks = async id => (await LimaNotesBookmarks.noteBookmarks()).some(entry => entry.noteId === id);
  const first = await LimaCookbook.migrate(window);
  const record = await LimaCookbook.get(`note-${noteId}`);
  const moved = { first, title: record?.title, note: record?.note, fromNote: record?.fromNote, steps: record?.recipe?.steps?.length,
    noteGone: !(await inBookmarks(noteId)), plainKept: await inBookmarks(plainId), pref: Services.prefs.getStringPref("lima.cookbook.migrated", "") };
  const toast = document.getElementById("lima-action-notice");
  moved.toast = toast?.textContent ?? "";
  toast?.querySelector(".lima-toast-undo")?.click();
  for (let i = 0; i < 50 && !(await inBookmarks(noteId)); i++) await wait(100);
  for (let i = 0; i < 30 && await LimaCookbook.get(`note-${noteId}`); i++) await wait(100);
  const location = await LimaNotesBookmarks.location(noteId).catch(() => null);
  const undone = { noteBack: await inBookmarks(noteId), recordGone: !(await LimaCookbook.get(`note-${noteId}`)),
    pref: Services.prefs.getStringPref("lima.cookbook.migrated", ""), folder: location?.title ?? location?.path ?? JSON.stringify(location) };
  // After Undo it doesn't move them again by itself; the command still can.
  const second = await LimaCookbook.migrate(window);
  return { moved, undone, second };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

OPEN = r"""
const [options] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
  const tab = LimaCookbook.open(window, options);
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  for (let i = 0; i < 60 && !String(tab.linkedBrowser.currentURI.spec).startsWith("about:lima?view=cookbook"); i++) await wait(100);
  await wait(800);
  return { url: tab.linkedBrowser.currentURI.spec, tabs: [...gBrowser.tabs].filter(entry => String(entry.linkedBrowser.currentURI.spec).startsWith("about:lima?view=cookbook")).length };
})().then(done, error => done({ error: String(error) }));
"""

CONTENTS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".cookbook-chapter"); i++) await wait(100);
  const chapters = [...document.querySelectorAll(".cookbook-chapter")].map(node =>
    [node.querySelector(".cookbook-chapter-name").textContent, node.querySelector(".cookbook-chapter-page").textContent]);
  const drawings = document.querySelectorAll(".cookbook-left .cookbook-drawing path.cookbook-ink").length;
  const recent = [...document.querySelectorAll(".cookbook-right .cookbook-card-title")].map(node => node.textContent);
  const title = document.querySelector(".cookbook-title")?.textContent;
  const serif = getComputedStyle(document.querySelector(".cookbook-title")).fontStyle;
  // → turns to the chapter pages; ← comes back.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await wait(400);
  const turned = document.querySelector(".cookbook-book").dataset.view;
  const pageCards = document.querySelectorAll(".cookbook-page .cookbook-card").length;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  await wait(400);
  const back = document.querySelector(".cookbook-book").dataset.view;
  // Search: an ingredient finds its recipe.
  const search = document.querySelector(".cookbook-search");
  search.value = "yeast";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(200);
  const hits = [...document.querySelectorAll(".cookbook-hit")].map(node => node.dataset.recipe);
  search.value = "";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  return { chapters, drawings, recent, title, serif, turned, pageCards, back, hits };
})().then(done, error => done({ error: String(error) }));
"""

PARTS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".cookbook-ask"); i++) await wait(100);
  const asked = document.querySelector(".cookbook-ask")?.textContent;
  const choices = [...document.querySelectorAll(".cookbook-right .cookbook-pill")].map(node => node.textContent);
  [...document.querySelectorAll(".cookbook-right .cookbook-pill")].find(node => node.textContent.startsWith("Filling first"))?.click();
  for (let i = 0; i < 60 && !document.querySelector(".cookbook-steps.cooking [data-current]"); i++) await wait(100);
  const current = document.querySelector(".cookbook-steps.cooking [data-current]");
  return { asked, choices, line: document.querySelector(".cookbook-parts")?.textContent, current: current?.dataset.step,
    label: document.querySelector(".cookbook-right-head .cookbook-label")?.textContent,
    highlighted: !!current?.querySelector("mark.cookbook-highlight"), hints: [...(current?.querySelectorAll(".cookbook-hint") ?? [])].map(node => node.textContent) };
})().then(done, error => done({ error: String(error) }));
"""

LONG = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".cookbook-steps.cooking [data-current]"); i++) await wait(100);
  const label = () => document.querySelector(".cookbook-right-head .cookbook-label")?.textContent;
  const first = label();
  for (let i = 0; i < 12; i++) {
    const before = label();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    for (let j = 0; j < 40 && label() === before; j++) await wait(50);
  }
  await wait(700);
  const current = document.querySelector(".cookbook-steps.cooking [data-current]");
  const scroll = document.querySelector(".cookbook-right .cookbook-scroll");
  const box = scroll.getBoundingClientRect();
  const step = current.getBoundingClientRect();
  const text = current.querySelector(".cookbook-step-text");
  const scrolled = scroll.scrollTop > 0 && scroll.scrollHeight > scroll.clientHeight;
  const wraps = text.scrollWidth <= text.clientWidth + 1 && scroll.scrollWidth <= scroll.clientWidth + 1;
  // ⌫ goes back a step.
  const before = label();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  for (let j = 0; j < 40 && label() === before; j++) await wait(50);
  const backed = label();
  // The drawn timer: Start, then Add 5 min.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  for (let j = 0; j < 40 && label() === backed; j++) await wait(50);
  await wait(200);
  const startButton = [...document.querySelectorAll(".cookbook-timer .cookbook-pill")].find(node => node.textContent.startsWith("Start"));
  startButton?.click();
  for (let j = 0; j < 40 && document.querySelector(".cookbook-timer")?.dataset.state !== "running"; j++) await wait(50);
  const dial = !!document.querySelector(".cookbook-timer svg.cookbook-dial");
  const running = document.querySelector(".cookbook-timer")?.dataset.state;
  [...document.querySelectorAll(".cookbook-timer .cookbook-pill")].find(node => node.textContent === "Add 5 min")?.click();
  await wait(400);
  // esc leaves Cook along, then the recipe.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(300);
  const leftCooking = !document.querySelector(".cookbook-steps.cooking");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(400);
  return { first, twelfth: before, backed, current: current.dataset.step, size: current.dataset.size,
    inView: step.top >= box.top - 1 && step.top < box.bottom, wraps, scrolled, dial, running, leftCooking, contents: document.querySelector(".cookbook-book")?.dataset.view };
})().then(done, error => done({ error: String(error) }));
"""

TIMERS = r"""
const [id] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
  const timer = LimaRecipeTimers.list().timers.find(entry => entry.recipe === `cookbook:${id}`);
  return { found: !!timer, cookbook: timer?.cookbook, durationMs: timer?.durationMs, state: timer?.state };
})().then(done, error => done({ error: String(error) }));
"""

NARROW = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  await wait(600);
  const shown = [...document.querySelectorAll(".cookbook-page")].filter(node => getComputedStyle(node).display !== "none").length;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await wait(400);
  const side = document.querySelector(".cookbook-book").dataset.side;
  const right = getComputedStyle(document.querySelector(".cookbook-right")).display !== "none";
  return { width: innerWidth, shown, side, right };
})().then(done, error => done({ error: String(error) }));
"""

REMOVE = r"""
const [id] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  await LimaCookbook.remove(window, id);
  const gone = !(await LimaCookbook.get(id));
  const toast = document.getElementById("lima-action-notice");
  const text = toast?.textContent ?? "";
  toast?.querySelector(".lima-toast-undo")?.click();
  for (let i = 0; i < 30 && !(await LimaCookbook.get(id)); i++) await wait(100);
  const list = await LimaCookbook.list({ query: "chicken" });
  const all = await LimaCookbook.list({ limit: 500 });
  return { gone, text, back: !!(await LimaCookbook.get(id)), list: list.map(item => [item.title, item.matched, item.url.startsWith("about:lima?view=cookbook&recipe=")]),
    count: all.length, drawing: LimaCookbook.drawing(all[0]?.drawing).lines.length > 0 };
})().then(done, error => done({ error: String(error) }));
"""


def content(lima, script, args=()):
    lima.send("Marionette:SetContext", {"value": "content"})
    handles = lima.send("WebDriver:GetWindowHandles", {})
    for handle in handles.get("value", handles) if isinstance(handles, dict) else handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        if lima.send("WebDriver:GetCurrentURL", {})["value"].startswith("about:lima?view=cookbook"):
            return lima.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": list(args), "newSandbox": True})["value"]
    raise RuntimeError("The Cookbook isn't open.")


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    failures = []

    def check(ok, what):
        if not ok:
            failures.append(what)

    with tempfile.TemporaryDirectory(prefix="lima-cookbook-") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
            setup = run_script(lima.send, "chrome", SETUP, [str(FIXTURES)])
            if "error" in setup:
                raise RuntimeError(setup)
            ids = setup["ids"]
            check(setup.get("updated") and setup.get("sameId"), f"saving a page twice updates it: {setup}")
            migrated = run_script(lima.send, "chrome", MIGRATE, [setup["recipeNote"], setup["plain"]])
            moved, undone = migrated.get("moved", {}), migrated.get("undone", {})
            check(moved.get("first", {}).get("moved") == 1 and moved.get("title") == "Classic Guacamole" and moved.get("note") == "Extra lime next time."
                  and moved.get("steps") == 4 and moved.get("noteGone") and moved.get("plainKept") and moved.get("pref") == "done"
                  and "moved to the Cookbook" in moved.get("toast", ""), f"migration: {migrated}")
            check(undone.get("noteBack") and undone.get("recordGone") and undone.get("pref") == "undone" and "Recipes" in str(undone.get("folder")),
                  f"migration undo: {migrated}")
            check(migrated.get("second", {}).get("moved") == 0, f"no second automatic move: {migrated}")

            opened = run_script(lima.send, "chrome", OPEN, [{}])
            check(opened.get("url") == "about:lima?view=cookbook", f"open: {opened}")
            seen = content(lima, CONTENTS)
            names = [name for name, _ in seen.get("chapters", [])]
            check(len(names) >= 3 and seen.get("chapters", [[None, None]])[0][1] == "3" and "Breads" in names and seen.get("drawings", 0) > 6
                  and seen.get("title") == "Cookbook" and seen.get("serif") == "italic" and len(seen.get("recent", [])) == 4, f"contents: {seen}")
            check(seen.get("turned") == "pages" and seen.get("pageCards", 0) >= 1 and seen.get("back") == "contents", f"turning pages: {seen}")
            check(seen.get("hits") == [ids["plugin-markup-only.html"]], f"search by an ingredient: {seen}")

            run_script(lima.send, "chrome", OPEN, [{"recipeId": ids["sections/headings-per-part.html"], "cookAlong": True}])
            parts = content(lima, PARTS)
            check(parts.get("asked") == "Which part first?" and any(choice.startswith("Crust first") for choice in parts.get("choices", []))
                  and parts.get("line") == "Filling, then crust" and parts.get("current") == "2" and parts.get("highlighted")
                  and parts.get("label") == "Cook along · step 1 of 5", f"parts: {parts}")
            check(any(hint.startswith("Uses") for hint in parts.get("hints", [])), f"step hints: {parts}")

            reopened = run_script(lima.send, "chrome", OPEN, [{"recipeId": ids["long"], "cookAlong": True}])
            check(reopened.get("tabs") == 1, f"the Cookbook keeps one tab: {reopened}")
            long = content(lima, LONG)
            check(long.get("first") == "Cook along · step 1 of 30" and long.get("twelfth") == "Cook along · step 13 of 30"
                  and long.get("current") == "12" and long.get("size") == "very-long", f"long recipe steps: {long}")
            check(long.get("inView") and long.get("wraps") and long.get("scrolled"), f"the current step stays in view and wraps: {long}")
            check(long.get("backed") == "Cook along · step 12 of 30", f"⌫ goes back: {long}")
            check(long.get("dial") and long.get("running") == "running", f"the drawn timer: {long}")
            check(long.get("leftCooking") and long.get("contents") == "contents", f"esc leaves Cook along, then the recipe: {long}")
            timer = run_script(lima.send, "chrome", TIMERS, [ids["long"]])
            # Step 13 says 20 minutes; Add 5 min makes it 25.
            check(timer.get("found") and timer.get("cookbook") == ids["long"] and timer.get("durationMs") == 25 * 60000, f"Add 5 min: {timer}")

            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.send("WebDriver:SetWindowRect", {"width": 900, "height": 760})
            time.sleep(0.5)
            narrow = content(lima, NARROW)
            check(narrow.get("shown") == 1 and narrow.get("side") == "1" and narrow.get("right"), f"narrow window, one page: {narrow}")
            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})

            removed = run_script(lima.send, "chrome", REMOVE, [ids["microdata-classic.html"]])
            check(removed.get("gone") and "Recipe deleted" in removed.get("text", "") and removed.get("back"), f"delete with Undo: {removed}")
            check(removed.get("list") and removed["list"][0][0] == "Creamy Tuscan Chicken Pasta" and all(entry[2] for entry in removed["list"])
                  and removed.get("count") == 8 and removed.get("drawing"), f"LimaCookbook.list: {removed}")
        finally:
            lima.shut_down()
    if failures:
        print("FAIL\n" + "\n".join(failures))
        sys.exit(1)
    print("ok: saved to the Cookbook, recipe notes moved once with Undo, contents, turning, search, parts, long steps in view, "
          "the drawn timer and Add 5 min, delete with Undo, one page when narrow, list for Lima Search")


if __name__ == "__main__":
    main()
