"""A container's temporary tabs work as the window's own do.

Alice (a container) and the window each hold related pages and a duplicate:

- Alice has the same Tabs header (count, Clean Up with its menu, Clear All),
  drawn the same, and a New Tab row after her last tab; closed, neither shows.
- Her broom closes her duplicate and groups her tabs inside her folder. The
  window's tabs stay as they were. The window's broom closes a duplicate of
  hers, as it always has, and never groups hers.
- A folded group hides its tabs, in Alice and in the window. Undo undoes it.
- Clear All closes hers only, groups included, and Undo brings them back.
- New Tab opens in Alice, among her temporary tabs.
- After a restart her group is still in her folder, named and temporary.

Usage: python3 browser/tests/container_tabs.py build/Lima.app [screenshot-folder]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from containers import COMMON
from lima_fixture import Lima, run_script


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.strip("/").split("?")[0] or "page"
        body = f"<!doctype html><title>{name}</title><h1>{name}</h1>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SHARED = COMMON + r"""
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
const ready = async () => { await until(() => window.limaAttached, 30000); await gZenWorkspaces.promiseInitialized; await until(() => window.limaContainersReady, 15000); await wait(300); };
const alice = () => [...document.querySelectorAll("zen-folder[lima-container]")].find(folder => folder.label === "Alice");
const isTab = node => node.localName === "tab";
const tree = home => [...home.children].filter(node => (isTab(node) && !node.closing && !node.hasAttribute("zen-empty-tab") && !node.hasAttribute("zen-glance-tab")) || node.localName === "tab-group")
  .map(node => isTab(node) ? node.linkedBrowser.currentURI.filePath.slice(1) + (node.hasAttribute("lima-container-temp") ? "*" : "") : { group: node.label, folded: node.collapsed, tabs: tree(node.groupContainer) });
const inAlice = () => tree(alice().groupContainer);
const inWindow = () => tree(document.querySelector("zen-workspace[active] .zen-workspace-normal-tabs-section, .zen-workspace-normal-tabs-section"));
const flat = rows => rows.flatMap(row => typeof row === "string" ? [row] : row.tabs);
const bar = () => alice().groupContainer.querySelector(":scope > .lima-container-tabs");
const mainBar = () => [...document.querySelectorAll(".pinned-tabs-container-separator[lima-tabs-bar]")].find(node => node.getBoundingClientRect().height);
const press = async (home, selector) => { home.querySelector(selector).click(); await wait(1500); };
const undo = async () => { const all = [...document.querySelectorAll("#lima-toasts .lima-toast")]; [...all.at(-1).querySelectorAll("button")].find(node => node.textContent === "Undo").click(); await wait(2000); };
const shown = node => !!node && node.getBoundingClientRect().height > 0;
"""

MAIN = SHARED + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await ready();
  const out = {};
  const folder = LimaContainers.create(window, { label: "Alice", rename: false }), id = LimaContainers.containerOfFolder(folder);
  const kept = await load(origin + "/kept", id);
  folder.addTabs([kept]);
  LimaContainers.keep(window, kept);
  await wait(400);
  const row = () => folder.groupContainer.querySelector(":scope > .lima-container-newtab");
  out.empty = { header: !!bar(), newTab: shown(row()) };
  for (const name of ["one", "two", "three", "three"]) { const tab = await load(`${origin}/${name}`, id, { select: false }); LimaContainers.toTemporary(window, tab, folder); }
  for (const name of ["one", "two", "three", "three"]) await load(`${origin}/${name}`, 0, { select: false });
  gBrowser.selectedTab = kept;
  await wait(600);
  const mine = bar(), theirs = mainBar();
  const looks = home => [...home.querySelectorAll(".lima-tabs-head-label, .lima-tabs-head-count, .lima-tabs-bar-split, .lima-tabs-bar-button")].map(node => {
    const style = getComputedStyle(node); return [node.className, node.getAttribute("title")?.split(" ")[0] ?? "", style.font, style.color, style.height, style.borderRadius].join("|"); });
  out.header = { same: JSON.stringify(looks(mine)) === JSON.stringify(looks(theirs)), looks: [looks(mine), looks(theirs)], height: [mine.getBoundingClientRect().height, theirs.getBoundingClientRect().height],
    count: mine.querySelector(".lima-tabs-head-count").textContent, above: mine.nextElementSibling?.linkedBrowser?.currentURI.filePath, last: folder.groupContainer.lastElementChild === row(), newTab: shown(row()), before: inAlice() };
  folder.collapsed = true;
  await wait(700);
  out.closed = { header: shown(bar()), newTab: shown(row()) };
  folder.collapsed = false;
  await wait(700);
  out.opened = shown(bar()) && shown(row());

  const main = JSON.stringify(inWindow());
  await press(bar(), ".lima-tabs-bar-clean");
  const group = folder.querySelector("tab-group");
  out.broom = { alice: inAlice(), window: JSON.stringify(inWindow()) === main, count: bar().querySelector(".lima-tabs-head-count").textContent,
    folded: group ? [...group.querySelectorAll(".tabbrowser-tab")].map(tab => tab.getBoundingClientRect().height) : null };
  group.collapsed = false;
  await wait(500);
  out.unfolded = [...group.querySelectorAll(".tabbrowser-tab")].map(tab => tab.getBoundingClientRect().height > 20);
  await undo();
  out.undone = inAlice();

  await press(mainBar(), ".lima-tabs-bar-clean");
  out.windowBroom = { alice: inAlice(), window: inWindow(),
    folded: [...document.querySelectorAll(".zen-workspace-normal-tabs-section tab-group[collapsed] .tabbrowser-tab")].map(tab => tab.getBoundingClientRect().height) };
  await undo();

  // The arrow's menu, opened from Alice, is for Alice.
  const menu = document.getElementById("lima-cleanup-menu");
  bar().querySelector(".lima-tabs-bar-more").click();
  await until(() => menu.state === "open", 4000);
  out.menu = [menu.state, menu.triggerNode?.className ?? null];
  document.getElementById("lima-cleanup-group").doCommand();
  menu.hidePopup();
  await wait(1800);
  out.grouped = { alice: inAlice(), window: JSON.stringify(inWindow()) === main };

  const full = JSON.stringify(inAlice());
  await press(bar(), ".lima-tabs-bar-clear");
  out.cleared = { alice: inAlice(), window: JSON.stringify(inWindow()) === main, header: !!bar() };
  await undo();
  out.back = { same: JSON.stringify(inAlice()) === full, now: inAlice(), was: JSON.parse(full), header: !!bar() };

  const had = new Set(gBrowser.tabs);
  row().click();
  await wait(700);
  const fresh = gBrowser.tabs.find(tab => !had.has(tab));
  out.newTab = { ctx: fresh && ctx(fresh) === id, temporary: LimaContainers.isTemporary(fresh), search: !!LimaSearchPanel.panelFor(window), selected: fresh?.selected, last: folder.groupContainer.lastElementChild === row() };
  LimaSearchPanel.panelFor(window)?.close?.({ restoreFocus: false });
  gBrowser.selectedTab = kept;
  if (fresh) gBrowser.removeTab(fresh, { animate: false });
  const held = folder.querySelector("tab-group");
  if (held) held.collapsed = false;
  await wait(900);
  out.final = inAlice();
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

THEME = r"""
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.theme", arguments[0]);
setTimeout(() => done(true), 900);
"""

AFTER = SHARED + r"""
const done = arguments[arguments.length - 1];
(async () => { await ready(); await wait(1500);
  return { alice: inAlice(), window: inWindow(), header: shown(bar()), newTab: alice().groupContainer.lastElementChild?.className ?? null, stray: document.querySelectorAll("tab-group").length };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def problems_in(got, after):
    problems = []

    def check(ok, message, what):
        if not ok:
            problems.append(f"{message}: {json.dumps(what)[:900]}")

    def names(rows):
        return sorted(name for row in rows for name in ([row] if isinstance(row, str) else row["tabs"]))

    def group(rows):
        return next((row for row in rows if not isinstance(row, str)), None)

    header = got["header"]
    check(got["empty"] == {"header": False, "newTab": True}, "an empty section has no header, and New Tab is there", got["empty"])
    check(header["same"] and header["height"][0] == header["height"][1], "Alice's header looks as the window's does", header)
    check(header["count"] == "4" and header["above"] == "/one" and header["last"] and header["newTab"], "it counts her tabs, above the first, with New Tab last", header)
    check(got["closed"] == {"header": False, "newTab": False} and got["opened"], "a closed container shows neither; opened, both", got["closed"])
    broom = got["broom"]
    check(names(broom["alice"]) == ["kept", "one*", "three*", "two*"] and group(broom["alice"]) and broom["window"] and broom["count"] == "3",
          "her broom closes her duplicate and groups her tabs in her folder, and leaves the window's alone", broom)
    check(broom["folded"] and all(height == 0 for height in broom["folded"]) and all(got["unfolded"]), "a folded group hides its tabs", [broom["folded"], got["unfolded"]])
    check(got["undone"] == header["before"], "Undo puts her tabs back", [got["undone"], header["before"]])
    window = got["windowBroom"]
    check(window["alice"] == ["kept", "one*", "two*", "three*"] and group(window["window"]) and window["folded"] and all(height == 0 for height in window["folded"]),
          "the window's broom groups the window's tabs, folded; of hers it only closes the duplicate", window)
    check(got["menu"][0] == "open" and group(got["grouped"]["alice"]) and got["grouped"]["window"], "Group Tabs from her menu groups hers only", [got["menu"], got["grouped"]])
    check(got["cleared"]["alice"] == ["kept"] and got["cleared"]["window"] and not got["cleared"]["header"], "Clear All closes hers only", got["cleared"])
    check(got["back"]["same"] and got["back"]["header"], "Undo brings them back, in their group", got["back"])
    check(got["newTab"] == {"ctx": True, "temporary": True, "search": True, "selected": True, "last": True}, "New Tab opens in Alice, ready to search", got["newTab"])
    check(after["alice"] == got["final"] and group(after["alice"]) and after["header"] and "newtab" in (after["newTab"] or ""),
          "a restart keeps her group in her folder", [after, got["final"]])
    return problems


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-container-tabs-", dir="/tmp") as folder, ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        lima = Lima(app, Path(folder))
        lima.start()
        try:
            got = run_script(lima.send, "chrome", MAIN, [f"http://127.0.0.1:{server.server_port}"])
            if "error" in got:
                raise SystemExit(got["error"])
            for theme in ("light", "dark") if shots else ():
                run_script(lima.send, "chrome", THEME, [theme])
                lima.send("Marionette:SetContext", {"value": "chrome"})
                Path(shots).mkdir(parents=True, exist_ok=True)
                (Path(shots) / f"container-tabs-{theme}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
            lima.quit()
            lima.start()
            after = run_script(lima.send, "chrome", AFTER, [])
        finally:
            lima.quit()
    if "error" in after:
        raise SystemExit(after["error"])
    problems = problems_in(got, after)
    if problems:
        raise SystemExit("container tabs:\n  " + "\n  ".join(problems))
    print("container tabs: a container's temporary tabs have the window's own header, groups and New Tab, for that container only, and keep them after a restart")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
