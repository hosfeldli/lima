#!/usr/bin/env python3
"""Cleanup for the current window and for one folder, on real pages.

  - Review Cleanup for the current window applies what you reviewed: a page
    whose own address Lima reads after the review (rel=canonical) no longer
    makes every change "no longer apply" (round 7: "the current window
    doesn't even work, it says stuff is changing").
  - Clean Up This Folder… opens a panel beside the sidebar with the first
    suggestions within its budget, more filling in after; each suggestion can
    be approved or dismissed, Approve All applies the rest as one Undo, and
    ⌘Z undoes it.
  - Review Cleanup… (the broom's arrow) opens the same panel for the whole
    window, beside the Tabs heading, and Approve All applies it.

  python3 browser/tests/cleanup_panel.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima

# First suggestions visible within this long of the click, on the reference
# Mac; it scales with the browser's own calibration like perf_budgets.py.
FIRST_PAINT_BUDGET_MS = 300
CHROME_REFERENCE_CALIBRATION_MS = 7.5


class Pages(BaseHTTPRequestHandler):
    """Each path is its own article; /story?v=… names /story as its address."""

    def do_GET(self):
        path = self.path.split("?")[0]
        canonical = f'<link rel="canonical" href="/story">' if path == "/story" else ""
        words = " ".join(f"{path}-{index}" for index in range(120))
        body = f"<!doctype html><title>Page {path}</title>{canonical}<article><p>{words}</p></article>".encode()
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


SETUP = r"""
const [base] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const opened = [];
  const add = path => {
    const tab = gBrowser.addTab(base + path, { triggeringPrincipal: principal, inBackground: true });
    tab.setAttribute("zen-workspace-id", space);
    opened.push(tab);
    return tab;
  };
  // Two copies of /story, and /story?v=2, which says it is /story too.
  const older = add("/story"), newer = add("/story"), variant = add("/story?v=2");
  for (let i = 0; i < 100 && opened.some(tab => tab.hasAttribute("busy") || tab.linkedBrowser.currentURI.spec === "about:blank"); i++) await wait(100);
  older.updateLastAccessed(Date.now() - 3 * 3_600_000);
  newer.updateLastAccessed(Date.now() - 2 * 3_600_000);
  variant.updateLastAccessed(Date.now() - 3_600_000);
  window.limaTestTabs = { older, newer, variant };
  done(opened.map(tab => tab.linkedBrowser.currentURI.spec));
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

# Review Cleanup's page, as a person uses it, with the panel's model: the
# list it shows first (from before it reads the pages' own addresses), ✓ and
# ✕ on every row, a moment to read, then Approve All. Its toast is the
# window's (LimaToast), read back in chrome.
REVIEW = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && !document.querySelector(".cleanup-group, .cleanup-tidy"); i++) await wait(50);
  const groups = [...document.querySelectorAll(".cleanup-group")].map(group => group.dataset.group);
  const rows = [...document.querySelectorAll(".cleanup-group li")];
  const model = { checkboxes: document.querySelectorAll(".cleanup-group input[type=checkbox]").length,
    approve: rows.every(row => row.querySelector(".cleanup-approve") && row.querySelector(".cleanup-dismiss")) && rows.length > 0,
    pinnedBox: [...document.querySelectorAll("label")].some(label => /Keep pinned/.test(label.textContent)),
    clearTitle: document.querySelector("#cleanup-clear-title")?.textContent ?? null };
  await wait(1200);
  const apply = [...document.querySelectorAll("button.primary")].find(button => button.textContent.startsWith("Approve All"));
  const label = apply?.textContent;
  apply?.click();
  for (let i = 0; i < 100 && document.querySelector(".cleanup-group li"); i++) await wait(50);
  await wait(400);
  done({ scope: document.querySelector(".cleanup-scope select")?.value, groups, label, model, left: document.querySelectorAll(".cleanup-group li").length });
})().catch(error => done({ error: String(error?.message ?? error) }));
"""

TOAST = r"""
const card = document.getElementById("lima-action-notice");
arguments[arguments.length - 1]({ text: card?.querySelector(".lima-toast-copy")?.textContent ?? "", undo: !!card?.querySelector(".lima-toast-undo"), tone: card?.dataset.tone ?? null });
"""

# Review's Clear temporary tabs: Clear All for the window, with one Undo in
# the window's toast.
REVIEW_CLEAR_CLICK = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let button = null;
  for (let i = 0; i < 160 && !button; i++) {
    button = [...document.querySelectorAll(".cleanup-clear button")].find(node => !node.disabled && /^Clear \d/.test(node.textContent));
    if (!button) await wait(50);
  }
  if (!button) return done({ error: "no Clear button", status: document.querySelector(".cleanup-clear [role=status]")?.textContent });
  const label = button.textContent;
  button.click();
  await wait(1500);
  done({ label, status: document.querySelector(".cleanup-clear [role=status]")?.textContent });
})().catch(error => done({ error: String(error?.message ?? error) }));
"""

REVIEW_CLEAR_UNDO = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const card = document.getElementById("lima-action-notice");
  const text = card?.querySelector(".lima-toast-copy")?.textContent ?? "";
  const before = gBrowser.tabs.filter(tab => !tab.closing).length;
  card?.querySelector(".lima-toast-undo")?.click();
  await wait(1500);
  done({ text, tone: card?.dataset.tone ?? null, before, after: gBrowser.tabs.filter(tab => !tab.closing).length });
})().catch(error => done({ error: String(error?.message ?? error) }));
"""

AFTER_REVIEW = r"""
const done = arguments[arguments.length - 1];
const { older, newer, variant } = window.limaTestTabs;
const open = tab => tab.isConnected && !tab.closing;
done({ older: open(older), newer: open(newer), variant: open(variant) });
"""

CALIBRATE = r"""
const done = arguments[arguments.length - 1];
const calibrate = () => {
  const start = performance.now();
  let sink = 0;
  for (let round = 0; round < 3; round++) {
    const words = Array.from({ length: 60000 }, (_, i) => `item-${(i * 2654435761) % 100003}`);
    words.sort();
    for (const word of words) sink += word.charCodeAt(word.length - 1);
  }
  return (performance.now() - start) / 3 + sink * 0;
};
calibrate();
done(Math.min(calibrate(), calibrate(), calibrate()));
"""

# Clean Up This Folder…: the folder menu's item opens the panel beside the
# sidebar; rows are approved, dismissed, and the rest approved at once.
PANEL = r"""
const [[base, other]] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async (test, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const value = test(); if (value) return value; } return test(); };
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const space = gZenWorkspaces.activeWorkspace;
  const { LimaCleanupPanel } = ChromeUtils.importESModule("resource://lima/LimaCleanupPanel.sys.mjs");
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const key = (name, code, keyCode, meta = false) => {
    const metaKey = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
    const press = new KeyboardEvent("", { key: name, code, keyCode });
    if (meta) tip.keydown(metaKey);
    tip.keydown(press); tip.keyup(press);
    if (meta) tip.keyup(metaKey);
  };
  const add = url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: url });
    tab.setAttribute("zen-workspace-id", space);
    tab.updateLastAccessed(Date.now() - 3_600_000);
    return tab;
  };
  // Work: two copies of a page, two pages from another site and one more.
  const tabs = [add(base + "/dup"), add(base + "/dup"), add(other + "/one"), add(other + "/two"), add(base + "/solo")];
  const work = gZenFolders.createFolder(tabs, { label: "Work", workspaceId: space });
  work.collapsed = false;
  await wait(800);
  const result = {};
  const inWork = () => [...work.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].filter(tab => tab.isConnected && !tab.closing);
  const shape = () => JSON.stringify([inWork().length, [...work.querySelectorAll("zen-folder")].map(folder => folder.label)]);
  const before = shape();

  // The folder menu's item.
  const item = document.getElementById("lima-folder-cleanup");
  result.menuItem = item?.getAttribute("label") === "Clean Up This Folder…" || item?.getAttribute("label") || "missing";

  const clicked = performance.now();
  const panel = LimaCleanupPanel.open(window, work);
  await until(() => panel.dataset.firstPaintMs);
  const firstPaint = Number(panel.dataset.firstPaintMs);
  const rows = () => [...panel.querySelectorAll(".lima-cleanup-panel-row")].filter(row => !row.getAnimations().length || row.isConnected);
  const visibleRows = () => [...panel.querySelectorAll(".lima-cleanup-panel-row")];
  result.firstPaintMs = Math.round(Math.max(firstPaint, 0));
  result.firstRows = visibleRows().length;
  // Beside the sidebar, never at the window's right edge (once it has slid in).
  await Promise.all(panel.getAnimations().map(animation => animation.finished.catch(() => {})));
  const sidebar = document.getElementById("navigator-toolbox").getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  result.placed = (box.left >= sidebar.right - 1 && box.right < window.innerWidth - 8) || { sidebar: [sidebar.left, sidebar.right], panel: [box.left, box.right], width: window.innerWidth };
  await until(() => panel.hasAttribute("data-filled"));
  result.filled = panel.hasAttribute("data-filled");
  const titles = visibleRows().map(row => row.querySelector(".lima-cleanup-panel-title").textContent);
  result.titles = titles;
  result.folderRow = titles.some(title => title.startsWith("New folder: ")) || titles;
  result.approveAllLabel = panel.querySelector(".lima-cleanup-panel-all").textContent;

  // Pointing at a row outlines the tabs it would change, and only those.
  const pointed = visibleRows()[0];
  pointed.dispatchEvent(new MouseEvent("mouseenter"));
  const outlined = () => gBrowser.tabs.filter(tab => tab.hasAttribute("lima-cleanup-preview")).map(tab => tab.limaId).sort();
  result.preview = outlined().length > 0 || { outlined: outlined(), id: pointed.dataset.id };
  pointed.dispatchEvent(new MouseEvent("mouseleave"));
  result.previewCleared = outlined().length === 0 || outlined();

  // Dismiss one: it folds away and isn't offered again this session.
  const startCount = visibleRows().length;
  const dismissedId = visibleRows().at(-1).dataset.id;
  visibleRows().at(-1).querySelector(".lima-cleanup-panel-dismiss").click();
  await until(() => !panel.querySelector(`[data-id="${CSS.escape(dismissedId)}"]`));
  result.dismiss = visibleRows().length === startCount - 1 || { startCount, now: visibleRows().length };

  // Approve one: the change is made, with a toast and Undo.
  document.getElementById("lima-action-notice")?.remove();
  const first = visibleRows()[0];
  const firstId = first.dataset.id;
  first.querySelector(".lima-cleanup-panel-approve").click();
  const toast = await until(() => document.querySelector("#lima-action-notice .lima-toast-undo") && document.getElementById("lima-action-notice"));
  await until(() => !panel.querySelector(`[data-id="${CSS.escape(firstId)}"]`));
  result.approveOne = (!!toast && shape() !== before) || { toast: toast?.textContent, shape: shape(), before };
  const afterOne = shape();

  // Approve All: the rest, as one Cleanup, and the panel closes.
  document.getElementById("lima-action-notice")?.remove();
  const left = visibleRows().length;
  panel.querySelector(".lima-cleanup-panel-all").click();
  const allToast = await until(() => document.querySelector("#lima-action-notice .lima-toast-undo") && document.getElementById("lima-action-notice"));
  await until(() => !panel.isConnected);
  await wait(400);
  result.approveAll = (left === 0 || (!!allToast && shape() !== afterOne)) && !panel.isConnected || { left, toast: allToast?.textContent, shape: shape(), afterOne, open: panel.isConnected };
  result.allToast = allToast?.querySelector(".lima-toast-copy")?.textContent ?? null;

  // ⌘Z, with nothing to type in focused, undoes Approve All.
  document.activeElement?.blur?.();
  gBrowser.selectedTab.focus?.();
  key("z", "KeyZ", 90, true);
  await until(() => shape() === afterOne, 4000);
  result.commandZ = shape() === afterOne || { shape: shape(), afterOne };

  // Reopened, the dismissed row stays dismissed; Escape closes the panel.
  const again = LimaCleanupPanel.open(window, work);
  await until(() => again.hasAttribute("data-filled"));
  result.dismissRemembered = !again.querySelector(`[data-id="${CSS.escape(dismissedId)}"]`);
  key("Escape", "Escape", 27);
  await until(() => !again.isConnected, 2000);
  result.escape = !again.isConnected;
  result.noPreviewLeft = !gBrowser.tabs.some(tab => tab.hasAttribute("lima-cleanup-preview"));
  gBrowser.removeTabs(inWork(), { animate: false });
  done(result);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

# Every way out of the panel clears the outlines it drew: Escape, a click
# elsewhere, Review…, keyboard focus leaving, the pointer crossing a row as
# the panel fades, a previewed tab closing, Approve, Undo and switching space.
OUTLINES = r"""
const [[base, other]] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async (test, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const value = test(); if (value) return value; } return test(); };
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const { LimaCleanupPanel } = ChromeUtils.importESModule("resource://lima/LimaCleanupPanel.sys.mjs");
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const escape = () => { const press = new KeyboardEvent("", { key: "Escape", code: "Escape", keyCode: 27 }); tip.keydown(press); tip.keyup(press); };
  const home = gZenWorkspaces.activeWorkspace;
  const startTabs = new Set(gBrowser.tabs);
  const made = [];
  const add = url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: url });
    tab.setAttribute("zen-workspace-id", home);
    tab.updateLastAccessed(Date.now() - 3_600_000);
    made.push(tab);
    return tab;
  };
  const tabs = [add(base + "/same"), add(base + "/same"), add(base + "/same"), add(other + "/a"), add(other + "/b")];
  const folder = gZenFolders.createFolder(tabs, { label: "Outlines", workspaceId: home });
  folder.collapsed = false;
  await wait(600);
  const outlined = () => [...document.querySelectorAll("[lima-cleanup-preview]")].length;
  const open = async () => {
    const panel = LimaCleanupPanel.open(window, folder);
    await until(() => panel.hasAttribute("data-filled"));
    return panel;
  };
  const rows = panel => [...panel.querySelectorAll(".lima-cleanup-panel-row")];
  const point = panel => { rows(panel)[0]?.dispatchEvent(new MouseEvent("mouseenter")); return outlined() > 0; };
  const result = {};
  const step = async (name, act) => {
    const panel = await open();
    const before = point(panel);
    const late = await act(panel);
    await wait(250);
    result[name] = (before && outlined() === 0 && late !== false) || { before, left: outlined(), late, open: panel.isConnected };
    LimaCleanupPanel.close(window, { instant: true });
    for (const node of document.querySelectorAll("[lima-cleanup-preview]")) node.removeAttribute("lima-cleanup-preview");
  };

  await step("escape", async panel => {
    escape();
    // The pointer crosses a row while the panel fades: nothing new is outlined.
    if (panel.isConnected) rows(panel)[0]?.dispatchEvent(new MouseEvent("mouseenter"));
    return outlined() === 0;
  });
  await step("clickElsewhere", async () => {
    document.getElementById("browser").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  await step("reviewButton", async panel => {
    panel.querySelector(".lima-cleanup-panel-review").click();
    await wait(400);
    for (const tab of gBrowser.tabs.filter(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima?view=cleanup"))) gBrowser.removeTab(tab, { animate: false });
  });
  await step("focusLeaves", async panel => {
    const button = rows(panel)[0].querySelector(".lima-cleanup-panel-approve");
    rows(panel)[0].dispatchEvent(new MouseEvent("mouseleave"));
    button.focus();
    const focused = outlined() > 0;
    document.getElementById("urlbar-input")?.focus();
    return focused;
  });
  await step("tabClosed", async panel => {
    const lit = [...document.querySelectorAll("[lima-cleanup-preview]")];
    gBrowser.removeTab(lit[0], { animate: false });
    await wait(200);
    LimaCleanupPanel.close(window);
  });
  await step("approve", async panel => {
    rows(panel)[0].querySelector(".lima-cleanup-panel-approve").click();
    await until(() => document.querySelector("#lima-action-notice .lima-toast-undo"));
    await wait(500);
    // Undo, with the panel still open, brings nothing back outlined.
    document.querySelector("#lima-action-notice .lima-toast-undo")?.click();
    await wait(800);
  });
  {
    // Switching space closes the panel and its outlines.
    const panel = await open();
    const before = point(panel);
    const away = await gZenWorkspaces.createAndSaveWorkspace(`Away ${Date.now()}`, undefined, false);
    await gZenWorkspaces.changeWorkspace(away);
    await until(() => !panel.isConnected, 3000);
    result.switchSpace = (before && outlined() === 0 && !panel.isConnected) || { before, left: outlined(), open: panel.isConnected };
    await gZenWorkspaces.changeWorkspaceWithID(home);
    try { await gZenWorkspaces.removeWorkspace(away.uuid); } catch {}
    await wait(300);
  }
  // Everything this check opened (Undo reopens tabs as new ones) goes.
  gBrowser.removeTabs(gBrowser.tabs.filter(tab => !startTabs.has(tab) && !tab.selected && !tab.closing), { animate: false });
  await wait(300);
  done(result);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

# Review Cleanup… from the broom's arrow: the panel for the whole window.
WINDOW = r"""
const [base] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async (test, ms = 8000) => { for (let i = 0; i < ms / 50; i++) { const value = test(); if (value) return value; await wait(50); } return null; };
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const copies = [0, 1].map(() => gBrowser.addTab(`${base}/twin`, { triggeringPrincipal: system, inBackground: true }));
  await until(() => copies.every(tab => tab.linkedBrowser.currentURI.spec.endsWith("/twin") && !tab.hasAttribute("busy")));
  await wait(300);
  const result = {};
  const reviewPages = () => gBrowser.tabs.filter(tab => tab.linkedBrowser?.currentURI.spec.startsWith("about:lima?view=cleanup") && !tab.closing).length;
  const pagesBefore = reviewPages();
  document.getElementById("lima-cleanup-review").doCommand();
  const panel = await until(() => document.getElementById("lima-cleanup-panel"));
  if (!panel) return done({ error: "Review Cleanup… opened no panel" });
  await until(() => panel.hasAttribute("data-filled"));
  result.heading = panel.querySelector("strong").textContent;
  result.rows = [...panel.querySelectorAll(".lima-cleanup-panel-row .lima-cleanup-panel-title")].map(node => node.textContent);
  const heading = [...document.querySelectorAll("#navigator-toolbox [lima-tabs-bar]")].find(node => node.checkVisibility()).getBoundingClientRect();
  result.level = Math.abs(panel.getBoundingClientRect().top - (heading.top - 6)) < 40 || [panel.getBoundingClientRect().top, heading.top];
  result.newTab = reviewPages() === pagesBefore;
  document.getElementById("lima-action-notice")?.remove();
  panel.querySelector(".lima-cleanup-panel-all").click();
  result.toast = !!(await until(() => document.querySelector("#lima-action-notice .lima-toast-undo")));
  await until(() => !panel.isConnected);
  result.closed = !panel.isConnected;
  result.copiesLeft = copies.filter(tab => tab.isConnected && !tab.closing).length;
  done(result);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app):
    failures = []

    def check(ok, label, detail=None):
        print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:2000]}"), flush=True)
        if not ok:
            failures.append(label)

    with tempfile.TemporaryDirectory(prefix="lima-cleanup-panel-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            try:
                lima.start()
                loaded = lima.run_args(SETUP, base)
                check(isinstance(loaded, list) and all(url.startswith("http") for url in loaded), "pages load", loaded)

                # Review Cleanup for the current window, from its own page.
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:Navigate", {"url": "about:lima?view=cleanup"})
                review = lima.send("WebDriver:ExecuteAsyncScript", {"script": REVIEW, "args": []})["value"]
                lima.send("Marionette:SetContext", {"value": "chrome"})
                check(review.get("scope") == "" and "duplicates" in review.get("groups", []), "the window's review suggests the duplicate", review)
                model = review.get("model", {})
                check(model.get("checkboxes") == 0 and model.get("approve") and not model.get("pinnedBox")
                      and model.get("clearTitle") == "Clear temporary tabs", "the page uses the panel's ✓ and ✕, and Clear is Clear All's", review)
                notice = lima.run(TOAST)
                check(notice.get("undo") and notice.get("tone") == "ok" and not notice.get("text", "").startswith("Nothing changed") and "left" not in notice.get("text", ""),
                      "Approve All makes the reviewed change, with Undo in the window's toast", notice)
                tabs = lima.run(AFTER_REVIEW)
                check(tabs == {"older": False, "newer": True, "variant": True}, "the older copy closed; the rest stayed", tabs)

                # The folder panel.
                calibration = lima.run(CALIBRATE)
                scale = max(1.0, calibration / CHROME_REFERENCE_CALIBRATION_MS)
                other = base.replace("127.0.0.1", "localhost")
                panel = lima.run_args(PANEL, [base, other])
                print(json.dumps(panel), flush=True)
                if panel.get("error"):
                    check(False, "the panel ran", panel)
                else:
                    budget = FIRST_PAINT_BUDGET_MS * scale
                    check(panel["menuItem"] is True, "the folder menu offers Clean Up This Folder…", panel["menuItem"])
                    check(panel["firstPaintMs"] <= budget and panel["firstRows"] >= 2,
                          f"the first suggestions show within {budget:.0f} ms ({panel['firstPaintMs']} ms, {panel['firstRows']} rows)", panel)
                    for name, label in [("placed", "the panel sits beside the sidebar"), ("filled", "more suggestions fill in after"),
                                        ("folderRow", "tabs for a new folder are one row"), ("dismiss", "Dismiss removes a row"),
                                        ("approveOne", "Approve makes one change, with Undo"), ("approveAll", "Approve All makes the rest and closes"),
                                        ("commandZ", "⌘Z undoes Approve All"), ("dismissRemembered", "a dismissed row stays dismissed"),
                                        ("escape", "Escape closes the panel"),
                                        ("preview", "pointing at a suggestion outlines its tabs"),
                                        ("previewCleared", "moving away clears the outline"),
                                        ("noPreviewLeft", "no outline is left once the panel closes")]:
                        check(panel.get(name) is True, label, panel.get(name))

                outlines = lima.run_args(OUTLINES, [base, base.replace("127.0.0.1", "localhost")])
                print(json.dumps(outlines), flush=True)
                if outlines.get("error"):
                    check(False, "the outline checks ran", outlines)
                for name, label in [("escape", "Escape clears the outlines, and a fading panel draws none"),
                                    ("clickElsewhere", "a click elsewhere clears the outlines"),
                                    ("reviewButton", "Review… clears the outlines"),
                                    ("focusLeaves", "keyboard focus leaving the panel clears the outline"),
                                    ("tabClosed", "a tab closing mid-review leaves no outline"),
                                    ("approve", "Approve and Undo leave no outline"),
                                    ("switchSpace", "switching space closes the panel and its outlines")]:
                    if not outlines.get("error"):
                        check(outlines.get(name) is True, label, outlines.get(name))

                whole = lima.run_args(WINDOW, base)
                print(json.dumps(whole), flush=True)
                check(whole.get("heading") == "Clean Up This Window" and any("twin" in row for row in whole.get("rows", [])),
                      "Review Cleanup… shows the window's suggestions in the panel", whole)
                check(whole.get("newTab") is True, "no Review page opens in a new tab", whole)
                check(whole.get("level") is True, "the panel sits level with the Tabs heading", whole)
                check(whole.get("toast") and whole.get("closed") and whole.get("copiesLeft") == 1,
                      "Approve All closes one copy, with Undo, and closes the panel", whole)

                # Review's Clear temporary tabs: Clear All, with Undo in the window's toast.
                lima.run('const done = arguments[arguments.length - 1]; gBrowser.selectedTab = gBrowser.addTab("about:lima?view=cleanup",'
                         ' { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); setTimeout(() => done(true), 1500);')
                lima.send("Marionette:SetContext", {"value": "content"})
                handles = lima.send("WebDriver:GetWindowHandles", {})
                for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                    lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                    if lima.send("WebDriver:GetCurrentURL", {})["value"].startswith("about:lima?view=cleanup"):
                        break
                clicked = lima.send("WebDriver:ExecuteAsyncScript", {"script": REVIEW_CLEAR_CLICK, "args": []})["value"]
                lima.send("Marionette:SetContext", {"value": "chrome"})
                undone = lima.run(REVIEW_CLEAR_UNDO) if not clicked.get("error") else {}
                check(not clicked.get("error") and "cleared" in undone.get("text", "") and undone.get("tone") == "ok"
                      and undone.get("after", 0) > undone.get("before", 0),
                      "Review's Clear clears temporary tabs, and the window toast's Undo brings them back", [clicked, undone])
            finally:
                lima.send("Marionette:SetContext", {"value": "chrome"})
                lima.shut_down()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed: " + ", ".join(failures))
    print("Cleanup for the window and the folder panel passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
