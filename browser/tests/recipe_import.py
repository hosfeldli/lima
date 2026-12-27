#!/usr/bin/env python3
"""Recipes end to end in a packaged Lima: every saved recipe page in
fixtures/recipes is recognized when it loads (the page menu offers Save
Recipe) and read with the right title and counts, pages that only mention
food aren't; Save Recipe saves it to the Cookbook (not the Notebook) and
opens it there, with its drawing, ingredients and steps; servings rescale;
Cook along steps through, its timer keeps running across a reload and says
when it's done.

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
  const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  for (let i = 0; i < 100 && (tab.linkedBrowser.currentURI.spec !== url || tab.linkedBrowser.webProgress?.isLoadingDocument); i++) await wait(100);
  const notesBefore = (await LimaNotesBookmarks.noteBookmarks()).length;
  const result = await LimaRecipes.importFrom(window, tab.linkedBrowser);
  if (!result?.record) return { error: result?.error ?? "no recipe" };
  const record = await LimaBridge.request("cookbook.get", { id: result.record.id });
  for (let i = 0; i < 60 && !gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima?view=cookbook"); i++) await wait(100);
  return { id: record.id, opened: gBrowser.selectedBrowser.currentURI.spec, ingredients: record.recipe.ingredients.length, steps: record.recipe.steps.length,
    drawing: ChromeUtils.importESModule("resource://lima/ui/cookbook.sys.mjs").drawingOf(record), noNote: (await LimaNotesBookmarks.noteBookmarks()).length === notesBefore,
    toast: document.getElementById("lima-action-notice")?.textContent ?? "" };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

COOKBOOK_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".cookbook-step"); i++) await wait(100);
  const amount = () => document.querySelector(".cookbook-amount")?.textContent;
  const before = amount();
  document.querySelector(".cookbook [aria-label='More servings']").click();
  for (let i = 0; i < 20 && amount() === before; i++) await wait(50);
  return {
    title: document.querySelector(".cookbook-recipe-title")?.textContent,
    steps: document.querySelectorAll(".cookbook-step").length,
    ingredients: document.querySelectorAll(".cookbook-ingredient").length,
    drawing: !!document.querySelector(".cookbook-art svg.cookbook-drawing"),
    cooking: !!document.querySelector(".cookbook-steps.cooking"),
    before, after: amount(),
  };
})().then(done, error => done({ error: String(error) }));
"""

COOK_ALONG = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  document.querySelector(".cookbook-right-head .cookbook-pill.primary").click();
  // The pasta comes in parts (Chicken, Sauce): Cook along asks which first.
  for (let i = 0; i < 40 && !document.querySelector(".cookbook-ask"); i++) await wait(50);
  const asked = document.querySelector(".cookbook-ask")?.textContent;
  [...document.querySelectorAll(".cookbook-right .cookbook-link")].find(node => node.textContent === "In the recipe's order")?.click();
  for (let i = 0; i < 40 && !document.querySelector(".cookbook-steps.cooking [data-current]"); i++) await wait(100);
  const label = () => document.querySelector(".cookbook-right-head .cookbook-label")?.textContent;
  const first = label();
  // The next step (and on, until one has a timer), then start its timer.
  for (let i = 0; i < 5 && (i === 0 || !document.querySelector(".cookbook-timer svg.cookbook-dial")); i++) {
    const before = label();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    for (let j = 0; j < 40 && label() === before; j++) await wait(50);
  }
  const second = label();
  [...document.querySelectorAll(".cookbook-timer .cookbook-pill")].find(node => node.textContent.startsWith("Start"))?.click();
  for (let i = 0; i < 40 && document.querySelector(".cookbook-timer")?.dataset.state !== "running"; i++) await wait(100);
  return { asked, first, second, state: document.querySelector(".cookbook-timer")?.dataset.state, line: document.querySelector(".cookbook-parts")?.textContent };
})().then(done, error => done({ error: String(error) }));
"""

AFTER_RELOAD = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && document.querySelector(".cookbook-timer")?.dataset.state !== "running"; i++) await wait(100);
  return { state: document.querySelector(".cookbook-timer")?.dataset.state, label: document.querySelector(".cookbook-right-head .cookbook-label")?.textContent };
})().then(done, error => done({ error: String(error) }));
"""

FINISH = r"""
const [recipe] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const id = LimaRecipeTimers.list().timers.find(timer => timer.recipe === `cookbook:${recipe}`)?.id;
  const running = LimaRecipeTimers.list().timers.find(timer => timer.id === id)?.state;
  LimaRecipeTimers.finishNow(id);
  // While Lima isn't the active app the toast waits; coming back shows it.
  window.dispatchEvent(new Event("activate"));
  let notice = "";
  for (let i = 0; i < 30 && !/Timer done/.test(notice); i++) { notice = document.getElementById("lima-action-notice")?.textContent ?? ""; await wait(100); }
  return { running, finished: LimaRecipeTimers.list().timers.find(timer => timer.id === id)?.state, notice,
    show: [...(document.getElementById("lima-action-notice")?.querySelectorAll("button") ?? [])].some(button => button.textContent === "Show Recipe") };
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


def content(lima, script, prefix="about:lima?view=cookbook"):
    lima.send("Marionette:SetContext", {"value": "content"})
    handles = lima.send("WebDriver:GetWindowHandles", {})
    for handle in handles.get("value", handles) if isinstance(handles, dict) else handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        if lima.send("WebDriver:GetCurrentURL", {})["value"].startswith(prefix):
            return lima.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": [], "newSandbox": True})["value"]
    raise RuntimeError("The Cookbook tab isn't open.")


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
            if saved.get("ingredients") != 11 or saved.get("steps") != 5 or not saved.get("noNote") or saved.get("drawing") != "pasta" \
                    or not saved.get("opened", "").startswith("about:lima?view=cookbook&recipe=") or "Saved to the Cookbook" not in saved.get("toast", ""):
                failures.append(f"save: {saved}")
            time.sleep(1)
            page = content(lima, COOKBOOK_PAGE)
            if page.get("steps") != 5 or page.get("ingredients") != 11 or not page.get("drawing") or page.get("cooking") \
                    or page.get("before") == page.get("after") or page.get("title") != "Creamy Tuscan Chicken Pasta":
                failures.append(f"cookbook page: {page}")
            cooked = content(lima, COOK_ALONG)
            if cooked.get("asked") != "Which part first?" or cooked.get("line") != "Chicken, then sauce" or cooked.get("first") != "Cook along · step 1 of 5" \
                    or cooked.get("second") == cooked.get("first") or cooked.get("state") != "running":
                failures.append(f"cook along: {cooked}")
            lima.send("WebDriver:Refresh", {})
            reloaded = content(lima, AFTER_RELOAD)
            if reloaded.get("state") != "running" or reloaded.get("label") != cooked.get("second"):
                failures.append(f"timer after reload: {reloaded}")
            finished = run_script(lima.send, "chrome", FINISH, [saved.get("id")])
            if finished.get("running") != "running" or finished.get("finished") != "done" or "Timer done" not in finished.get("notice", "") or not finished.get("show"):
                failures.append(f"timer done: {finished}")
        finally:
            lima.shut_down()
    if failures:
        print("FAIL\n" + "\n".join(failures))
        sys.exit(1)
    print(f"ok: {sum(1 for want in EXPECTED.values() if want)} recipe pages recognized, {sum(1 for want in EXPECTED.values() if not want)} non-recipes left alone; "
          "saved to the Cookbook with its drawing; servings rescale; Cook along steps through; its timer survives a reload and reports when done")


if __name__ == "__main__":
    main()
