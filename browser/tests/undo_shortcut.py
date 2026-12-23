#!/usr/bin/env python3
"""⌘Z for browser actions in a packaged Lima.

With nothing you type in focused (the sidebar), ⌘Z undoes the newest Lima
or browser action: a closed tab comes back in the same folder, with a toast
saying so; Clear All comes back; ⌘⇧Z closes the reopened tab again. While
you type in a web page's field, ⌘Z is the page's own undo and reopens
nothing. Lima Search's undo history lists the same actions in the same
order. ⌘D bookmarks the page with Lima's toast (no Firefox dialog or
window) and ⌘Z takes the bookmark away; ⌘Y opens Lima Search in History.

    python3 browser/tests/undo_shortcut.py build/Lima.app
"""
import http.server
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

PAGES = {
    "/one": "<!doctype html><title>Folder page</title><p>In a folder</p>",
    "/two": "<!doctype html><title>Loose page two</title><p>Two</p>",
    "/three": "<!doctype html><title>Loose page three</title><p>Three</p>",
    "/form": "<!doctype html><title>A form</title><input id=field autofocus>",
    "/decoy": "<!doctype html><title>Decoy</title><p>Closed before typing</p>",
}


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path, "").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const value = await test(); if (value) return value; }
  return test();
}
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
// ⌘Z (or ⌘⇧Z), trusted, as a person presses it.
function cmdZ(shift = false) {
  const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
  const shiftKey = new KeyboardEvent("", { key: "Shift", code: "ShiftLeft" });
  const z = new KeyboardEvent("", { key: shift ? "Z" : "z", code: "KeyZ", keyCode: 90 });
  tip.keydown(meta); if (shift) tip.keydown(shiftKey); tip.keydown(z); tip.keyup(z); if (shift) tip.keyup(shiftKey); tip.keyup(meta);
}
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const urlOf = tab => tab.linkedBrowser?.currentURI?.spec ?? "";
const find = url => gBrowser.tabs.find(tab => urlOf(tab) === url && !tab.closing);
const focusSidebar = () => { Services.focus.clearFocus(window); document.getElementById("tabbrowser-tabs").focus?.(); };
const toast = () => document.getElementById("lima-action-notice")?.textContent ?? "";
const run = task => task().then(value => done(value ?? true), error => done({ error: String(error), stack: error.stack }));
"""

FOLDER = COMMON + r"""
const [root] = arguments;
run(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenStartup.promiseInitialized;
  await wait(1000);
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
  const out = {};
  const tab = gBrowser.addTab(`${root}/one`, { triggeringPrincipal: principal });
  await until(() => urlOf(tab).endsWith("/one") && !tab.hasAttribute("busy"));
  const folder = gZenFolders.createFolder([tab], { label: "Undo fixture" });
  await until(() => tab.group?.isZenFolder);
  out.folder = folder?.id ?? tab.group?.id;
  gBrowser.selectedTab = tab;
  await wait(500);
  gBrowser.removeTab(tab, { animate: false });
  await wait(300);
  out.closed = !find(`${root}/one`);
  focusSidebar();
  cmdZ();
  const back = await until(() => find(`${root}/one`));
  out.reopened = !!back;
  out.sameFolder = back?.group?.id === out.folder;
  out.history = back ? await until(() => back.linkedBrowser.currentURI.spec.endsWith("/one")) : false;
  out.toast = await until(() => /Reopened/.test(toast()) && toast(), 3000);
  // ⌘⇧Z closes it again.
  focusSidebar();
  cmdZ(true);
  out.redone = await until(() => !find(`${root}/one`), 3000);
  // The undo history lists what ⌘Z works through, newest first.
  const { LimaUndoHistory } = ChromeUtils.importESModule("resource://lima/LimaUndoHistory.sys.mjs");
  out.list = LimaUndoHistory.list().slice(0, 3).map(entry => [entry.title, entry.done]);
  return out;
});
"""

CLEAR = COMMON + r"""
const [root] = arguments;
run(async () => {
  const out = {};
  const two = gBrowser.addTab(`${root}/two`, { triggeringPrincipal: principal });
  const three = gBrowser.addTab(`${root}/three`, { triggeringPrincipal: principal });
  await until(() => !two.hasAttribute("busy") && !three.hasAttribute("busy") && urlOf(two).endsWith("/two") && urlOf(three).endsWith("/three"));
  gBrowser.selectedTab = gBrowser.addTab("about:blank", { triggeringPrincipal: principal });
  await wait(300);
  window.limaClearTemporaryTabs();
  out.cleared = await until(() => !find(`${root}/two`) && !find(`${root}/three`));
  await wait(500);
  focusSidebar();
  cmdZ();
  out.restored = await until(() => find(`${root}/two`) && find(`${root}/three`), 10000);
  return out;
});
"""

TYPED = COMMON + r"""
const [root] = arguments;
run(async () => {
  const out = {};
  // Something to reopen if ⌘Z went the wrong way.
  const decoy = gBrowser.addTab(`${root}/decoy`, { triggeringPrincipal: principal });
  await until(() => !decoy.hasAttribute("busy") && urlOf(decoy).endsWith("/decoy"));
  gBrowser.removeTab(decoy, { animate: false });
  await wait(300);
  const tab = gBrowser.addTab(`${root}/form`, { triggeringPrincipal: principal });
  gBrowser.selectedTab = tab;
  await until(() => !tab.hasAttribute("busy") && tab.linkedBrowser.contentTitle === "A form");
  tab.linkedBrowser.focus();
  await wait(500);
  out.tabs = gBrowser.tabs.length;
  return out;
});
"""

TYPED_UNDO = COMMON + r"""
const [root, before] = arguments;
run(async () => {
  cmdZ();
  await wait(1200);
  return { reopened: !!find(`${root}/decoy`), tabs: gBrowser.tabs.length, before };
});
"""

BOOKMARK = COMMON + r"""
const [root] = arguments;
function cmd(letter) {
  const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
  const key = new KeyboardEvent("", { key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0) });
  tip.keydown(meta); tip.keydown(key); tip.keyup(key); tip.keyup(meta);
}
run(async () => {
  const out = {};
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const url = `${root}/two`;
  const tab = gBrowser.addTab(url, { triggeringPrincipal: principal });
  gBrowser.selectedTab = tab;
  await until(() => !tab.hasAttribute("busy") && urlOf(tab) === url);
  const windows = () => [...Services.wm.getEnumerator(null)].length;
  out.windowsBefore = windows();
  focusSidebar();
  cmd("d");
  out.bookmarked = !!(await until(() => PlacesUtils.bookmarks.fetch({ url }), 5000));
  out.toast = await until(() => /Bookmarked/.test(toast()) && toast(), 3000);
  const panel = document.getElementById("editBookmarkPanel");
  out.firefoxPanel = !!panel && panel.state !== "closed";
  out.windowsAfter = windows();
  focusSidebar();
  cmdZ();
  out.unbookmarked = await until(async () => !(await PlacesUtils.bookmarks.fetch({ url })), 5000);
  // ⌘Y: Lima Search, looking in History.
  focusSidebar();
  cmd("y");
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  out.history = await until(() => { const p = LimaSearchPanel.panelFor(window); return p?.isOpen && p.target; }, 5000);
  LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
  out.windowsEnd = windows();
  return out;
});
"""


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = f"http://127.0.0.1:{server.server_address[1]}"
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {detail}", flush=True)
        if not ok:
            failures.append(name)

    with tempfile.TemporaryDirectory(prefix="lima-undo-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            chrome = lambda script, *args: run_script(lima.send, "chrome", script, list(args))
            folder = chrome(FOLDER, root)
            if "error" in folder:
                raise RuntimeError(folder)
            expect("the tab closed", folder["closed"], folder)
            expect("⌘Z in the sidebar reopens it", folder["reopened"] and folder["history"], folder)
            expect("in the same folder", folder["sameFolder"], folder)
            expect("with a toast that says so", "Reopened Folder page" in (folder["toast"] or ""), folder["toast"])
            expect("⌘⇧Z closes it again", folder["redone"], folder)
            expect("Lima Search's undo history lists it", any("Folder page" in title for title, _ in folder["list"]), folder["list"])

            cleared = chrome(CLEAR, root)
            expect("Clear All, then ⌘Z brings the tabs back", cleared.get("cleared") and cleared.get("restored"), cleared)

            mark = chrome(BOOKMARK, root)
            if "error" in mark:
                raise RuntimeError(mark)
            expect("⌘D bookmarks the page, with Lima's toast", mark["bookmarked"] and "Bookmarked" in (mark["toast"] or ""), mark)
            expect("…and opens no Firefox dialog or window", not mark["firefoxPanel"] and mark["windowsAfter"] == mark["windowsBefore"], mark)
            expect("⌘Z takes the bookmark away", mark["unbookmarked"], mark)
            expect("⌘Y opens Lima Search in History", mark["history"] == "history" and mark["windowsEnd"] == mark["windowsBefore"], mark)

            typed = chrome(TYPED, root)
            # Type into the page's field, then ⌘Z: the page's own undo.
            lima.send("Marionette:SetContext", {"value": "content"})
            handles = lima.send("WebDriver:GetWindowHandles", {})
            for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                if lima.send("WebDriver:GetCurrentURL", {})["value"].endswith("/form"):
                    break
            field = lima.send("WebDriver:FindElement", {"using": "css selector", "value": "#field"})["value"]
            element = list(field.values())[0]
            lima.send("WebDriver:ElementSendKeys", {"id": element, "text": "hello"})
            time.sleep(0.5)
            value = lambda: lima.send("WebDriver:ExecuteScript", {"script": "return document.getElementById('field').value", "args": []})["value"]
            typed_value = value()
            lima.send("Marionette:SetContext", {"value": "chrome"})
            after = chrome(TYPED_UNDO, root, typed["tabs"])
            lima.send("Marionette:SetContext", {"value": "content"})
            undone_value = value()
            lima.send("Marionette:SetContext", {"value": "chrome"})
            expect("typing in a page, then ⌘Z, undoes the typing", typed_value == "hello" and undone_value != "hello", (typed_value, undone_value))
            expect("and doesn't reopen a tab", not after["reopened"] and after["tabs"] == typed["tabs"], after)
        finally:
            lima.shut_down()
            server.shutdown()
    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print("\n⌘Z for browser actions passed")


if __name__ == "__main__":
    main()
