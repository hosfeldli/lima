#!/usr/bin/env python3
"""Sections on the Shelf (LimaShelf, LimaShelfView) in a packaged Lima.

With real mouse events and Firefox's own drag session:
- a Shelf with no sections has none of this: no headers, no attributes and
  the grid exactly as Zen lays it out, and Zen's own drag still reorders it;
- while a tile is dragged a New Section place shows at the end; dropped
  there, the tile starts a section and its name is ready to type (Return
  keeps it, Escape doesn't); a double click on the header names it again;
- closing a section with the tile you're on inside keeps that tile in sight,
  shows small icons and a count, and leaves every tile a tab ⌃Tab reaches;
- a tile drags between sections, onto a header (a closed one opens while you
  hold over it), and in from the tabs below; a header drags to reorder;
- a tile dropped on a folder goes in it, from the menu too; a section turns
  into a folder and a folder (its folders flattened, after asking) into a
  section, keeping name and order; a container's folder isn't offered it;
- each of those has Undo; the header's menu sorts and removes a section;
- a section passes to the next tile when its first one closes;
- after a restart every section is back, and a Shelf saved by an earlier
  Lima (plain row starts) loads as sections with no name.

  python3 browser/tests/shelf_sections.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima

COMMON = r"""
const done = arguments[arguments.length - 1];
const { LimaShelf } = ChromeUtils.importESModule("resource://lima/LimaShelf.sys.mjs");
const { LimaZen } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const until = async (test, ms = 4000) => { for (let i = 0; i < ms / 50; i++) { if (test()) return true; await wait(50); } return !!test(); };
const COLORS = ["d9534f", "4a7fb5", "5b9a5f", "c98a2b", "8a63b0", "3a9a9a", "b5577f", "6b7280"];
let made = 0;
const page = (name, extra = {}) => {
  const tab = gBrowser.addTab(`https://${name.toLowerCase().replace(/ /g, "-")}.example/`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    inBackground: true, createLazyBrowser: true, lazyTabTitle: name, ...extra });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#${COLORS[made++ % COLORS.length]}"/><text x="8" y="12" font-size="11" font-family="Helvetica" font-weight="700" fill="#fff" text-anchor="middle">${name[0]}</text></svg>`;
  gBrowser.setIcon(tab, `data:image/svg+xml,${encodeURIComponent(svg)}`);
  gBrowser._setTabLabel(tab, name, { _zenChangeLabelFlag: true });
  return tab;
};
const nameOf = tab => { try { return new URL(SessionStore.getTabState(tab) ? JSON.parse(SessionStore.getTabState(tab)).entries.at(-1).url : "").hostname.split(".")[0]; } catch { return "?"; } };
const nodes = () => LimaZen.essentialTabs(window);
const byName = name => [...LimaZen.allTabs(window)].find(tab => !tab.closing && nameOf(tab) === name);
/** The Shelf in short: "alpha,bravo | Work: charlie | -Home: delta". */
const shelf = () => {
  const byId = new Map(nodes().map(tab => [tab.id, nameOf(tab)]));
  return LimaShelf.sections(window).map(section => `${section.headed ? `${section.closed ? "-" : ""}${section.name}: ` : ""}${section.tiles.map(id => byId.get(id) ?? "gone").join(",")}`).join(" | ");
};
/** What's on screen agrees with that: each header above its own tiles. */
const drawn = () => {
  const problems = [];
  const box = node => node.getBoundingClientRect();
  const all = nodes();
  if (LimaShelf.sections(window).flatMap(section => section.tiles).join() !== all.map(tab => tab.id).join()) problems.push("order");
  let floor = 0;
  for (const section of LimaShelf.sections(window)) {
    const tiles = section.tiles.map(id => document.getElementById(id));
    const shown = tiles.filter(tab => box(tab).height > 10);
    if (section.headed) {
      const head = document.querySelector(`.lima-shelf-head[data-key="${section.key}"]`);
      const top = head.limaTop + box(LimaZen.essentialsSection(window)).top;
      if (Math.abs(box(head).height - 24) > 1) problems.push(`header height ${box(head).height}`);
      if (top < floor - 1) problems.push(`${section.name} header at ${top}, over what ends at ${floor}`);
      floor = top + 24;
    }
    for (const tab of shown) if (box(tab).top < floor - 1) problems.push(`${nameOf(tab)} at ${box(tab).top}, under a header ending at ${floor}`);
    if (!section.closed && shown.length !== tiles.length) problems.push(`${section.name} hides a tile while open`);
    if (section.closed && shown.some(tab => !tab.selected)) problems.push(`${section.name} shows a tile while closed`);
    if (shown.length) floor = Math.max(...shown.map(tab => box(tab).bottom));
  }
  if (box(LimaZen.essentialsSection(window)).bottom < floor - 1) problems.push(`the Shelf ends at ${box(LimaZen.essentialsSection(window)).bottom}, before ${floor}`);
  return problems;
};
const head = name => {
  const section = LimaShelf.sections(window).find(item => item.headed && item.name === name);
  return section ? document.querySelector(`.lima-shelf-head[data-key="${section.key}"]`) : null;
};
const toggleOf = name => head(name)?.querySelector(".lima-shelf-toggle");
const mouse = (type, x, y, { buttons = 1, clickCount = 1, button = 0, session = false } = {}) => window.synthesizeMouseEvent(type, x, y, { button, buttons, clickCount },
  // Firefox gives its test drag session only to presses marked as made up.
  { toWindow: true, isDOMEventSynthesized: session });
const center = node => { const box = node.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; };
const click = async (node, count = 1) => {
  const [x, y] = center(node);
  mouse("mousemove", x, y, { buttons: 0 });
  for (let i = 1; i <= count; i++) { mouse("mousedown", x, y, { clickCount: i }); mouse("mouseup", x, y, { buttons: 0, clickCount: i }); }
  await wait(250);
};
const key = async (name, text = "") => {
  const input = document.activeElement;
  for (const letter of text) window.windowUtils.dispatchDOMEventViaPresShellForTesting(input, new KeyboardEvent("keydown", { key: letter, bubbles: true }));
  if (text) input.value = text;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  await wait(200);
};
const toasts = () => [...document.querySelectorAll("#lima-toasts .lima-toast")].filter(node => !node.limaLeaving);
const undo = async words => {
  const toast = toasts().findLast(node => node.textContent.includes(words));
  toast?.querySelector(".lima-toast-undo")?.click();
  await wait(700);
  return !!toast;
};
const hush = async () => { for (const node of document.querySelectorAll("#lima-toasts .lima-toast")) node.remove(); await wait(50); };

/** Firefox's own drag, from a real press and move on `from`, over each stop
 * and dropped on the last. A stop is an element, [x, y] or a function that
 * gives one (asked when the drag gets there); `hold` waits over a stop. */
const drags = Cc["@mozilla.org/widget/dragservice;1"].getService(Ci.nsIDragService);
async function drag(from, stops, { hold = 0, during = null } = {}) {
  const tab = from;
  tab.scrollIntoView({ block: "nearest" });
  const [x, y] = center(tab);
  drags.startDragSessionForTests(window, Ci.nsIDragService.DRAGDROP_ACTION_MOVE | Ci.nsIDragService.DRAGDROP_ACTION_COPY);
  mouse("mousedown", x, y, { session: true });
  mouse("mousemove", x + 14, y + 6, { session: true });
  await wait(50);
  const session = drags.getCurrentSession(window);
  if (!session?.dataTransfer?.mozItemCount) { mouse("mouseup", x, y, { buttons: 0 }); session?.endDragSession(true); throw new Error(`No drag began on ${nameOf(tab)}`); }
  const send = (type, target, px, py) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, dataTransfer: session.dataTransfer,
      clientX: px, clientY: py, screenX: window.mozInnerScreenX + px, screenY: window.mozInnerScreenY + py });
    if (type === "dragover") session.dragAction = Ci.nsIDragService.DRAGDROP_ACTION_MOVE;
    target.dispatchEvent(event);
    return event;
  };
  let at = [x, y];
  let seen = null;
  const over = (px, py) => { const target = document.elementFromPoint(px, py) ?? document.documentElement; send("dragover", target, px, py); return target; };
  over(...at);
  await wait(60);
  for (const stop of stops) {
    // Asked again on the way, as the sidebar makes room while it moves.
    const where = () => { const place = typeof stop === "function" ? stop() : stop; return Array.isArray(place) ? place : center(place); };
    const start = at;
    for (let step = 1; step <= 8; step++) {
      const to = where();
      at = [start[0] + (to[0] - start[0]) * step / 8, start[1] + (to[1] - start[1]) * step / 8];
      over(...at);
      await wait(40);
    }
    at = where();
    if (hold) { for (let spent = 0; spent < hold; spent += 100) { over(...at); await wait(100); } }
  }
  if (during) seen = await during(at);
  if (during?.stay) return seen;
  const target = over(...at);
  send("drop", target, ...at);
  await wait(20);
  if (tab.isConnected) send("dragend", tab, ...at);
  mouse("mouseup", ...at, { buttons: 0 });
  drags.getCurrentSession(window)?.endDragSession(true);
  await wait(500);
  return seen;
}
const left = tab => { const box = tab.getBoundingClientRect(); return [box.left + 5, box.top + box.height / 2]; };
const right = tab => { const box = tab.getBoundingClientRect(); return [box.right - 4, box.top + box.height / 2]; };
async function closeSearch() {
  const input = document.getElementById("lima-search-input");
  if (input?.checkVisibility?.()) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(400);
}
const run = task => LimaZen.ready(window).then(task).then(done, error => done({ error: String(error), stack: error.stack, shelf: shelf() }));
"""

PLAIN = COMMON + r"""
run(async () => {
  await wait(1500);
  await closeSearch();
  const out = {};
  const tiles = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map(name => page(name));
  gZenPinnedTabManager.addToEssentials(tiles);
  gZenFolders.createFolder([page("Golf"), page("Hotel")], { label: "Trip", workspaceId: LimaZen.activeSpaceId(window) });
  page("India"); page("Juliet");
  await wait(700);
  const grid = LimaZen.essentialsSection(window);
  const style = getComputedStyle(grid);
  const marks = () => [...grid.children].flatMap(node => [...node.attributes].map(item => item.name)).filter(name => name.startsWith("lima-shelf"));
  out.plain = { shelf: shelf(), layer: !!document.getElementById("lima-shelf-heads"), marks: marks(), align: style.alignItems, foot: style.paddingBlockEnd,
    margins: [...new Set(tiles.map(tab => getComputedStyle(tab).marginTop))], own: tiles.filter(tab => tab.style.getPropertyValue("--lima-shelf-above")).length };
  // Zen's own drag along the Shelf still reorders it, and leaves nothing behind.
  await drag(byName("alpha"), [right(byName("charlie"))]);
  out.zenDrag = { shelf: shelf(), layer: !!document.querySelector("#lima-shelf-heads .lima-shelf-new:not([hidden])"), marks: marks(), drag: grid.hasAttribute("lima-shelf-drag") };
  await hush();
  return out;
});
"""

SECTIONS = COMMON + r"""
run(async () => {
  const out = {};
  const grid = LimaZen.essentialsSection(window);
  gBrowser.moveTabBefore(byName("alpha"), nodes()[0]);
  await wait(200);
  out.start = shelf();
  // Dragging a tile shows the New Section place; dropped there, it asks for a name.
  const slot = () => document.querySelector(".lima-shelf-new");
  const look = async () => ({ slot: !slot().hidden, over: slot().hasAttribute("data-over"), text: slot().textContent,
    below: slot().getBoundingClientRect().top >= Math.max(...nodes().map(tab => tab.getBoundingClientRect().bottom)) - 1,
    inside: slot().getBoundingClientRect().bottom <= grid.getBoundingClientRect().bottom + 1 });
  out.slot = await drag(byName("echo"), [slot], { during: look });
  out.made = { shelf: shelf(), typing: document.activeElement?.className, gone: slot().hidden };
  await key("Enter", "Work");
  out.named = { shelf: shelf(), drawn: drawn(), label: toggleOf("Work")?.getAttribute("aria-label"), expanded: toggleOf("Work")?.getAttribute("aria-expanded"),
    focus: document.activeElement === toggleOf("Work"), button: toggleOf("Work")?.localName };
  // One Undo takes back the section and its name together.
  await undo("New section");
  out.undoMade = { shelf: shelf(), heads: document.querySelectorAll(".lima-shelf-head").length };
  await drag(byName("echo"), [slot]);
  await key("Enter", "Work");
  // Between sections, before and after a tile, and onto a header.
  await drag(byName("foxtrot") , [() => left(byName("echo"))]);
  out.between = { shelf: shelf(), drawn: drawn() };
  await drag(byName("delta"), [() => toggleOf("Work")]);
  out.onHeader = shelf();
  await undo("Moved to Work");
  out.undoMove = shelf();
  await drag(byName("delta"), [() => toggleOf("Work")]);
  await hush();
  // A second section, whose name Escape leaves alone.
  await drag(byName("charlie"), [slot]);
  await key("Escape", "Nope");
  out.escaped = shelf();
  await click(document.querySelector(".lima-shelf-head[data-unnamed] .lima-shelf-toggle"), 2);
  const typing = document.activeElement?.classList.contains("lima-shelf-input");
  await key("Enter", "Home");
  out.doubleClick = { typing, shelf: shelf() };
  await hush();
  // Closing with the tile you're on inside.
  gBrowser.selectedTab = byName("delta");
  await wait(400);
  await click(toggleOf("Work"));
  const hidden = ["foxtrot", "echo"].map(byName);
  out.closed = { shelf: shelf(), drawn: drawn(), expanded: toggleOf("Work").getAttribute("aria-expanded"), icons: head("Work").querySelectorAll(".lima-shelf-icons > span").length,
    count: head("Work").querySelector(".lima-shelf-count").textContent, selected: byName("delta").getBoundingClientRect().height,
    hidden: hidden.map(tab => tab.getBoundingClientRect().height), listed: hidden.every(tab => gBrowser.visibleTabs.includes(tab)), display: hidden.map(tab => getComputedStyle(tab).display) };
  // Another tab: the section is one line; back on a tile in it, that tile shows.
  gBrowser.selectedTab = byName("india");
  await wait(400);
  out.away = { drawn: drawn(), delta: byName("delta").getBoundingClientRect().height };
  gBrowser.selectedTab = byName("echo");
  await wait(400);
  out.back = { drawn: drawn(), echo: byName("echo").getBoundingClientRect().height };
  gBrowser.selectedTab = byName("india");
  await wait(300);
  // Held over a closed header, the section opens.
  out.held = await drag(byName("alpha"), [() => toggleOf("Work"), () => right(byName("echo"))], { hold: 900, during: async () => toggleOf("Work").getAttribute("aria-expanded") });
  out.heldDrop = { shelf: shelf(), drawn: drawn() };
  await hush();
  return out;
});
"""

ORGANIZE = COMMON + r"""
run(async () => {
  const out = {};
  out.start = shelf();
  // A header dragged above another moves its whole section, and the click after it doesn't close it.
  const [x, y] = center(toggleOf("Home"));
  const [, top] = center(toggleOf("Work"));
  mouse("mousemove", x, y, { buttons: 0 });
  mouse("mousedown", x, y);
  for (let i = 1; i <= 8; i++) { mouse("mousemove", x, y + (top - 8 - y) * i / 8); await wait(20); }
  out.headerLine = !document.querySelector(".lima-shelf-line").hidden;
  mouse("mouseup", x, top - 8, { buttons: 0 });
  await wait(400);
  out.reordered = { shelf: shelf(), drawn: drawn() };
  await undo("Home moved");
  out.undoReorder = shelf();
  // The keyboard: ⌥↑ moves it, ← closes and → opens.
  toggleOf("Home").focus();
  await key("ArrowLeft");
  const closed = shelf();
  await key("ArrowRight");
  out.keys = { closed, open: shelf() };
  // The header's menu.
  const menu = document.getElementById("lima-shelf-menu");
  const openMenu = async name => {
    const [mx, my] = center(toggleOf(name));
    const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
    window.synthesizeMouseEvent("contextmenu", mx, my, { button: 2, buttons: 0, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
    await Promise.race([shown, wait(2000)]);
    return menu.state === "open";
  };
  const opened = await openMenu("Work");
  out.menu = { opened, items: [...menu.children].filter(node => node.localName !== "menuseparator").map(node => node.label) };
  menu.hidePopup();
  await wait(200);
  await openMenu("Work");
  document.getElementById("lima-shelf-sort-site").doCommand();
  menu.hidePopup();
  await wait(300);
  out.sorted = shelf();
  await undo("Work sorted");
  out.undoSort = shelf();
  await openMenu("Work");
  document.getElementById("lima-shelf-remove").doCommand();
  menu.hidePopup();
  await wait(300);
  out.removed = { shelf: shelf(), drawn: drawn() };
  await undo("Work removed");
  out.undoRemove = shelf();
  // A section into a folder, and back.
  await openMenu("Work");
  document.getElementById("lima-shelf-folder").doCommand();
  menu.hidePopup();
  await wait(700);
  const folderOf = label => [...document.querySelectorAll("zen-folder")].find(node => node.label === label);
  const inside = folder => folder?.tabs.filter(tab => !tab.hasAttribute("zen-empty-tab")).map(nameOf).join(",") ?? null;
  out.toFolder = { shelf: shelf(), folder: inside(folderOf("Work")), values: folderOf("Work")?.tabs.map(tab => SessionStore.getCustomTabValue(tab, "lima-shelf-row")).join("") };
  await undo("Work is a folder");
  await wait(600);
  out.undoToFolder = { shelf: shelf(), folder: inside(folderOf("Work")) };
  // A folder with a folder inside becomes a section, after asking.
  const { putAt } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  const { setFolderColor } = ChromeUtils.importESModule("resource://lima/LimaFolderIcons.sys.mjs");
  const space = LimaZen.activeSpaceId(window);
  const trip = folderOf("Trip");
  const inner = gZenFolders.createFolder([page("Kilo")], { label: "Hotels", workspaceId: space });
  await wait(300);
  putAt(window, inner, { parent: trip.id, space, pinned: true, before: [], after: [] });
  setFolderColor(trip, "turquoise");
  await wait(400);
  const actions = document.getElementById("zenFolderActions");
  const folderMenu = async folder => {
    const label = folder.labelElement;
    const shown = new Promise(resolve => actions.addEventListener("popupshown", resolve, { once: true }));
    actions.openPopupAtScreen(window.screenX + 100, window.screenY + 200, true, Object.assign(new MouseEvent("contextmenu", { button: 2 })));
    await Promise.race([shown, wait(1500)]);
    void label;
  };
  void folderMenu;
  const offered = folder => {
    Object.defineProperty(actions, "triggerNode", { configurable: true, get: () => folder.labelElement });
    actions.dispatchEvent(new Event("popupshowing"));
    const item = document.getElementById("lima-folder-shelf");
    return { hidden: item.hidden, item };
  };
  const offer = offered(trip);
  offer.item.doCommand();
  await wait(400);
  const asked = toasts().at(-1)?.textContent ?? "";
  out.asked = { hidden: offer.hidden, asked, waiting: shelf() };
  [...toasts().at(-1).querySelectorAll("button")].find(node => node.textContent === "Show as Section").click();
  await until(() => !folderOf("Trip"), 5000);
  await wait(400);
  out.toSection = { shelf: shelf(), drawn: drawn(), folders: [...document.querySelectorAll("zen-folder")].map(node => node.label) };
  await undo("Trip is on the Shelf");
  await wait(800);
  const again = folderOf("Trip");
  out.undoToSection = { shelf: shelf(), folder: inside(again), nested: again?.querySelector("zen-folder")?.label, hotel: inside(folderOf("Hotels")), color: again?.getAttribute("lima-color") };
  // A container's folder keeps its tabs: it isn't offered this, nor is a folder around it.
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const box = LimaContainers.create(window, { label: "Client", rename: false, tabs: [page("Lima")] });
  await wait(800);
  out.container = { hidden: offered(box).hidden, plain: offered(again).hidden, refused: LimaShelf.canShowAsSection(box) };
  out.containerRefused = await LimaShelf.showAsSection(window, box);
  delete actions.triggerNode;
  // A tile onto a folder's row, and by the menu.
  await hush();
  gBrowser.tabContainer.arrowScrollbox?.scrollTo?.({ top: 0 });
  await drag(byName("bravo"), [() => folderOf("Trip").labelElement]);
  out.tileToFolder = { shelf: shelf(), folder: inside(folderOf("Trip")) };
  await undo("Moved to Trip");
  out.undoTile = { shelf: shelf(), folder: inside(folderOf("Trip")) };
  const target = byName("bravo");
  TabContextMenu.contextTab = target;
  const tabMenu = document.getElementById("tabContextMenu");
  const trigger = new MouseEvent("contextmenu", { button: 2 });
  target.dispatchEvent(trigger);
  const menuShown = new Promise(resolve => tabMenu.addEventListener("popupshown", resolve, { once: true }));
  tabMenu.openPopupAtScreen(window.screenX + 100, window.screenY + 100, true, trigger);
  await Promise.race([menuShown, wait(2000)]);
  const move = document.getElementById("lima-tabctx-move");
  const sections = document.getElementById("lima-tabctx-shelf");
  const list = document.getElementById("lima-tabctx-move-list");
  list.dispatchEvent(new Event("popupshowing"));
  const labels = popup => [...popup.querySelectorAll("menuitem")].map(node => node.getAttribute("label"));
  out.tileMenu = { move: move.hidden, shelf: sections.hidden, sections: labels(sections), folders: labels(list) };
  const choice = [...list.querySelectorAll(".lima-folder-tree-item")].find(node => node.getAttribute("label") === "Trip");
  (choice?.localName === "menu" ? choice.querySelector("menuitem") : choice)?.doCommand();
  tabMenu.hidePopup();
  await wait(600);
  out.byMenu = { shelf: shelf(), folder: inside(folderOf("Trip")) };
  await undo("Moved to Trip");
  // A tab from below, dropped in a section.
  await hush();
  await drag(byName("juliet"), [() => left(byName("charlie"))]);
  out.fromBelow = { shelf: shelf(), drawn: drawn() };
  await undo("Moved to Home");
  out.undoFromBelow = { shelf: shelf(), pinned: byName("juliet").pinned };
  // Out of the Shelf by Zen's own drag, to the tabs below.
  await drag(byName("charlie"), [() => byName("juliet")]);
  out.dragOut = { shelf: shelf(), essential: byName("charlie").hasAttribute("zen-essential") };
  await hush();
  return out;
});
"""

BEFORE_RESTART = COMMON + r"""
run(async () => {
  const out = {};
  const charlie = byName("charlie");
  LimaShelf.newSection(window, [charlie]);
  await wait(200);
  await key("Enter", "Home");
  LimaShelf.setClosed(window, LimaShelf.sections(window).at(-1).key, true);
  out.before = shelf();
  // The first tile of a section closes: the next one has it, and keeps it when reopened.
  const first = document.getElementById(LimaShelf.sections(window).find(section => section.name === "Work").tiles[0]);
  const name = nameOf(first);
  gBrowser.removeTab(first, { animate: false });
  await wait(500);
  out.handed = { shelf: shelf(), drawn: drawn(), name };
  SessionStore.undoCloseTab(window, 0);
  await wait(1200);
  out.reopened = { shelf: shelf(), drawn: drawn() };
  await hush();
  const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
  await TabStateFlusher.flushWindow(window);
  Services.prefs.setIntPref("browser.startup.page", 3);
  return out;
});
"""

AFTER_RESTART = COMMON + r"""
run(async () => {
  await until(() => LimaShelf.hasSections(window), 15000);
  await wait(1500);
  await closeSearch();
  const out = { shelf: shelf(), drawn: drawn() };
  // As an earlier Lima saved it: a plain "1" on each tile that starts a row.
  const tiles = nodes();
  tiles.forEach((tab, index) => { if ([0, 2, 4].includes(index)) SessionStore.setCustomTabValue(tab, "lima-shelf-row", "1"); else SessionStore.deleteCustomTabValue(tab, "lima-shelf-row"); });
  out.names = tiles.map(nameOf);
  return out;
});
"""

LEGACY = COMMON + r"""
run(async () => {
  await until(() => LimaShelf.hasSections(window), 15000);
  await wait(1500);
  await closeSearch();
  const out = { shelf: shelf(), drawn: drawn(), names: nodes().map(nameOf), labels: [...document.querySelectorAll(".lima-shelf-toggle")].map(node => node.getAttribute("aria-label")) };
  // Every section gone, the Shelf is as it was before there were any.
  for (const section of LimaShelf.sections(window).filter(item => item.headed)) LimaShelf.removeSection(window, section.key);
  await wait(300);
  const grid = LimaZen.essentialsSection(window);
  out.plain = { shelf: shelf(), heads: document.querySelectorAll(".lima-shelf-head").length, sections: grid.hasAttribute("lima-shelf-sections"), foot: getComputedStyle(grid).paddingBlockEnd,
    kept: nodes().filter(tab => SessionStore.getCustomTabValue(tab, "lima-shelf-row")).length };
  // Private windows keep Zen's Essentials alone.
  const secret = window.OpenBrowserWindow({ private: true });
  await until(() => secret.gBrowserInit?.delayedStartupFinished, 15000);
  await wait(1000);
  out.privateWindow = LimaShelf.sections(secret).length === 0 && !secret.document.getElementById("lima-shelf-menu");
  secret.close();
  return out;
});
"""

SHOTS = COMMON + r"""
run(async () => {
  const { step, theme } = arguments[0];
  await closeSearch();
  Services.prefs.setStringPref("lima.theme", theme);
  Services.prefs.setIntPref("ui.systemUsesDarkTheme", theme === "dark" ? 1 : 0);
  await hush();
  if (step === "drag") {
    const stay = Object.assign(async () => true, { stay: true });
    await drag(byName("bravo"), [() => document.querySelector(".lima-shelf-new")], { during: stay });
  }
  await wait(900);
  return true;
});
"""


def check(problems, value, expected, what):
    if value != expected:
        problems.append(f"{what}: expected {expected!r}, got {value!r}")


def shot(lima, folder, name):
    if not folder:
        return
    folder.mkdir(parents=True, exist_ok=True)
    png = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    (folder / f"{name}.png").write_bytes(base64.b64decode(png))


def step(lima, script, args=None):
    result = lima.run_args(script, args) if args is not None else lima.run(script)
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"Shelf sections: {json.dumps(result, indent=2)}")
    return result


def main(app, shots):
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-shelf-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = step(lima, PLAIN)
            plain = result["plain"]
            check(problems, plain, {"shelf": "alpha,bravo,charlie,delta,echo,foxtrot", "layer": False, "marks": [], "align": "normal", "foot": "0px", "margins": ["0px"], "own": 0},
                  "a Shelf with no sections is Zen's own")
            check(problems, result["zenDrag"], {"shelf": "bravo,charlie,alpha,delta,echo,foxtrot", "layer": False, "marks": [], "drag": False}, "Zen's drag reorders a plain Shelf")

            result = step(lima, SECTIONS)
            check(problems, result["start"], "alpha,bravo,charlie,delta,echo,foxtrot", "the tiles before any section")
            check(problems, result["slot"], {"slot": True, "over": True, "text": "New section", "below": True, "inside": True}, "the New Section place shows under the tiles")
            check(problems, result["made"], {"shelf": "alpha,bravo,charlie,delta,foxtrot | : echo", "typing": "lima-shelf-input", "gone": True}, "a drop there starts a section and asks its name")
            check(problems, result["named"], {"shelf": "alpha,bravo,charlie,delta,foxtrot | Work: echo", "drawn": [], "label": "Work, 1 tile", "expanded": "true", "focus": True, "button": "button"},
                  "Return names it, on a real button")
            check(problems, result["undoMade"], {"shelf": "alpha,bravo,charlie,delta,echo,foxtrot", "heads": 0}, "Undo takes a new section back")
            check(problems, result["between"], {"shelf": "alpha,bravo,charlie,delta | Work: foxtrot,echo", "drawn": []}, "a tile drags into a section, before a tile")
            check(problems, result["onHeader"], "alpha,bravo,charlie | Work: foxtrot,echo,delta", "a tile dropped on a header goes in at the end")
            check(problems, result["undoMove"], "alpha,bravo,charlie,delta | Work: foxtrot,echo", "Undo puts the tile back")
            check(problems, result["escaped"], "alpha,bravo | Work: foxtrot,echo,delta | : charlie", "Escape leaves a section without a name")
            check(problems, result["doubleClick"], {"typing": True, "shelf": "alpha,bravo | Work: foxtrot,echo,delta | Home: charlie"}, "a double click names a section, still open")
            closed = result["closed"]
            check(problems, {**closed, "selected": closed["selected"] > 30, "display": "none" in closed["display"]},
                  {"shelf": "alpha,bravo | -Work: foxtrot,echo,delta | Home: charlie", "drawn": [], "expanded": "false", "icons": 3, "count": "3", "selected": True, "hidden": [0, 0], "listed": True, "display": False},
                  "a closed section keeps the tile you're on in sight and its others as tabs")
            check(problems, result["away"], {"drawn": [], "delta": 0}, "from another tab the closed section is one line")
            check(problems, {**result["back"], "echo": result["back"]["echo"] > 30}, {"drawn": [], "echo": True}, "back on a tile in it, that tile shows")
            check(problems, result["held"], "true", "a closed section opens while a tile is held over it")
            check(problems, result["heldDrop"], {"shelf": "bravo | Work: foxtrot,echo,alpha,delta | Home: charlie", "drawn": []}, "and takes the tile where it's dropped")

            result = step(lima, ORGANIZE)
            work, home = "Work: foxtrot,echo,alpha,delta", "Home: charlie"
            check(problems, result["headerLine"], True, "a line shows where a dragged section will go")
            check(problems, result["reordered"], {"shelf": f"bravo | {home} | {work}", "drawn": []}, "a header drags its whole section, staying open")
            check(problems, result["undoReorder"], f"bravo | {work} | {home}", "Undo moves the section back")
            check(problems, result["keys"], {"closed": f"bravo | {work} | -{home}", "open": f"bravo | {work} | {home}"}, "← closes a section and → opens it")
            check(problems, result["menu"], {"opened": True, "items": ["Rename", "Sort", "Turn into Folder", "Remove Section"]}, "the header's menu")
            check(problems, result["sorted"], f"bravo | Work: alpha,delta,echo,foxtrot | {home}", "Sort orders one section")
            check(problems, result["undoSort"], f"bravo | {work} | {home}", "Undo unsorts it")
            check(problems, result["removed"], {"shelf": f"bravo,foxtrot,echo,alpha,delta | {home}", "drawn": []}, "Remove Section keeps its tiles")
            check(problems, result["undoRemove"], f"bravo | {work} | {home}", "Undo brings the section back")
            check(problems, result["toFolder"], {"shelf": f"bravo | {home}", "folder": "foxtrot,echo,alpha,delta", "values": ""}, "a section turns into a folder, in order")
            check(problems, result["undoToFolder"], {"shelf": f"bravo | {work} | {home}", "folder": None}, "Undo makes the folder a section again")
            asked = result["asked"]
            check(problems, {"hidden": asked["hidden"], "asked": "flattened" in asked["asked"] and "3 tabs" in asked["asked"], "waiting": asked["waiting"]},
                  {"hidden": False, "asked": True, "waiting": f"bravo | {work} | {home}"}, f"a folder with folders inside is only shown as a section after asking ({asked['asked']})")
            check(problems, result["toSection"], {"shelf": f"bravo | {work} | {home} | Trip: golf,hotel,kilo", "drawn": [], "folders": []}, "a folder becomes a section with its name and order")
            check(problems, result["undoToSection"], {"shelf": f"bravo | {work} | {home}", "folder": "golf,hotel,kilo", "nested": "Hotels", "hotel": "kilo", "color": "turquoise"}, "Undo makes the folders again, one in the other")
            check(problems, result["container"], {"hidden": True, "plain": False, "refused": False}, "a container's folder isn't offered Show as Shelf Section")
            check(problems, result["containerRefused"], None, "nor does asking directly do it")
            check(problems, result["tileToFolder"], {"shelf": f"{work} | {home}", "folder": "golf,hotel,kilo,bravo"}, "a tile dropped on a folder goes in it")
            check(problems, result["undoTile"], {"shelf": f"bravo | {work} | {home}", "folder": "golf,hotel,kilo"}, "Undo puts it back on the Shelf")
            menu = result["tileMenu"]
            check(problems, {"move": menu["move"], "shelf": menu["shelf"], "sections": menu["sections"]},
                  {"move": False, "shelf": False, "sections": ["Top of the Shelf (current)", "Work", "Home", "New Section…"]}, "a tile's menu has Move to Section and Move to Folder")
            if "Client" in menu["folders"] or "Trip" not in menu["folders"]:
                problems.append(f"Move to Folder on a tile lists your folders, not containers: {menu['folders']}")
            check(problems, result["byMenu"], {"shelf": f"{work} | {home}", "folder": "golf,hotel,kilo,bravo"}, "Move to Folder puts a tile in the folder")
            check(problems, result["fromBelow"], {"shelf": f"bravo | {work} | Home: juliet,charlie", "drawn": []}, "a tab from below drops into a section")
            check(problems, result["undoFromBelow"], {"shelf": f"bravo | {work} | {home}", "pinned": False}, "Undo makes it a temporary tab again")
            check(problems, result["dragOut"], {"shelf": f"bravo | {work}", "essential": False}, "Zen's drag takes a tile off the Shelf")

            if shots:
                for theme in ("light", "dark"):
                    step(lima, SHOTS, {"step": "still", "theme": theme})
                    shot(lima, shots, f"sections-{theme}")
            result = step(lima, BEFORE_RESTART)
            before = f"bravo | {work} | -{home}"
            check(problems, result["before"], before, "the Shelf before a restart")
            check(problems, result["handed"], {"shelf": f"bravo | Work: echo,alpha,delta | -{home}", "drawn": [], "name": "foxtrot"}, "a section passes to its next tile")
            check(problems, result["reopened"], {"shelf": before, "drawn": []}, "a reopened tile takes its section over again")
            lima.quit()

            lima.start()
            result = step(lima, AFTER_RESTART)
            check(problems, {"shelf": result["shelf"], "drawn": result["drawn"]}, {"shelf": before, "drawn": []}, "every section is back after a restart")
            names = result["names"]
            lima.quit()

            lima.start()
            result = step(lima, LEGACY)
            rows = [names[:2], names[2:4], names[4:]]
            check(problems, result["shelf"], " | ".join([",".join(rows[0]), *(f": {','.join(row)}" for row in rows[1:])]), "an earlier Lima's rows load as sections with no name")
            check(problems, result["names"], names, "with every tile")
            check(problems, result["drawn"], [], "drawn in place")
            check(problems, result["labels"], ["Section 1, 2 tiles", "Section 2, 2 tiles"], "and named by their place for VoiceOver")
            check(problems, result["plain"], {"shelf": ",".join(names), "heads": 0, "sections": False, "foot": "0px", "kept": 0}, "with every section removed, the Shelf is plain again")
            check(problems, result["privateWindow"], True, "a private window has no sections")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if problems:
        raise SystemExit("Shelf sections failed:\n- " + "\n- ".join(problems))
    print("Shelf sections: naming, closing, dragging, folders both ways, undo, restart and earlier rows all work")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None)
