#!/usr/bin/env python3
"""Check LimaZenAdapter against the packaged Zen, so a Zen bump that renames
or drops part of gZenWorkspaces fails here instead of in the sidebar.

Also checks that no overlay module calls gZenWorkspaces directly: every use
goes through browser/overlay/lima/LimaZenAdapter.sys.mjs.

  python3 browser/tests/zen_adapter.py build/Lima.app
"""
from pathlib import Path
import json
import re
import sys
import tempfile

from lima_fixture import Lima

OVERLAY = Path(__file__).resolve().parents[1] / "overlay" / "lima"

ADAPTER = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaZen, ZEN_WORKSPACES_API } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
  await LimaZen.ready(window);
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const result = {};
  result.missing = LimaZen.missing(window);
  result.api = Object.keys(ZEN_WORKSPACES_API).length >= 10;
  const id = LimaZen.activeSpaceId(window);
  const space = LimaZen.activeSpace(window);
  result.active = typeof id === "string" && id.length > 0 && space?.localName === "zen-workspace" && space.id === id;
  result.element = LimaZen.spaceElement(window, id) === space && LimaZen.spaceElement(window, "") === null;
  const spaces = LimaZen.spaces(window);
  result.spaces = Array.isArray(spaces) && spaces.some(item => item.uuid === id) && typeof LimaZen.spaceName(window, id) === "string";
  result.containers = !!space.pinnedTabsContainer && !!space.tabsContainer && space.tabsContainer !== space.pinnedTabsContainer;
  result.ready = LimaZen.available(window) && !LimaZen.isChangingSpace(window);
  // Tabs: every tab is listed, a new one belongs to the shown Space, and moving
  // it to the Space it's in changes nothing.
  const tab = gBrowser.addTab("https://example.com/zen-adapter", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    inBackground: true, createLazyBrowser: true, lazyTabTitle: "Adapter" });
  tab.setAttribute("zen-workspace-id", id);
  await wait(300);
  const selected = gBrowser.selectedTab;
  LimaZen.moveTabToSpace(window, tab, id);
  result.tabs = [...LimaZen.allTabs(window)].includes(tab) && LimaZen.inActiveSpace(window, tab) && gBrowser.selectedTab === selected &&
    tab.getAttribute("zen-workspace-id") === id;
  // A sync ID: an existing one is kept, and a tab Zen hasn't keyed yet gets
  // one straight away, which its session record then carries.
  const keyed = tab.id;
  const fresh = gBrowser.addTab("https://example.com/zen-adapter-sync", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    inBackground: true, createLazyBrowser: true, lazyTabTitle: "Adapter sync" });
  const freshID = LimaZen.tabSyncId(window, fresh);
  const { TabState } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabState.sys.mjs");
  result.syncId = !!keyed && LimaZen.tabSyncId(window, tab) === keyed && !!freshID && fresh.id === freshID &&
    TabState.collect(fresh).zenSyncId === freshID;
  await wait(300);
  result.syncIdStable = fresh.id === freshID;
  gBrowser.removeTab(fresh, { animate: false });
  // Temporary groups below the Tabs header, but not split views.
  const other = gBrowser.addTab("https://example.org/zen-adapter", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    inBackground: true, createLazyBrowser: true, lazyTabTitle: "Adapter two" });
  other.setAttribute("zen-workspace-id", id);
  const group = gBrowser.addTabGroup([tab, other], { label: "Adapter group", color: "gray", insertBefore: tab });
  group.setAttribute("lima-automatic-group", "Adapter group");
  await wait(300);
  result.groups = LimaZen.temporaryGroups(window).includes(group) && LimaZen.temporaryGroups(window, "[lima-automatic-group]").includes(group);
  // A folder lives in the pinned container, and the sidebar code finds it.
  const folder = gZenFolders.createFolder([], { label: "Adapter folder", workspaceId: id });
  await wait(300);
  result.folder = space.pinnedTabsContainer.contains(folder) && !LimaZen.temporaryGroups(window).includes(folder);
  gBrowser.removeTabs([tab, other], { animate: false });
  try { await folder.delete(); } catch {}
  // The Shelf (Zen's Essentials): its tiles in order, moved the way Zen's
  // drag moves them, sections and sorting (LimaShelf), each with Undo.
  const { LimaShelf } = ChromeUtils.importESModule("resource://lima/LimaShelf.sys.mjs");
  const tile = (path, title) => {
    const made = gBrowser.addTab(`https://${path}/`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      inBackground: true, createLazyBrowser: true, lazyTabTitle: title });
    made.linkedBrowser;
    gZenPinnedTabManager.addToEssentials(made);
    return made;
  };
  const before = LimaZen.essentialTabs(window).length;
  const [c, a, b] = [tile("c.example", "Charlie"), tile("a.example", "Alpha"), tile("b.example", "Bravo")];
  await wait(400);
  // Zen shows an unloaded Shelf tile's label as "New Tab", so tiles are told apart by address.
  const names = { "c.example": "Charlie", "a.example": "Alpha", "b.example": "Bravo" };
  const nameOf = tile => { try { return names[new URL(tile.url).hostname] ?? "?"; } catch { return "?"; } };
  const shelf = () => LimaShelf.tiles(window).slice(before).map(nameOf);
  result.shelf = !!LimaZen.essentialsSection(window) && JSON.stringify(shelf()) === JSON.stringify(["Charlie", "Alpha", "Bravo"]);
  result.shelfMove = LimaZen.moveEssential(window, b, c) && JSON.stringify(shelf()) === JSON.stringify(["Bravo", "Charlie", "Alpha"])
    && LimaZen.moveEssential(window, b, null) && shelf().at(-1) === "Bravo" && !LimaZen.moveEssential(window, b, b);
  const sorted = LimaShelf.sort(window, "site");
  await wait(200);
  const order = shelf();
  result.shelfSort = sorted && order.indexOf("Alpha") < order.indexOf("Bravo") && order.indexOf("Bravo") < order.indexOf("Charlie");
  const undo = [...document.querySelectorAll("#lima-toasts .lima-toast")].find(node => node.textContent.includes("Shelf sorted"))?.querySelector(".lima-toast-undo");
  undo?.click();
  await wait(300);
  result.shelfUndo = !!undo && JSON.stringify(shelf()) === JSON.stringify(["Charlie", "Alpha", "Bravo"]);
  // A section from Alpha and Bravo: it begins a new line of the grid, and a sort keeps the sections.
  const section = LimaShelf.place(window, [a, b], { name: "Row" });
  result.shelfRow = !!section && a.hasAttribute("lima-shelf-row") && LimaShelf.sectionOfTab(window, b)?.name === "Row"
    && getComputedStyle(a).gridColumnStart === "1";
  LimaShelf.sort(window, "site");
  await wait(200);
  const tiles = LimaShelf.tiles(window).slice(before);
  result.shelfRowsKept = shelf().join() === "Charlie,Alpha,Bravo" && tiles[1].rowStart;
  // The tab menu offers Move to Section on a tile only.
  const menu = document.getElementById("tabContextMenu");
  const rightClick = async node => {
    // The trigger event's target is how Firefox's tab menu finds its tab.
    const trigger = new MouseEvent("contextmenu", { button: 2 });
    node.dispatchEvent(trigger);
    const opened = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
    menu.openPopupAtScreen(window.screenX + 100, window.screenY + 100, true, trigger);
    await Promise.race([opened, wait(2000)]);
  };
  await rightClick(a);
  result.shelfMenu = !document.getElementById("lima-tabctx-shelf").hidden && !!document.getElementById("lima-tabctx-shelf-new");
  const plain = gBrowser.addTab("https://example.net/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true, createLazyBrowser: true });
  menu.hidePopup();
  await wait(200);
  // On a tab that isn't a tile, it isn't there.
  gBrowser.selectedTab = plain;
  await wait(300);
  await rightClick(plain);
  result.shelfMenuOnlyTiles = document.getElementById("lima-tabctx-shelf").hidden;
  menu.hidePopup();
  for (const item of [a, b, c]) gZenPinnedTabManager.removeEssentials(item);
  gBrowser.removeTabs([a, b, c, plain], { animate: false });
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def direct_calls():
    """Overlay modules that use gZenWorkspaces without the adapter."""
    found = []
    for path in sorted(OVERLAY.rglob("*.mjs")) + sorted(OVERLAY.rglob("*.js")):
        if path.name in ("LimaZenAdapter.sys.mjs", "bundle.js"):
            continue
        for number, line in enumerate(path.read_text().splitlines(), 1):
            if re.search(r"\bgZenWorkspaces\b", line):
                found.append(f"{path.relative_to(OVERLAY)}:{number}")
    return found


def main(app):
    direct = direct_calls()
    if direct:
        raise RuntimeError(f"Use LimaZenAdapter instead of gZenWorkspaces in: {', '.join(direct)}")
    with tempfile.TemporaryDirectory(prefix="lima-zen-adapter-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(ADAPTER)
            checks = {key: value for key, value in result.items() if key != "missing"} if isinstance(result, dict) else {}
            if not checks or result.get("error") or result.get("missing") != [] or not all(checks.values()):
                raise RuntimeError(f"Zen adapter check failed: {json.dumps(result, indent=2)}")
            print("Lima's Zen adapter matches the packaged Zen:", ", ".join(checks))
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
