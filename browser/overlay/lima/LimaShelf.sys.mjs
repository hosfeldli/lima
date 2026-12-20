/* The Shelf: Lima's name for Zen's Essentials, the tiles at the top of the
 * sidebar (ui/shelf.sys.mjs). Zen's Essentials work as they always do: Add
 * to Shelf and Remove from Shelf are Zen's own items, renamed, and tiles
 * drag to reorder as in Zen. Lima adds a way to organize them that needs no
 * new chrome:
 *
 *  - Rows. Right-click a tile → Arrange Shelf → Start a New Row Here, and
 *    that tile and the ones after it begin a new row, so a Shelf can hold a
 *    row for work and a row for home. Join the Row Above undoes it. The row
 *    start is kept with the tile (a session value), so it's there after a
 *    restart.
 *  - Sort by Name, Site or Recent Use, within each row, with Undo.
 *
 * Every Zen call goes through LimaZenAdapter. One item in the tab menu,
 * shown only on a Shelf tile, beside Zen's Remove from Shelf; the same
 * actions are in Lima Search ("sort shelf"). Private windows have Zen's
 * Essentials as they are. */

import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { SHELF, SORTS, sameOrder, sortedShelf } from "resource://lima/ui/shelf.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const ROW = "lima-shelf-row";
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;

function rowStart(tab) {
  try { return lazy.SessionStore.getCustomTabValue(tab, ROW) === "1"; } catch { return tab.hasAttribute(ROW); }
}

function setRowStart(tab, on) {
  try {
    if (on) lazy.SessionStore.setCustomTabValue(tab, ROW, "1");
    else lazy.SessionStore.deleteCustomTabValue(tab, ROW);
  } catch {}
  paintTile(tab);
}

/** The first tile never starts a row of its own (it's already first). */
function paintTile(tab) {
  if (!tab?.isConnected) return;
  const on = tab.hasAttribute("zen-essential") && rowStart(tab);
  tab.toggleAttribute(ROW, on);
}

function paintAll(win) {
  for (const tab of LimaZen.essentialTabs(win)) paintTile(tab);
}

/** Puts the tiles back in `order` (their ids) and row starts as `rows`. */
function arrange(win, order, rows = null) {
  const byId = new Map(LimaZen.essentialTabs(win).map(tab => [tab.id, tab]));
  const tabs = order.map(id => byId.get(id)).filter(Boolean);
  for (let index = tabs.length - 1; index >= 0; index--) {
    LimaZen.moveEssential(win, tabs[index], tabs[index + 1] ?? null);
  }
  if (rows) for (const tab of tabs) setRowStart(tab, rows.has(tab.id));
}

export const LimaShelf = {
  name: SHELF.name,

  /** The Shelf's tiles as plain records, in order. */
  tiles(win) {
    return LimaZen.essentialTabs(win).map((tab, index) => ({ id: tab.id, title: tab.label, url: lazy.tabURL(tab) ?? "",
      lastAccessed: tab.lastAccessed, rowStart: index > 0 && rowStart(tab) }));
  },

  /** Sorts the Shelf `by` "name", "site" or "recent", row by row, with Undo. */
  sort(win, by = "name") {
    const tiles = this.tiles(win);
    const before = tiles.map(tile => tile.id);
    const rows = new Set(tiles.filter(tile => tile.rowStart).map(tile => tile.id));
    const order = sortedShelf(tiles, by);
    if (sameOrder(before, order)) {
      lazy.showToast(win, { title: tiles.length > 1 ? "Already in order" : "Nothing to sort" });
      return false;
    }
    // Each row keeps its place: the first tile of each sorted row starts it.
    const starts = new Set();
    let at = 0;
    for (const tile of tiles) {
      if (tile.rowStart) starts.add(order[at]);
      at++;
    }
    arrange(win, order, starts);
    const label = SORTS.find(([key]) => key === by)?.[1]?.replace("Sort by ", "by ").toLowerCase() ?? "";
    lazy.showToast(win, { title: `${SHELF.name} sorted ${label}`, detail: `${tiles.length} tiles`, undo: () => arrange(win, before, rows) });
    return true;
  },

  /** Starts a new row at `tab` (or joins it to the row above), with Undo. */
  toggleRow(win, tab) {
    const tiles = LimaZen.essentialTabs(win);
    if (!tiles.includes(tab) || tiles[0] === tab) return false;
    const on = !rowStart(tab);
    setRowStart(tab, on);
    lazy.showToast(win, { title: on ? "New row on the Shelf" : "Row joined", undo: () => setRowStart(tab, !on) });
    return true;
  },

  rowStart,

  commands() {
    return SORTS.map(([by, title], index) => ({
      id: `shelf-sort-${by}`, title: `${title.replace("Sort", "Sort Shelf")}`, description: "Order the tiles at the top of the sidebar; each row keeps its own",
      icon: "list", group: "Tabs", order: 7.2 + index / 10, aliases: ["sort essentials", "arrange shelf", "organize shelf", "sort shelf"],
      available: ctx => LimaZen.essentialTabs(ctx?.win).length > 1,
      run: ctx => { this.sort(ctx.win, by); },
    }));
  },

  install(win) {
    const doc = win.document;
    if (win.limaShelf || !LimaZen.available(win)) return;
    win.limaShelf = true;
    const tabMenu = doc.getElementById("tabContextMenu");
    if (tabMenu && !doc.getElementById("lima-tabctx-shelf")) {
      const menu = doc.createXULElement("menu");
      menu.id = "lima-tabctx-shelf";
      menu.setAttribute("label", "Arrange Shelf");
      menu.setAttribute("image", MENU_ICON("list"));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const list = doc.createXULElement("menupopup");
      const row = doc.createXULElement("menuitem");
      row.id = "lima-tabctx-shelf-row";
      row.classList.add("lima-menuitem");
      list.append(row, doc.createXULElement("menuseparator"));
      for (const [by, title] of SORTS) {
        const item = doc.createXULElement("menuitem");
        item.id = `lima-tabctx-shelf-sort-${by}`;
        item.setAttribute("label", title);
        item.classList.add("lima-menuitem");
        item.addEventListener("command", () => this.sort(win, by));
        list.append(item);
      }
      menu.append(list);
      let target = null;
      row.addEventListener("command", () => { if (target) this.toggleRow(win, target); });
      const remove = doc.getElementById("context_zen-remove-essential");
      if (remove) remove.after(menu); else tabMenu.append(menu);
      tabMenu.addEventListener("popupshowing", event => {
        if (event.target !== tabMenu) return;
        target = win.TabContextMenu?.contextTab ?? null;
        const tiles = LimaZen.essentialTabs(win);
        menu.hidden = !target?.hasAttribute("zen-essential") || !tiles.includes(target) || !!target.multiselected && win.gBrowser.selectedTabs.length > 1;
        if (menu.hidden) return;
        row.setAttribute("label", rowStart(target) ? "Join the Row Above" : "Start a New Row Here");
        row.disabled = tiles[0] === target;
        for (const [by] of SORTS) doc.getElementById(`lima-tabctx-shelf-sort-${by}`).disabled = tiles.length < 2;
      });
    }
    const container = win.gBrowser.tabContainer;
    for (const type of ["SSTabRestored", "TabAddedToEssentials", "TabPinned", "TabUnpinned"]) container.addEventListener(type, event => paintTile(event.target));
    LimaZen.ready(win).then(() => paintAll(win), () => {});
  },
};
