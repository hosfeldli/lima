#!/usr/bin/env python3
"""Walk the three-screen welcome, import Chrome bookmarks from a fixture
(LIMA_IMPORT_HOME), check duplicates, Undo, File → Import, ⌘K and the tips."""
import hashlib
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

HOME = Path(__file__).resolve().parent / "fixtures/import/home"
FOLDER = "Imported from Chrome"

PLACES = r"""
const done = arguments[arguments.length - 1];
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
(async () => {
  const tree = await PlacesUtils.promiseBookmarksTree(PlacesUtils.bookmarks.toolbarGuid);
  const shape = node => node.children ? [node.title, node.children.map(shape)] : node.title;
  const folders = (tree.children ?? []).filter(node => node.title === "%s");
  return { count: folders.length, tree: folders.map(shape) };
})().then(done, error => done({ error: String(error) }));
""" % FOLDER

MENU_AND_PALETTE = r"""
const done = arguments[arguments.length - 1];
const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
(async () => {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const item = win.document.getElementById("menu_importFromAnotherBrowser");
  win.document.getElementById("cmd_file_importFromAnotherBrowser").doCommand();
  let tab = null;
  for (let i = 0; i < 50 && !tab; i++) {
    tab = [...win.gBrowser.tabs].find(candidate => tabURL(candidate) === "about:lima?view=import");
    if (!tab) await new Promise(resolve => win.setTimeout(resolve, 100));
  }
  // Firefox's wizard never opened.
  const wizard = [...Services.wm.getEnumerator(null)].some(other => /migration/.test(other.location?.href ?? ""));
  if (tab) win.gBrowser.removeTab(tab);
  return { menuLabel: item?.getAttribute("label"), opened: !!tab, wizard, command: LimaCommands.get("import-bookmarks")?.title ?? null };
})().then(done, error => done({ error: String(error) }));
"""

# The tour is showing on Lima Search; it ends with Skip.
TOUR = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaTour } = ChromeUtils.importESModule("resource://lima/LimaTour.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  let state = null;
  for (let i = 0; i < 50 && !state; i++) { state = LimaTour.current(win); if (!state) await new Promise(resolve => win.setTimeout(resolve, 100)); }
  const card = !!win.document.querySelector("#lima-tour .lima-tour-card:not([hidden])");
  win.document.querySelector("#lima-tour .lima-tour-skip")?.click();
  await new Promise(resolve => win.setTimeout(resolve, 400));
  return { ...state, card, ended: !LimaTour.current(win) && !win.document.getElementById("lima-tour") };
})().then(done, error => done({ error: String(error) }));
"""

TIPS = r"""
const done = arguments[arguments.length - 1];
const root = arguments[0];
(async () => {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const wait = ms => new Promise(resolve => win.setTimeout(resolve, ms));
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const toastTitles = () => [...win.document.querySelectorAll(".lima-toast strong")].map(node => node.textContent);
  const { temporaryTabCount } = ChromeUtils.importESModule("resource://lima/LimaTips.sys.mjs");
  Services.prefs.setBoolPref("lima.welcome.finished", true);
  // The broom tip: once the window holds 15 temporary tabs.
  const opened = [];
  while (temporaryTabCount(win) < 15) opened.push(win.gBrowser.addTab("about:blank", { triggeringPrincipal: principal, inBackground: true }));
  for (let i = 0; i < 30 && !toastTitles().includes("Lots of tabs?"); i++) await wait(100);
  const broom = toastTitles().includes("Lots of tabs?") && Services.prefs.getBoolPref("lima.tips.broom", false);
  for (const tab of opened) win.gBrowser.removeTab(tab, { animate: false });
  win.document.querySelectorAll(".lima-toast").forEach(node => node.remove());
  // It never comes back.
  const again = [];
  for (let i = 0; i < 16; i++) again.push(win.gBrowser.addTab("about:blank", { triggeringPrincipal: principal, inBackground: true }));
  await wait(1200);
  const broomOnce = !toastTitles().includes("Lots of tabs?");
  for (const tab of again) win.gBrowser.removeTab(tab, { animate: false });
  // The ⌥⌘S tip: after the first copy from a web page.
  const page = win.gBrowser.addTab(root + "/page", { triggeringPrincipal: principal });
  win.gBrowser.selectedTab = page;
  for (let i = 0; i < 80 && page.linkedBrowser.contentTitle !== "Copy me"; i++) await wait(100);
  await page.linkedBrowser.focus();
  win.goDoCommand("cmd_selectAll");
  win.goDoCommand("cmd_copy");
  for (let i = 0; i < 40 && !toastTitles().includes("Keep what you find"); i++) await wait(100);
  const copy = toastTitles().includes("Keep what you find") && Services.prefs.getBoolPref("lima.tips.saveNotebook", false);
  const pending = Services.ppmm.sharedData.get("lima.tips.copyPending");
  win.gBrowser.removeTab(page);
  return { broom, broomOnce, copy, copyNoLongerPending: pending === false };
})().then(done, error => done({ error: String(error) }));
"""


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<html><head><title>Copy me</title></head><body><p>Something worth keeping.</p></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def fingerprint():
    return {str(path): hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(HOME.rglob("*")) if path.is_file()}


def main(app):
    before = fingerprint()
    with tempfile.TemporaryDirectory(prefix="lima-import-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        lima.environment["LIMA_IMPORT_HOME"] = str(HOME)
        try:
            lima.start()
            send = lima.send

            def page(script):
                send("Marionette:SetContext", {"value": "content"})
                return send("WebDriver:ExecuteScript", {"script": script, "args": [], "newSandbox": True})["value"]

            def navigate(url):
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": url})

            def until(script, what, tries=100):
                for _ in range(tries):
                    value = page(script)
                    if value:
                        return value
                    time.sleep(0.1)
                raise RuntimeError(f"Timed out waiting for {what}: {page('return document.body.innerText')}")

            navigate("about:lima?view=welcome")
            # 1. Welcome: Pip, the title and Get Started.
            hello = until("const s = document.querySelector('.welcome-hello'); return s && {title: s.querySelector('h1').textContent, pip: !!s.querySelector('.companion'), step: document.querySelector('.welcome').dataset.step}", "Welcome")
            if hello != {"title": "Welcome to Lima", "pip": True, "step": "welcome"}:
                raise RuntimeError(hello)
            page("document.querySelector('.welcome-next').click()")
            # 2. Import: Chrome's two profiles, by name, with their counts.
            rows = until("const rows = [...document.querySelectorAll('.import-row[data-browser]')]; return rows.length && rows.map(r => [r.dataset.browser, r.querySelector('.import-profile')?.textContent, r.querySelector('.import-count').textContent])", "browsers")
            if rows != [["chrome", "Personal", "4 bookmarks"], ["chrome", "Work", "1 bookmark"]]:
                raise RuntimeError(rows)
            if page("return !!document.querySelector('.welcome-import .companion')"):
                raise RuntimeError("Pip appears only on Welcome.")
            page("document.querySelector('.import-row[data-browser=chrome] .import-go').click()")
            # A preview first: what's new, what's skipped, where it goes.
            preview = until("return document.querySelector('.import-preview')?.textContent", "the import preview")
            if "3 new bookmarks from Chrome" not in preview or "1 bookmark you already have is skipped" not in preview or "new “" not in preview:
                raise RuntimeError(preview)
            page("document.querySelector('.import-preview button.primary').click()")
            outcome = until("return document.querySelector('.import-outcome strong')?.textContent", "the import")
            if outcome != "3 bookmarks imported" or "1 duplicate skipped" not in page("return document.querySelector('.import-outcome').textContent"):
                raise RuntimeError(page("return document.querySelector('.import-outcome').textContent"))
            places = lima.run(PLACES)
            expected = [[FOLDER, ["Example", ["Reading", ["MDN"]], ["Other bookmarks", ["Wikipedia"]]]]]
            if places != {"count": 1, "tree": expected}:
                raise RuntimeError(places)
            # Undo removes the whole import in one step.
            page("document.querySelector('.import-undo').click()")
            until("return /Removed/.test(document.querySelector('.import-outcome')?.textContent ?? '')", "Undo")
            if lima.run(PLACES) != {"count": 0, "tree": []}:
                raise RuntimeError(lima.run(PLACES))
            # Import twice: the second adds nothing to the same folder.
            navigate("about:lima?view=import")
            until("return document.querySelectorAll('.import-go').length === 2", "the import page")
            page("document.querySelector('.import-go').click()")
            until("return document.querySelector('.import-preview button.primary')", "first preview")
            page("document.querySelector('.import-preview button.primary').click()")
            until("return document.querySelector('.import-outcome strong')", "first import")
            navigate("about:lima?view=import")
            until("return document.querySelectorAll('.import-go').length === 2", "the import page again")
            page("document.querySelector('.import-go').click()")
            repeat = until("return document.querySelector('.import-outcome p')?.textContent", "second import")
            if "already in your bookmarks" not in repeat or lima.run(PLACES)["count"] != 1:
                raise RuntimeError([repeat, lima.run(PLACES)])
            # 3. Start Browsing, on the Import step (two steps, no Pip), then
            # the Welcome Tour as coach marks on the real window.
            navigate("about:lima?view=welcome")
            until("return document.querySelector('.welcome-next')", "Welcome again")
            page("document.querySelector('.welcome-next').click()")
            start = until("const s = document.querySelector('.welcome-import'); return s && {buttons: [...document.querySelectorAll('.welcome-actions button')].filter(b => !b.hidden).map(b => b.textContent), pip: !!s.querySelector('.companion'), progress: [...document.querySelectorAll('.welcome-progress li')].map(li => li.dataset.state)}", "Import step")
            if start["pip"] or start["progress"] != ["done", "current"] or start["buttons"] != ["Back", "Start Browsing"]:
                raise RuntimeError(start)
            text = page("return document.querySelector('.welcome').textContent")
            for banned in ("agent", "Workspace", "Spaces", "Image Studio", "dictation", "Teach Lima"):
                if banned.lower() in text.lower():
                    raise RuntimeError(f"The walkthrough mentions {banned}")
            page("[...document.querySelectorAll('.welcome-next')].find(b => b.textContent === 'Start Browsing').click()")
            finished = lima.run("const done = arguments[arguments.length - 1]; (async () => { for (let i = 0; i < 50 && !Services.prefs.getBoolPref('lima.welcome.finished', false); i++) await new Promise(r => setTimeout(r, 100)); return Services.prefs.getBoolPref('lima.welcome.finished', false); })().then(done);")
            if finished is not True:
                raise RuntimeError("The walkthrough didn't finish.")
            tour = lima.run(TOUR)
            if not isinstance(tour, dict) or tour.get("step") != "search" or tour.get("steps", [None])[-1] != "done" or not tour.get("card"):
                raise RuntimeError(f"The Welcome Tour didn't start on Lima Search: {tour}")
            if not tour.get("ended"):
                raise RuntimeError(f"Skip didn't end the tour: {tour}")
            menu = lima.run(MENU_AND_PALETTE)
            if menu != {"menuLabel": "Import Bookmarks…", "opened": True, "wizard": False, "command": "Import Bookmarks"}:
                raise RuntimeError(menu)
            with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                send("Marionette:SetContext", {"value": "chrome"})
                tips = send("WebDriver:ExecuteAsyncScript", {"script": TIPS, "args": [f"http://127.0.0.1:{server.server_port}"],
                                                              "newSandbox": True, "sandbox": "system"})["value"]
                server.shutdown()
            if tips != {"broom": True, "broomOnce": True, "copy": True, "copyNoLongerPending": True}:
                raise RuntimeError(tips)
            if fingerprint() != before:
                raise RuntimeError("The import wrote to the other browser's files.")
            print("Welcome, Import (profiles, counts, duplicates, Undo), Start Browsing, the Welcome Tour, File → Import and both tips passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
