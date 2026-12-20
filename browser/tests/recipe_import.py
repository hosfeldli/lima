#!/usr/bin/env python3
"""Recipes end to end in a packaged Lima: every saved recipe page in
fixtures/recipes is recognized when it loads (the page menu offers Save
Recipe) and read with the right title and counts, pages that only mention
food aren't; Save Recipe makes a note with the photo, step timers, the
timeline and the appendix; a timer keeps running across a reload and says
when it's done; Cook along runs through the steps.

  python3 browser/tests/recipe_import.py build/Lima.app
"""
import functools
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from source_smoke import run_script

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "recipes"
EXPECTED = {
    "wprm-yoast-graph.html": ("Creamy Tuscan Chicken Pasta", 11, 5),
    "tasty-broken-json.html": ("Brown Butter Chocolate Chip Cookies", 9, 6),
    "news-cooking-array.html": ("Miso-Butter Roast Chicken With Acorn Squash Panzanella", 17, 7),
    "broadcaster-main-entity.html": ("Easy chicken korma", 12, 4),
    "food-lab-cdata.html": ("Foolproof Pan Pizza", 8, 5),
    "microdata-classic.html": ("Grandma Ruth's Banana Bread", 8, 5),
    "rdfa-lite.html": ("Shakshuka with Feta", 9, 5),
    "blog-no-schema.html": ("My Weeknight Black Bean Soup", 11, 5),
    "blog-paragraph-steps.html": ("Blueberry Oat Muffins", 10, 5),
    "string-instructions.html": ("Slow-Cooker Beef Ragù", 11, 5),
    "carousel-and-sections.html": ("Lemon ricotta pancakes with blueberry compote", 11, 5),
    "plugin-markup-only.html": ("Overnight Focaccia", 7, 5),
    "partial-schema.html": ("Classic Guacamole", 7, 4),
    "not-a-recipe-article.html": None,
    "not-a-recipe-product.html": None,
}
# Recipes in parts (fixtures/recipes/sections): each ingredient in its group
# and each step in its section, read in the real browser as in the node tests.
SECTIONS = json.loads((FIXTURES / "sections" / "expected.json").read_text())
for _name, _want in SECTIONS.items():
    EXPECTED[f"sections/{_name}"] = (_want["title"], _want["ingredients"], _want["steps"])
HERO = "https://weeknightskillet.example/wp-content/uploads/2026/03/tuscan-pasta-1200.jpg"


class Pages(http.server.SimpleHTTPRequestHandler):
    """The fixtures, with the pasta photo served from here."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FIXTURES), **kwargs)

    def do_GET(self):
        if self.path.endswith(".html"):
            body = (FIXTURES / self.path.lstrip("/")).read_text().replace(HERO, f"http://127.0.0.1:{self.server.server_address[1]}/hero.jpg")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body.encode())
            return
        super().do_GET()

    def log_message(self, *_):
        pass


RECOGNIZE = r"""
const [root, names] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaRecipes } = ChromeUtils.importESModule("resource://lima/LimaRecipes.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const menu = document.getElementById("contentAreaContextMenu");
  const out = {};
  for (const name of names) {
    const url = `${root}/${name}`;
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal });
    gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    for (let i = 0; i < 100 && (browser.currentURI.spec !== url || browser.webProgress?.isLoadingDocument); i++) await wait(100);
    for (let i = 0; i < 20 && !LimaRecipes.isRecipePage(browser); i++) await wait(50);
    const recipe = await LimaRecipes.pageRecipe(browser);
    // The page menu: Save Recipe shows on recipe pages only.
    const original = window.gContextMenu;
    window.gContextMenu = { browser, isTextSelected: false, selectionInfo: { fullText: "" } };
    menu.dispatchEvent(new Event("popupshowing"));
    const offered = !document.getElementById("lima-page-save-recipe").hidden;
    window.gContextMenu = original;
    out[name] = { hinted: LimaRecipes.isRecipePage(browser), offered,
      recipe: recipe && [recipe.title, recipe.ingredients.length, recipe.steps.length],
      groups: recipe && recipe.ingredients.map(item => item.group ?? ""), sections: recipe && recipe.steps.map(step => step.section ?? "") };
    gBrowser.removeTab(tab);
  }
  return out;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

SAVE = r"""
const [url] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaRecipes } = ChromeUtils.importESModule("resource://lima/LimaRecipes.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.currentURI.spec !== url || tab.linkedBrowser.webProgress?.isLoadingDocument); i++) await wait(100);
  const result = await LimaRecipes.importFrom(window, tab.linkedBrowser);
  if (!result?.note) return { error: result?.error ?? "no note" };
  const note = await LimaBridge.request("notes.get", { id: result.note.id });
  for (let i = 0; i < 60 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?note="); i++) await wait(100);
  return { id: note.id, opened: gBrowser.selectedBrowser.currentURI.spec, block: note.markdown.includes("```recipe"),
    photo: /"image":"lima-attachment:[\w-]+"/.test(note.markdown) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

NOTE_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".recipe .recipe-step"); i++) await wait(100);
  const recipe = document.querySelector(".recipe");
  if (!recipe) return { error: "no recipe block", html: document.body.innerHTML.slice(0, 400) };
  for (let i = 0; i < 50 && recipe.querySelector(".recipe-hero")?.hidden; i++) await wait(100);
  return {
    steps: recipe.querySelectorAll(".recipe-step").length,
    ingredients: recipe.querySelectorAll(".recipe-ingredient").length,
    timers: [...recipe.querySelectorAll(".recipe-timer")].map(node => node.textContent),
    timeline: recipe.querySelectorAll(".recipe-timeline-bar").length,
    appendix: [...recipe.querySelectorAll(".recipe-appendix-block h4")].map(node => node.textContent),
    hero: !recipe.querySelector(".recipe-hero").hidden,
    facts: [...recipe.querySelectorAll(".recipe-fact-label")].map(node => node.textContent),
    // The recipe opens as itself, not in the step-by-step view.
    cooking: !!document.querySelector(".cooking-mode"),
  };
})().then(done, error => done({ error: String(error) }));
"""

CLICK_TIMER = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const chip = document.querySelector(".recipe .recipe-timer");
  chip.click();
  for (let i = 0; i < 40 && chip.dataset.state !== "running"; i++) await wait(100);
  // Servings scale the amounts.
  const amount = () => document.querySelector(".recipe-amount")?.textContent;
  const before = amount();
  document.querySelector(".recipe [aria-label='More servings']").click();
  await wait(100);
  return { state: chip.dataset.state, id: chip.dataset.timer, before, after: amount() };
})().then(done, error => done({ error: String(error) }));
"""

AFTER_RELOAD = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".recipe .recipe-timer[data-state]"); i++) await wait(100);
  const chip = document.querySelector(".recipe .recipe-timer");
  for (let i = 0; i < 40 && chip.dataset.state !== "running"; i++) await wait(100);
  return { state: chip.dataset.state, face: chip.textContent };
})().then(done, error => done({ error: String(error) }));
"""

COOK_ALONG = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  document.querySelector(".recipe .recipe-cook").click();
  for (let i = 0; i < 40 && !document.querySelector(".cooking-mode"); i++) await wait(100);
  const count = () => document.querySelector(".cooking-count")?.textContent;
  const first = count();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  for (let i = 0; i < 40 && count() === first; i++) await wait(100);
  const second = count();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(200);
  return { first, second, closed: !document.querySelector(".cooking-mode"), bar: !document.querySelector(".recipe-run").hidden,
    current: document.querySelector(".recipe-step[data-current]")?.dataset.step };
})().then(done, error => done({ error: String(error) }));
"""

FINISH = r"""
const [id] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const running = LimaRecipeTimers.list().timers.find(timer => timer.id === id)?.state;
  LimaRecipeTimers.finishNow(id);
  // While Lima isn't the active app the toast waits; coming back shows it.
  window.dispatchEvent(new Event("activate"));
  let notice = "";
  for (let i = 0; i < 30 && !/Timer done/.test(notice); i++) { notice = document.getElementById("lima-action-notice")?.textContent ?? ""; await wait(100); }
  return { running, finished: LimaRecipeTimers.list().timers.find(timer => timer.id === id)?.state, notice };
})().then(done, error => done({ error: String(error) }));
"""


def runs(values):
    """[[value, count]] runs, in order."""
    out = []
    for value in values:
        if out and out[-1][0] == value:
            out[-1][1] += 1
        else:
            out.append([value, 1])
    return out


def content(lima, script, prefix="about:lima?note="):
    lima.send("Marionette:SetContext", {"value": "content"})
    handles = lima.send("WebDriver:GetWindowHandles", {})
    for handle in handles.get("value", handles) if isinstance(handles, dict) else handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        if lima.send("WebDriver:GetCurrentURL", {})["value"].startswith(prefix):
            return lima.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": [], "newSandbox": True})["value"]
    raise RuntimeError("The note tab isn't open.")


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-recipes-") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            seen = run_script(lima.send, "chrome", RECOGNIZE, [root, list(EXPECTED)])
            if "error" in seen:
                raise RuntimeError(seen)
            for name, want in EXPECTED.items():
                got = seen.get(name, {})
                if want is None:
                    if got.get("recipe") or got.get("hinted") or got.get("offered"):
                        failures.append(f"{name}: read as a recipe ({got})")
                elif got.get("recipe") != list(want) or not got.get("hinted") or not got.get("offered"):
                    failures.append(f"{name}: {got} (wanted {list(want)}, recognized on load, offered in the menu)")
                elif name.startswith("sections/"):
                    spec = SECTIONS[name.split("/", 1)[1]]
                    if runs(got.get("groups") or []) != spec["groups"] or runs(got.get("sections") or []) != spec["sections"]:
                        failures.append(f"{name}: groups {runs(got.get('groups') or [])}, sections {runs(got.get('sections') or [])} "
                                        f"(wanted {spec['groups']}, {spec['sections']})")
            saved = run_script(lima.send, "chrome", SAVE, [root + "/wprm-yoast-graph.html"])
            if not saved.get("block") or not saved.get("photo") or not saved.get("opened", "").startswith("about:lima?note="):
                failures.append(f"save: {saved}")
            time.sleep(1)
            page = content(lima, NOTE_PAGE)
            if page.get("steps") != 5 or page.get("ingredients") != 11 or len(page.get("timers", [])) < 4 or page.get("timeline") != 5 \
                    or not page.get("hero") or "Equipment" not in page.get("appendix", []) or "Nutrition" not in page.get("appendix", []) \
                    or page.get("cooking"):
                failures.append(f"note: {page}")
            started = content(lima, CLICK_TIMER)
            if started.get("state") != "running" or started.get("before") == started.get("after"):
                failures.append(f"timer start / servings: {started}")
            lima.send("WebDriver:Refresh", {})
            reloaded = content(lima, AFTER_RELOAD)
            if reloaded.get("state") != "running":
                failures.append(f"timer after reload: {reloaded}")
            cooked = content(lima, COOK_ALONG)
            if cooked.get("first") != "Step 1 of 5" or cooked.get("second") != "Step 2 of 5" or not cooked.get("closed") or not cooked.get("bar") or cooked.get("current") != "1":
                failures.append(f"cook along: {cooked}")
            finished = run_script(lima.send, "chrome", FINISH, [started.get("id")])
            if finished.get("running") != "running" or finished.get("finished") != "done" or "Timer done" not in finished.get("notice", ""):
                failures.append(f"timer done: {finished}")
        finally:
            lima.shut_down()
    if failures:
        print("FAIL\n" + "\n".join(failures))
        sys.exit(1)
    print(f"ok: {sum(1 for want in EXPECTED.values() if want)} recipe pages recognized, {sum(1 for want in EXPECTED.values() if not want)} non-recipes left alone; "
          "saved note has photo, timers, timeline and appendix; timers survive a reload and report when done; Cook along steps through")


if __name__ == "__main__":
    main()
