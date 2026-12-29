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
    lone: !lone.group || `joined ${lone.group.label}: ${lone.group.tabs.map(tab => tab.label).join(", ")}`,
    emptyGroup: !hadEmpty || (tidy.emptyGroups >= 1 && !emptyGroup.isConnected),
  };
  await LimaTabCleanup.undo(window, tidy.id);
  await wait(800);
  result.tidyUndo = live("https://news.example.com/story?utm_source=x").length === 1 && hub.every(tab => !tab.group) && live("about:blank").length >= 1;

  // Clean Up This Folder…: the folder's copies and sites are suggested (every
  // tab in it is saved, and was offered nothing before), the preview shows
  // them, applying makes a folder inside it, and Undo puts it all back.
  const work = gZenFolders.createFolder([add("https://dup.example/a", "Dup"), add("https://dup.example/a", "Dup"),
    add("https://gh.example/1", "One"), add("https://gh.example/2", "Two"), add("https://other.example/", "Other")], { label: "Work", workspaceId: space });
  await wait(600);
  const inWork = () => [...work.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].filter(open);
  const review = LimaTabCleanup.analyze(window, work.id, { layout: true });
  const keys = review.suggestions.flatMap(suggestion => suggestion.changes.map(change => change.key));
  result.folderReview = (review.scope === work.id && review.suggestions.map(suggestion => suggestion.id).sort().join() === "duplicates,related" &&
    review.layout?.[0]?.rows.length === 5) || { scope: review.scope, suggestions: review.suggestions, layout: review.layout };
  const applied = await LimaTabCleanup.applySuggestions(window, work.id, keys);
  await wait(600);
  const nestedFolders = [...work.querySelectorAll("zen-folder")].map(folder => [folder.label, folder.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])").length]);
  result.folderApply = (applied.closed === 1 && JSON.stringify(nestedFolders) === JSON.stringify([["Gh", 2]]) && inWork().length === 4) || { applied, nestedFolders, count: inWork().length };
  await LimaTabCleanup.undo(window, applied.id);
  await wait(800);
  result.folderUndo = (!work.querySelector("zen-folder") && inWork().length === 5) || { nested: work.querySelectorAll("zen-folder").length, count: inWork().length };
  gBrowser.removeTabs(inWork(), { animate: false });
  await wait(400);
  if (work.isConnected) await work.delete();
  await wait(400);

  // Clear All: every temporary tab and group goes, loading or in a group,
  // except the tab you're looking at and work in progress (here, a tab
  // playing sound: the rule Cleanup uses), which the toast names. No new tab
  // takes its place, and the toast's Undo brings everything back in order.
  const inSpace = () => [...gBrowser.tabs].filter(tab => open(tab) && tab.getAttribute("zen-workspace-id") === space && !tab.hasAttribute("zen-empty-tab"));
  const temporaryNow = () => inSpace().filter(tab => !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.group?.isZenFolder);
  const busy = add("https://loading.example/", "Loading");
  busy.setAttribute("busy", "true");
  busy.setAttribute("soundplaying", "true");
  const clearGroup = [add("https://g.example/1", "G1"), add("https://g.example/2", "G2")];
  gBrowser.addTabGroup(clearGroup, { label: "Mine", color: "blue", insertBefore: clearGroup[0] });
  const here = add("https://here.example/", "Here");
  gBrowser.selectedTab = here;
  await wait(300);
  const listBefore = inSpace().map(tab => `${tabURL(tab)}|${tab.group?.label ?? ""}`);
  const temporaryBefore = temporaryNow().length;
  document.querySelector(".lima-tabs-bar-clear").click();
  let clearToast;
  for (let i = 0; i < 100 && !(clearToast = document.querySelector("#lima-action-notice .lima-toast-undo")?.closest(".lima-toast")); i++) await wait(30);
  await wait(400);
  const left = temporaryNow();
  result.clear = (left.length === 2 && left.includes(here) && left.includes(busy) && gBrowser.selectedTab === here &&
    clearToast?.querySelector(".lima-toast-copy")?.textContent === `${temporaryBefore - 2} tabs cleared1 playing kept`) ||
    { left: left.map(tabURL), toast: clearToast?.textContent, temporaryBefore };
  clearToast?.querySelector(".lima-toast-undo")?.click();
  for (let i = 0; i < 60 && inSpace().length < listBefore.length; i++) await wait(50);
  await wait(800);
  const listAfter = inSpace().map(tab => `${tabURL(tab)}|${tab.group?.label ?? ""}`);
  result.clearUndo = JSON.stringify(listAfter) === JSON.stringify(listBefore) || { listBefore, listAfter };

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

  // Delete N Selected: two folders (one with a folder inside) and a loose
  // tab, in one run with no question; Undo brings back the folders, their
  // nesting and tabs, and the tab.
  const outer = folder("Delete Outer", ["https://del.example/o1", "https://del.example/o2"]);
  const second = folder("Delete Second", ["https://del.example/s1"]);
  await wait(500);
  const innerDel = folder("Delete Inner", ["https://del.example/i1"]);
  await wait(400);
  await LimaTabCleanup.moveRows(window, [innerDel], { parent: outer.id, space, pinned: true });
  const looseDel = add("https://del.example/loose", "Loose");
  await wait(600);
  const keepHere = gBrowser.selectedTab;
  gBrowser.selectedTab = looseDel;
  await wait(200);
  outer.setAttribute("lima-selected", "");
  second.setAttribute("lima-selected", "");
  const deleteMenu = document.getElementById("zenFolderActions");
  deleteMenu.openPopup(outer.querySelector(":scope > .tab-group-label-container"), "after_start", 0, 0, true, false);
  await wait(400);
  const deleteItem = document.getElementById("lima-delete-selected-folder");
  const deleteLabel = deleteItem?.getAttribute("label");
  deleteMenu.hidePopup();
  deleteItem?.doCommand();
  let deleteToast;
  for (let i = 0; i < 100 && !(deleteToast = document.querySelector("#lima-action-notice .lima-toast-undo")?.closest(".lima-toast")); i++) await wait(30);
  await wait(500);
  const delURLs = ["o1", "o2", "s1", "i1", "loose"].map(name => `https://del.example/${name}`);
  const deleted = { label: deleteLabel, asked: !!document.querySelector(".lima-toast[data-tone=ask]"), toast: deleteToast?.textContent ?? "",
    gone: !outer.isConnected && !second.isConnected && !innerDel.isConnected && delURLs.every(url => !live(url).length) };
  deleteToast?.querySelector(".lima-toast-undo")?.click();
  for (let i = 0; i < 60 && !document.getElementById(innerDel.id); i++) await wait(50);
  await wait(900);
  const outerBack = document.getElementById(outer.id), innerBack = document.getElementById(innerDel.id), secondBack = document.getElementById(second.id);
  deleted.back = !!outerBack?.isZenFolder && !!secondBack?.isZenFolder && innerBack?.parentElement?.closest("zen-folder") === outerBack &&
    live("https://del.example/o1")[0]?.group === outerBack && live("https://del.example/i1")[0]?.group === innerBack &&
    live("https://del.example/s1")[0]?.group === secondBack && live("https://del.example/loose").length === 1 && outerBack.label === "Delete Outer";
  result.deleteSelected = (deleted.label === "Delete 3 Selected" && !deleted.asked && deleted.gone && deleted.back &&
    deleted.toast.startsWith("2 folders deleted")) || deleted;
  gBrowser.selectedTab = keepHere;
  for (const made of [outerBack, secondBack]) if (made?.isConnected) await LimaTabCleanup.closeFolder(window, made).catch(() => {});
  gBrowser.removeTabs(live("https://del.example/loose"), { animate: false });
  await wait(400);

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

  const moved = await LimaTabCleanup.moveRows(window, [tripsBack], { parent: b.id, space, pinned: true });
  await wait(400);
  const inside = tripsBack.group === b;
  await LimaTabCleanup.undo(window, moved.id);
  await wait(600);
  result.move = inside && tripsBack.group !== b;

  // The folder menu: short groups, More last; Move to Folder mirrors the sidebar's nesting.
  const menu = document.getElementById("zenFolderActions");
  const inner = gZenFolders.createFolder([], { label: "Inner", workspaceId: space });
  await wait(300);
  LimaTabCleanup.moveRows(window, [inner], { parent: b.id, space, pinned: true });
  await wait(600);
  // Undo remakes folders, so find Recipes as it is now.
  const recipes = [...document.querySelectorAll("zen-folder")].find(node => node.label === a.label && node.isConnected);
  const label = recipes.querySelector(":scope > .tab-group-label-container");
  menu.openPopup(label, "after_start", 0, 0, true, false);
  await wait(500);
  const visibleIn = popup => [...popup.children].filter(node => !node.hidden && node.getBoundingClientRect().height > 0);
  const shown = visibleIn(menu).map(node => node.localName === "menuseparator" ? "|" : node.getAttribute("label"));
  const moveList = document.getElementById("lima-folder-move").menupopup;
  moveList.dispatchEvent(new Event("popupshowing"));
  const tree = node => node.localName === "menu" ? { [node.getAttribute("label")]: [...node.menupopup.children].filter(child => child.localName !== "menuseparator").map(tree) }
    : node.getAttribute("label");
  const moveTree = [...moveList.children].filter(node => node.localName !== "menuseparator").map(tree);
  const more = [...document.getElementById("lima-folder-more").menupopup.children].filter(node => !node.hidden && node.localName !== "menuseparator")
    .map(node => node.getAttribute("label"));
  menu.hidePopup();
  const nested = moveTree.find(entry => typeof entry === "object" && entry[b.label]);
  result.menu = JSON.stringify(shown) === JSON.stringify(["New Tab in Folder", "New Folder Inside", "|", "Rename", "Change Icon…", "Folder Color", "|",
    "Move to Folder", "Show as Shelf Section", "Make Temporary", "|", "Save to Notebook", "Copy Links", "Clean Up This Folder…", "Folder Rules…", "|", "Close Folder and Tabs", "More"]) &&
    ["Duplicate", "Merge Into", "Flatten", "Unload Tabs", "Archive"].every(item => more.includes(item)) &&
    !moveTree.includes(recipes.label) && JSON.stringify(nested?.[b.label]) === JSON.stringify([b.label, "Inner"]) || { shown, more, moveTree };
  // The tab menu's Move to Folder files a tab into a nested folder, with Undo.
  const loose = gBrowser.addTab("https://loose.example/", { createLazyBrowser: true, inBackground: true, lazyTabTitle: "Loose",
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  loose.setAttribute("zen-workspace-id", space);
  await wait(300);
  TabContextMenu.contextTab = loose;
  const tabMove = document.getElementById("lima-tabctx-move-list");
  tabMove.dispatchEvent(new Event("popupshowing"));
  const cooking = [...tabMove.children].find(node => node.localName === "menu" && node.getAttribute("label") === b.label);
  const innerItem = [...cooking?.menupopup.children ?? []].find(node => node.getAttribute("label") === "Inner");
  innerItem?.dispatchEvent(new Event("command"));
  await wait(700);
  result.tabMove = loose.group === inner && loose.pinned || { group: loose.group?.label, pinned: loose.pinned };
  inner.delete?.();
  await wait(300);

  // Transactions: a failure part way through a move or a Cleanup never
  // leaves things half done without an exact way back.
  {
    const { tabId } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
    const where = tab => JSON.stringify([tab.group?.id ?? null, tab.pinned, tab._tPos]);
    const movers = [add("https://tx.example/1", "T1"), add("https://tx.example/2", "T2"), add("https://tx.example/3", "T3"), add("https://tx.example/4", "T4")];
    const box = gZenFolders.createFolder([add("https://tx.example/box", "Box")], { label: "Box", workspaceId: space });
    await wait(600);
    const before = movers.map(where);
    // Move to Folder is all or nothing: the third move fails, the first two go back.
    LimaTabCleanup.failAfter(2);
    let moveError = null;
    try { await LimaTabCleanup.moveRows(window, movers, { parent: box.id, space, pinned: true }); } catch (error) { moveError = String(error.message); }
    await wait(500);
    result.moveAllOrNothing = (moveError?.startsWith("Nothing was moved") && JSON.stringify(movers.map(where)) === JSON.stringify(before)
      && movers.every(tab => tab.group !== box)) || { moveError, before, after: movers.map(where) };
    // Cleanup's changes: the second filing fails; the others are made, the
    // log says which failed, and Undo puts every tab back exactly.
    LimaTabCleanup.failAfter(1);
    const filed = await LimaTabCleanup.apply(window, movers.map(tab => ({ action: "file", tabId: tabId(tab), into: box.id })),
      { keep: () => false });
    await wait(500);
    const log = LimaTabCleanup.runLog(window, filed.id);
    const inBox = movers.filter(tab => tab.group === box).length;
    result.cleanupPartial = (filed.filed === 3 && filed.failed === 1 && inBox === 3 && log.length === 4
      && log.filter(entry => !entry.ok).length === 1 && log[1].error === "injected failure") || { filed, inBox, log };
    await LimaTabCleanup.undo(window, filed.id);
    await wait(700);
    result.cleanupUndoExact = JSON.stringify(movers.map(where)) === JSON.stringify(before) || { before, after: movers.map(where) };
    for (const tab of movers) gBrowser.removeTab(tab, { animate: false });
    box.delete?.();
    await wait(300);
  }

  // A failure says which action failed and what to do, with Retry; the raw
  // error stays out of the toast (it's in the log and Report Issue).
  {
    const { failed } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
    let retried = 0;
    failed(window, "Clear All", new TypeError("can't access property \"id\", tab is undefined"), () => { retried++; });
    await wait(400);
    const card = document.getElementById("lima-action-notice");
    const text = card?.querySelector(".lima-toast-copy")?.textContent ?? "";
    const retry = [...card?.querySelectorAll(".lima-toast-actions button") ?? []].find(button => button.textContent === "Retry");
    retry?.click();
    await wait(200);
    result.failure = (text === "Couldn't clear tabsSomething went wrong. Try again." && card?.dataset.tone === "bad" && retried === 1) || { text, retried };
  }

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
