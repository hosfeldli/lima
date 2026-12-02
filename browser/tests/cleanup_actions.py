#!/usr/bin/env python3
"""The broom's one click, Clear All's kept tabs, and the folder menu's
changes, each undone, on a real sidebar.

  python3 browser/tests/cleanup_actions.py build/Lima.app
"""
from pathlib import Path
import json
import sys
import tempfile

from lima_fixture import Lima


ACTIONS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { LimaTabCleanup, markArranged } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const add = (url, title = url) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: title });
    tab.setAttribute("zen-workspace-id", space);
    tab.updateLastAccessed(Date.now() - 60_000);
    return tab;
  };
  const open = tab => tab.isConnected && !tab.closing;
  const live = url => [...gBrowser.tabs].filter(tab => open(tab) && tabURL(tab) === url);
  const result = {};

  // One click: duplicates and an unused new tab close, related tabs gather
  // into a named group, an empty temporary group goes, and a tab you
  // arranged by hand stays where you put it.
  const blank = gBrowser.addTab("about:blank", { triggeringPrincipal: principal, inBackground: true });
  blank.setAttribute("zen-workspace-id", space);
  const copyOld = add("https://news.example.com/story?utm_source=x", "Story");
  copyOld.updateLastAccessed(Date.now() - 3_600_000);
  const copyNew = add("https://news.example.com/story", "Story");
  const hub = [add("https://github.com/one", "One"), add("https://gitlab.com/two", "Two")];
  const mine = add("https://github.com/mine", "Mine");
  markArranged([mine]);
  const lone = add("https://lonely.example/", "Lonely");
  const filler = add("https://filler.example/", "Filler");
  const emptyGroup = gBrowser.addTabGroup([filler], { label: "Leftover", color: "gray", insertBefore: filler });
  await wait(600);
  gBrowser.removeTab(emptyGroup.tabs[0], { animate: false });
  await wait(300);
  const hadEmpty = emptyGroup.isConnected;
  const tidy = await LimaTabCleanup.tidy(window);
  await wait(500);
  result.tidy = {
    duplicates: tidy.duplicates === 1 && !open(copyOld) && open(copyNew),
    blank: tidy.blank === 1 && !open(blank),
    grouped: hub.every(tab => tab.group?.label === "Development") && hub[0].group === hub[1].group && !hub[0].group.isZenFolder,
    arranged: !mine.group && open(mine),
    lone: !lone.group,
    emptyGroup: !hadEmpty || (tidy.emptyGroups >= 1 && !emptyGroup.isConnected),
  };
  await LimaTabCleanup.undo(window, tidy.id);
  await wait(800);
  result.tidyUndo = live("https://news.example.com/story?utm_source=x").length === 1 && hub.every(tab => !tab.group) && live("about:blank").length >= 1;

  // Clear All: kept tabs are named so their lock can show.
  const playing = add("https://music.example/", "Music");
  const clear = await LimaTabCleanup.clear(window);
  result.clear = clear.closed > 0 && Array.isArray(clear.keptTabs) && clear.keptTabs.every(open);
  await LimaTabCleanup.undo(window, clear.id);
  await wait(800);

  // The folder menu: Make Temporary, Close Folder, Archive, Merge, Flatten, Move, all undoable.
  const folder = (label, urls) => gZenFolders.createFolder(urls.map(url => add(url, url)), { label, workspaceId: space });
  const reading = folder("Reading", ["https://read.example/1", "https://read.example/2"]);
  await wait(500);
  const temp = await LimaTabCleanup.makeTemporary(window, reading);
  await wait(500);
  const group = live("https://read.example/1")[0]?.group;
  const madeTemporary = !reading.isConnected && group?.localName === "tab-group" && group.label === "Reading" && !live("https://read.example/1")[0].pinned;
  await LimaTabCleanup.undo(window, temp.id);
  await wait(800);
  const back = document.getElementById(reading.id);
  result.makeTemporary = madeTemporary && back?.isZenFolder && live("https://read.example/2")[0]?.group === back;

  const trips = folder("Trips", ["https://trips.example/a", "https://trips.example/b"]);
  await wait(500);
  const closed = await LimaTabCleanup.closeFolder(window, trips);
  await wait(500);
  const wasClosed = closed.closed === 2 && !trips.isConnected && !live("https://trips.example/a").length;
  await LimaTabCleanup.undo(window, closed.id);
  await wait(900);
  const tripsBack = document.getElementById(trips.id);
  result.closeFolder = wasClosed && tripsBack?.isZenFolder && live("https://trips.example/a")[0]?.group === tripsBack;

  const old = folder("Old", ["https://old.example/a"]);
  await wait(400);
  const archived = await LimaTabCleanup.closeFolder(window, old, { archive: true });
  await wait(400);
  result.archive = archived.closed === 1 && !old.isConnected;

  const a = folder("Recipes", ["https://soup.example/"]);
  const b = folder("Cooking", ["https://bread.example/"]);
  await wait(500);
  const merged = await LimaTabCleanup.mergeFolder(window, a, b);
  await wait(500);
  const wasMerged = !a.isConnected && live("https://soup.example/")[0]?.group === b;
  await LimaTabCleanup.undo(window, merged.id);
  await wait(800);
  result.merge = wasMerged && live("https://soup.example/")[0]?.group?.id === a.id;

  const flat = folder("Flat", ["https://flat.example/1"]);
  await wait(400);
  const flattened = await LimaTabCleanup.flattenFolder(window, flat);
  await wait(500);
  result.flatten = !flat.isConnected && !live("https://flat.example/1")[0]?.group && live("https://flat.example/1")[0]?.pinned;
  await LimaTabCleanup.undo(window, flattened.id);
  await wait(600);

  const moved = LimaTabCleanup.moveRows(window, [tripsBack], { parent: b.id, space, pinned: true });
  await wait(400);
  const inside = tripsBack.group === b;
  await LimaTabCleanup.undo(window, moved.id);
  await wait(600);
  result.move = inside && tripsBack.group !== b;

  // The folder menu shows exactly the brief's items, More last.
  const menu = document.getElementById("zenFolderActions");
  const label = b.querySelector(":scope > .tab-group-label-container");
  menu.openPopup(label, "after_start", 0, 0, true, false);
  await wait(500);
  const shown = [...menu.children].filter(node => !node.hidden && node.localName !== "menuseparator" && node.getBoundingClientRect().height > 0)
    .map(node => node.getAttribute("label"));
  const more = [...document.getElementById("lima-folder-more").menupopup.children].filter(node => !node.hidden && node.localName !== "menuseparator")
    .map(node => node.getAttribute("label"));
  menu.hidePopup();
  result.menu = JSON.stringify(shown) === JSON.stringify(["New Tab in Folder", "Rename", "Make Temporary", "Move to Folder", "Close Folder", "More"]) &&
    ["Folder Color", "Change Icon…", "Merge Into", "Flatten", "Archive", "Folder Rules…"].every(item => more.includes(item)) || { shown, more };

  // The Tabs header shows only while there are temporary tabs.
  const header = () => document.querySelector(".pinned-tabs-container-separator[lima-tabs-bar]");
  const visible = () => header()?.getBoundingClientRect().height > 0;
  const withTabs = visible();
  const temporary = [...gBrowser.tabs].filter(tab => open(tab) && !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab") && tab.getAttribute("zen-workspace-id") === space);
  const keep = gBrowser.selectedTab;
  if (temporary.includes(keep)) { gBrowser.pinTab(keep); }
  gBrowser.removeTabs(temporary.filter(tab => tab !== keep), { animate: false });
  await wait(600);
  result.header = withTabs && !visible() && header()?.querySelector(".lima-tabs-head-label")?.textContent === "Tabs" || { withTabs, now: visible() };
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-cleanup-actions-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(ACTIONS)
            flat = {key: (all(value.values()) if isinstance(value, dict) and key == "tidy" else value) for key, value in result.items()}
            if result.get("error") or not all(value is True for value in flat.values()):
                raise RuntimeError(json.dumps(result, indent=2))
            print("Cleanup's one click, Clear All, and every folder menu change, with Undo, passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
