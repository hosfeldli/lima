#!/usr/bin/env python3
"""Lima has no bookmarks (LimaNoBookmarks): no menu, right-click item, star,
toolbar, shortcut, command or search result offers one, a page bookmarked
before is left in Firefox's database but never shown, and what is kept in the
same database (Notebook folders, the Reading List) still works.

  python3 browser/tests/no_bookmarks.py build/Lima.app
"""
from pathlib import Path
import http.server
import sys
import tempfile
import threading

from lima_fixture import Lima


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><title>Zebra page</title><h1>Zebra</h1><a href='/other' id=link>Other</a>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


CHECK = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(60)) { const got = await test(); if (got) return got; } return null; };
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const { BOOKMARK_ITEMS } = ChromeUtils.importESModule("resource://lima/LimaNoBookmarks.sys.mjs");
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
  const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const about = /bookmark/i;
  const words = node => node.getAttribute?.("label") || node.label || node.textContent || "";
  const gone = node => node.hidden || node.getAttribute("collapsed") === "true" || node.getAttribute("hidden") === "true";
  const offered = root => [...root.children].filter(node => !gone(node) && about.test(words(node))).map(node => node.id || words(node));
  const out = {};

  // One bookmarked before, never visited.
  const old = await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: "https://quokka.example/kept", title: "Quokka kept" });

  const tab = gBrowser.addTab("@ROOT@/zebra", { triggeringPrincipal: principal });
  gBrowser.selectedTab = tab;
  await until(() => tab.label === "Zebra page");

  // Menus: the menu bar, View's submenus, and each right-click menu as Firefox fills it.
  out.menuBar = offered(document.getElementById("main-menubar"));
  const fill = async popup => { popup.dispatchEvent(new CustomEvent("popupshowing", { bubbles: true, cancelable: true })); await wait(100); return offered(popup); };
  out.menus = {};
  for (const menu of document.querySelectorAll("#main-menubar > menu:not([hidden]):not([collapsed])")) out.menus[menu.id] = await fill(menu.menupopup);
  out.items = BOOKMARK_ITEMS.map(id => document.getElementById(id)).filter(node => node && !gone(node)).map(node => node.id);
  const tabMenu = document.getElementById("tabContextMenu");
  out.tabItems = offered(tabMenu);
  // Firefox shows its page items by their `hidden` each time: still away.
  for (const id of ["context-bookmarkpage", "context-bookmarklink"]) document.getElementById(id).hidden = false;
  out.pageItems = offered(document.getElementById("contentAreaContextMenu"));
  const shown = id => { const node = document.getElementById(id); return !!node && node.getBoundingClientRect().height > 0; };
  out.chrome = ["PersonalToolbar", "star-button-box", "bookmarks-menu-button", "personal-bookmarks"].filter(shown);

  // Commands and scopes.
  out.commands = (await LimaCommands.list({ win: window, isPrivate: false, context: { url: "@ROOT@/zebra" } })).filter(item => about.test(`${item.id} ${item.title} ${item.description ?? ""}`)).map(item => item.id);

  // Search: the old bookmark isn't found; a page you visited is, as history.
  const rows = async query => {
    LimaSearchPanel.open(window, query);
    const panel = LimaSearchPanel.panelFor(window);
    await until(() => panel.settled(), 6000);
    await wait(400);
    const items = [...document.querySelectorAll("#lima-search-results .lima-s-row")].map(node => node.textContent.replace(/\s+/g, " ").trim());
    panel.close({ restoreFocus: false });
    return items;
  };
  out.quokka = (await rows("quokka kept")).filter(row => /quokka\.example/.test(row));
  out.visited = (await rows("zebra page")).filter(row => /zebra/i.test(row));
  out.kept = !!(await PlacesUtils.bookmarks.fetch(old.guid));

  // The Notebook's folders and the Reading List still work.
  const note = await LimaNotesBookmarks.createNote({ title: "Wombat", kind: "classic", markdown: "hello" });
  await LimaNotesBookmarks.organize(note.id, "Animals");
  out.note = JSON.stringify(await LimaNotesBookmarks.outline()).includes("Animals");
  const later = gBrowser.addTab("@ROOT@/later", { triggeringPrincipal: principal });
  gBrowser.selectedTab = later;
  await until(() => later.label === "Zebra page");
  await LimaReading.readLater(window, later);
  out.reading = (await LimaReading.readingRows("")).list.map(item => item.url);
  done(out);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

def main(app):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = f"http://127.0.0.1:{server.server_port}"
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-no-bookmarks-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            got = lima.run(CHECK.replace("@ROOT@", root))
        finally:
            lima.shut_down()
            server.shutdown()
    if got.get("error"):
        raise RuntimeError(got["error"])

    def check(ok, what, detail):
        print(("ok   " if ok else "FAIL ") + what)
        if not ok:
            problems.append(f"{what}: {detail}")

    check(got["menuBar"] == [], "the menu bar has no Bookmarks menu", got["menuBar"])
    check(len(got["menus"]) >= 5 and not any(got["menus"].values()), "no menu offers a bookmark", got["menus"])
    check(got["items"] == [], "Firefox's bookmark items are away", got["items"])
    check(got["tabItems"] == [] and got["pageItems"] == [], "nor do right-click menus", [got["tabItems"], got["pageItems"]])
    check(got["chrome"] == [], "no star, toolbar or button", got["chrome"])
    check(got["commands"] == [], "Lima Search has no bookmark command", got["commands"])
    check(got["quokka"] == [], "a page only bookmarked before isn't found", got["quokka"])
    check(bool(got["visited"]), "a page you visited still is", got["visited"])
    check(got["kept"], "…and the old bookmark is left as it was", got["kept"])
    check(got["note"], "Notebook folders still work", got["note"])
    check(got["reading"] == [f"{root}/later"], "the Reading List still works", got["reading"])
    if problems:
        raise SystemExit("\n".join(problems))
    print("no bookmarks: nothing offers, finds or shows one, and what was saved is left alone")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve())
