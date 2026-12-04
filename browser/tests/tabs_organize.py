#!/usr/bin/env python3
"""Tab management on a real sidebar, with pages served from this Mac:

- Clear All keeps the tab you're on (and calls); with "Keep pages you've
  typed into" on, it keeps a page with typed text too; a double click
  clears once.
- Duplicate copies a folder and the folders inside it without loading a
  page, and Undo removes the copy. Copy Links copies a Markdown list and a
  formatted one.
- Move to Folder offers the folders that fit first, and filing from one
  site by hand twice offers a Folder Rule. When rules overlap, the
  narrower one files the tab.
- A tab you renamed keeps its name as it navigates, through Clear All,
  and across a restart; Undo Last Cleanup still works after a restart,
  with the page's history.
- Nested folders indent level by level and never scroll sideways; a
  folder made in one window is in the others; selected tabs look selected.

  python3 browser/tests/tabs_organize.py build/Lima.app
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import sys
import tempfile
import threading

from lima_fixture import Lima

PAGES = {
    "form.html": "<!doctype html><title>Form page</title><input id=a><script>"
                 "const a = document.getElementById('a'); a.focus(); a.value = 'typed by you';"
                 "a.dispatchEvent(new Event('input', { bubbles: true }));</script>",
    "plain.html": "<!doctype html><title>Plain page</title><p>Nothing typed here.</p>",
    "one.html": "<!doctype html><title>Page one</title><p>One</p>",
    "two.html": "<!doctype html><title>Page two</title><p>Two</p>",
}

COMMON = r"""
const done = arguments[arguments.length - 1];
const BASE = "__BASE__";
const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
const { tabURL, tabTitle } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const space = () => gZenWorkspaces.activeWorkspace;
const lazyTab = (url, title, win = window) => {
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, lazyTabTitle: title });
  tab.setAttribute("zen-workspace-id", win.gZenWorkspaces.activeWorkspace);
  // As a restored tab is: its page and title from the saved session.
  SessionStore.setTabState(tab, { entries: [{ url, title, triggeringPrincipal_base64: "" }], index: 1 });
  return tab;
};
const loaded = async url => {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true });
  tab.setAttribute("zen-workspace-id", space());
  for (let i = 0; i < 80 && (tab.linkedBrowser.currentURI.spec !== url || tab.hasAttribute("busy")); i++) await wait(100);
  return tab;
};
const live = tab => tab.isConnected && !tab.closing;
const toast = () => document.getElementById("lima-action-notice")?.textContent ?? "";
const run = action => gZenWorkspaces.promiseInitialized.then(action).then(done, error => done({ error: String(error), stack: error.stack }));
"""

FIRST = COMMON + r"""
run(async () => {
  const result = {};
  const here = gBrowser.selectedTab;

  // Clear All, with typed-page protection off (the default) and on.
  const typedOff = await loaded(BASE + "form.html");
  const plainOff = await loaded(BASE + "plain.html");
  await wait(1200);
  gBrowser.selectedTab = here;
  // A double click clears once: the second click gets the same run.
  const [a, b] = [window.limaClearTemporaryTabs(), window.limaClearTemporaryTabs()];
  result.doubleClick = a === b;
  await a;
  result.clearDefault = { typedClosed: !live(typedOff), plainClosed: !live(plainOff), hereKept: live(here), toast: toast() };
  Services.prefs.setBoolPref("lima.clearAll.keepTyped", true);
  const typedOn = await loaded(BASE + "form.html");
  const plainOn = await loaded(BASE + "plain.html");
  await wait(1200);
  gBrowser.selectedTab = here;
  const kept = await LimaTabCleanup.clear(window);
  result.clearKeepTyped = { typedKept: live(typedOn), plainClosed: !live(plainOn), typed: kept.typed };
  Services.prefs.clearUserPref("lima.clearAll.keepTyped");
  gBrowser.removeTab(typedOn, { animate: false, skipPermitUnload: true });

  // Duplicate a folder with a folder inside it; nothing loads; Undo removes the copy.
  const outer = gZenFolders.createFolder([lazyTab("https://example.com/dup/a", "Dup A"), lazyTab("https://example.com/dup/b", "Dup B")],
    { label: "Research", workspaceId: space() });
  await wait(400);
  const inner = gZenFolders.createFolder([lazyTab("https://example.com/dup/c", "Dup C")], { label: "Inner", workspaceId: space() });
  const { putAt } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  putAt(window, inner, { parent: outer.id, space: space(), pinned: true, before: [], after: [] });
  await wait(500);
  const copy = LimaTabCleanup.duplicateFolder(window, outer);
  await wait(500);
  const copyTabs = [...copy.folder.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")];
  result.duplicate = {
    label: copy.folder.label, tabs: copy.tabs, folders: copy.folders, nested: [...copy.folder.querySelectorAll("zen-folder")].map(folder => folder.label),
    notLoaded: copyTabs.every(tab => !tab.linkedPanel || tab.hasAttribute("pending")), below: outer.nextElementSibling === copy.folder,
    titles: copyTabs.map(tabTitle).sort(),
  };
  await LimaTabCleanup.undo(window, copy.id);
  await wait(800);
  result.duplicateUndo = !copy.folder.isConnected && copyTabs.every(tab => !live(tab)) && outer.isConnected && inner.isConnected;

  // Copy Links: Markdown in plain text, a list with links as HTML.
  const { copyFolderLinks } = ChromeUtils.importESModule("resource://lima/LimaFolderMenu.sys.mjs");
  const count = copyFolderLinks(outer);
  const read = flavor => {
    const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
    transferable.init(null);
    transferable.addDataFlavor(flavor);
    Services.clipboard.getData(transferable, Ci.nsIClipboard.kGlobalClipboard);
    const value = {};
    try { transferable.getTransferData(flavor, value); } catch { return ""; }
    return value.value.QueryInterface(Ci.nsISupportsString).data;
  };
  result.copyLinks = { count, text: read("text/plain"), html: read("text/html") };

  // Move to Folder offers the folders that fit first.
  const github = gZenFolders.createFolder([lazyTab("https://github.com/a", "Repo A"), lazyTab("https://github.com/b", "Repo B")], { label: "Code", workspaceId: space() });
  const reading = gZenFolders.createFolder([lazyTab("https://news.example/1", "News")], { label: "Reading", workspaceId: space() });
  await wait(500);
  const loose = lazyTab("https://github.com/new", "New repo");
  await wait(200);
  TabContextMenu.contextTab = loose;
  const moveList = document.getElementById("lima-tabctx-move-list");
  moveList.dispatchEvent(new Event("popupshowing"));
  const suggested = [...moveList.querySelectorAll(".lima-folder-suggestion")];
  result.suggestions = suggested.map(node => [node.getAttribute("label"), node.getAttribute("acceltext")]);
  // Filing by hand from one site twice offers a rule, once.
  suggested[0]?.doCommand();
  await wait(600);
  const firstOffer = toast().includes("File github.com");
  const another = lazyTab("https://github.com/other", "Other repo");
  await wait(200);
  TabContextMenu.contextTab = another;
  moveList.dispatchEvent(new Event("popupshowing"));
  moveList.querySelector(".lima-folder-suggestion")?.doCommand();
  await wait(600);
  const offers = [...document.querySelectorAll("#lima-toasts button")].map(node => node.textContent);
  result.ruleOffer = { firstOffer, filed: loose.group === github && another.group === github, offered: offers.includes("Remember Rule…"),
    noRuleSaved: !Services.prefs.getStringPref("lima.folders.rules", "").includes(github.id) };
  void reading;

  // Overlapping rules: the narrower one files the tab; equal ones leave it.
  const site = gZenFolders.createFolder([], { label: "Example", workspaceId: space() });
  const docs = gZenFolders.createFolder([], { label: "Example Docs", workspaceId: space() });
  const twinA = gZenFolders.createFolder([], { label: "Twin A", workspaceId: space() });
  const twinB = gZenFolders.createFolder([], { label: "Twin B", workspaceId: space() });
  Services.prefs.setStringPref("lima.folders.rules", JSON.stringify([[site.id, { domain: "rules.example", address: "", title: "" }],
    [docs.id, { domain: "docs.rules.example", address: "", title: "" }], [twinA.id, { domain: "twin.example", address: "", title: "" }],
    [twinB.id, { domain: "twin.example", address: "", title: "" }]]));
  await wait(300);
  const docPage = lazyTab("https://docs.rules.example/guide", "Guide");
  const twinPage = lazyTab("https://twin.example/x", "Twin");
  await wait(300);
  const tidy = await LimaTabCleanup.tidy(window);
  result.ruleConflict = { narrower: docPage.group === docs, tie: !twinPage.group || !twinPage.group.isZenFolder, filed: tidy.filed };
  Services.prefs.clearUserPref("lima.folders.rules");

  // Nested folders indent level by level, and the list never scrolls sideways.
  const level2 = gZenFolders.createFolder([lazyTab("https://example.com/n2", "Level two")], { label: "Level 2", workspaceId: space() });
  const level3 = gZenFolders.createFolder([lazyTab("https://example.com/n3", "Level three")], { label: "Level 3", workspaceId: space() });
  putAt(window, level2, { parent: outer.id, space: space(), pinned: true, before: [], after: [] });
  putAt(window, level3, { parent: level2.id, space: space(), pinned: true, before: [], after: [] });
  outer.collapsed = false; level2.collapsed = false; level3.collapsed = false;
  await wait(700);
  const x = folder => folder.querySelector(":scope > .tab-group-label-container .tab-group-label, :scope > .tab-group-label-container").getBoundingClientRect().left;
  const box = document.querySelector("#tabbrowser-arrowscrollbox")?.scrollbox;
  if (box) box.scrollLeft = 40;
  await wait(100);
  result.nested = { indents: [x(outer), x(level2), x(level3)].map(Math.round), scrollLeft: box?.scrollLeft ?? 0 };

  // Selected tabs look selected.
  const [s1, s2] = [lazyTab("https://example.com/s1", "Sel 1"), lazyTab("https://example.com/s2", "Sel 2")];
  const plainRow = lazyTab("https://example.com/s3", "Not selected");
  await wait(300);
  gBrowser.selectedTab = s1;
  gBrowser.addToMultiSelectedTabs(s2);
  await wait(200);
  const background = tab => getComputedStyle(tab.querySelector(".tab-background")).backgroundColor;
  result.multiSelect = { marked: s2.hasAttribute("multiselected"), distinct: background(s2) !== background(plainRow) };
  gBrowser.clearMultiSelectedTabs();
  gBrowser.selectedTab = here;

  // A folder made in one window is in the others.
  const other = OpenBrowserWindow();
  await new Promise(resolve => other.addEventListener("load", resolve, { once: true }));
  await other.gZenWorkspaces.promiseInitialized;
  await wait(1500);
  const shared = gZenFolders.createFolder([lazyTab("https://example.com/shared", "Shared")], { label: "Shared folder", workspaceId: space() });
  await wait(1500);
  result.crossWindow = { inOther: [...other.document.querySelectorAll("zen-folder")].some(folder => folder.label === "Shared folder") };
  other.close();
  void shared;

  // A renamed tab keeps its name as it navigates.
  const renamed = await loaded(BASE + "one.html");
  renamed.zenStaticLabel = "My name";
  gBrowser._setTabLabel(renamed, "My name", { _zenChangeLabelFlag: true });
  renamed.linkedBrowser.loadURI(Services.io.newURI(BASE + "two.html"), { triggeringPrincipal: principal });
  for (let i = 0; i < 80 && (!renamed.linkedBrowser.currentURI.spec.endsWith("two.html") || renamed.hasAttribute("busy")); i++) await wait(100);
  await wait(500);
  result.renamedNavigates = renamed.label;
  // Then Clear All takes it, and we restart before undoing.
  gBrowser.selectedTab = here;
  await gBrowser.TabStateFlusher.flush(renamed.linkedBrowser);
  const cleared = await LimaTabCleanup.clear(window);
  result.clearedRenamed = !live(renamed) && cleared.closed >= 1;
  return result;
});
"""

SECOND = COMMON + r"""
run(async () => {
  for (let i = 0; i < 50 && !window.limaUndoLastCleanup; i++) await wait(100);
  await window.limaUndoLastCleanup();
  await wait(1500);
  const back = [...gBrowser.tabs].find(tab => !tab.closing && tabURL(tab).endsWith("two.html"));
  const state = back ? JSON.parse(SessionStore.getTabState(back)) : null;
  return { back: !!back, label: back?.label, history: state?.entries?.map(entry => entry.url.split("/").at(-1)) ?? [], toast: toast() };
});
"""


def serve(directory):
    for name, body in PAGES.items():
        (directory / name).write_text(body)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(directory)))
    server.RequestHandlerClass.log_message = lambda *args: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/"


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-tabs-", dir="/tmp") as directory:
        root = Path(directory)
        pages = root / "pages"
        pages.mkdir()
        server, base = serve(pages)
        lima = Lima(app, root)
        try:
            lima.start()
            first = lima.run(FIRST.replace("__BASE__", base))
            checks = {
                "double click clears once": first.get("doubleClick") is True,
                "Clear All closes typed pages by default": first.get("clearDefault", {}).get("typedClosed") and first["clearDefault"].get("plainClosed") and first["clearDefault"].get("hereKept"),
                "Clear All keeps typed pages when asked": first.get("clearKeepTyped", {}).get("typedKept") and first["clearKeepTyped"].get("plainClosed") and first["clearKeepTyped"].get("typed") == 1,
                "duplicate copies nested folders without loading": first.get("duplicate", {}).get("tabs") == 3 and first["duplicate"].get("nested") == ["Inner"]
                    and first["duplicate"].get("notLoaded") and first["duplicate"].get("below") and first["duplicate"].get("titles") == ["Dup A", "Dup B", "Dup C"],
                "Undo removes the copy": first.get("duplicateUndo") is True,
                "Copy Links": first.get("copyLinks", {}).get("count") == 3 and "- [Dup A](https://example.com/dup/a)" in first["copyLinks"].get("text", "")
                    and "  - [Dup C](https://example.com/dup/c)" in first["copyLinks"]["text"] and '<a href="https://example.com/dup/a">Dup A</a>' in first["copyLinks"].get("html", ""),
                "Move to Folder suggests": (first.get("suggestions") or [[None]])[0][0] == "Code",
                "manual filing offers a rule": first.get("ruleOffer", {}).get("filed") and first["ruleOffer"].get("offered") and first["ruleOffer"].get("noRuleSaved")
                    and not first["ruleOffer"].get("firstOffer"),
                "narrower rule wins": first.get("ruleConflict", {}).get("narrower") and first["ruleConflict"].get("tie"),
                "nested folders indent": len(set(first.get("nested", {}).get("indents", []))) == 3 and first["nested"]["indents"] == sorted(first["nested"]["indents"])
                    and first["nested"].get("scrollLeft") == 0,
                "selected tabs look selected": first.get("multiSelect", {}).get("marked") and first["multiSelect"].get("distinct"),
                "folders are shared across windows": first.get("crossWindow", {}).get("inOther") is True,
                "a renamed tab keeps its name as it navigates": first.get("renamedNavigates") == "My name",
                "Clear All takes the renamed tab": first.get("clearedRenamed") is True,
            }
            failed = [name for name, ok in checks.items() if not ok]
            if failed:
                raise RuntimeError(f"{failed}\n{json.dumps(first, indent=2)}")
            lima.quit()
            lima.start()
            second = lima.run(SECOND.replace("__BASE__", base))
            if not second.get("back") or second.get("label") != "My name" or second.get("history") != ["one.html", "two.html"]:
                raise RuntimeError(f"Undo after a restart lost the tab, its name or its history: {second}")
            print(json.dumps({"first": first, "afterRestart": second}, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-5000:])
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
