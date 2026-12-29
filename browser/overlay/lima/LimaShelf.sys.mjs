/* The Shelf: Lima's name for Zen's Essentials, the tiles at the top of the
 * sidebar (ui/shelf.sys.mjs). Zen's Essentials work as they always do: Add
 * to Shelf and Remove from Shelf are Zen's own items, renamed, and on a
 * Shelf without sections tiles drag as in Zen. Lima adds:
 *
 *  - Sections: a run of tiles under a slim header with a name, open or
 *    closed (LimaShelfView draws the headers and does the dragging). A
 *    section lives on its first tile, as a session value that passes to the
 *    next tile when that one is moved, closed or taken off, so it's there
 *    after a restart for as long as any of its tiles are. (Lima 6's plain
 *    rows load as sections without a name.)
 *  - Folders both ways: a section can become a folder and a folder a
 *    section, and a tile can go into a folder. Never a container's folder:
 *    its tabs stay in it.
 *  - Sort by Name, Site or Recent Use, within each section.
 *
 * Each has Undo in its toast, and is in Lima Search. Every Zen call goes
 * through LimaZenAdapter. The sections in memory are what's shown; when the
 * tiles change some other way (Zen's drag, a tab closed or brought back),
 * `reconcileShelf` works out where each one belongs. Zen mirrors the Shelf
 * in every window, and so are its sections. Private windows have Zen's
 * Essentials as they are. */

import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { SHELF, SORTS, changeSection, cleanName, copyShelf, hasSections, layOut, makeSection, moveSection, moveTiles, orderOf, parseStart, readShelf, reconcileShelf, rejoin, removeSection,
  restoreShelf, sameOrder, sectionLabel, sectionOf, shelfRoom, sortedShelf, startsOf } from "resource://lima/ui/shelf.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaShelfView: "resource://lima/LimaShelfView.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  allowsFolderRules: "resource://lima/LimaFolderRules.sys.mjs",
  ask: "resource://lima/LimaToast.sys.mjs",
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});
ChromeUtils.defineLazyGetter(lazy, "rows", () => ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs"));

/** The session value a section's first tile keeps, and the attribute on the
 * tile that begins a line of the grid. */
const START = "lima-shelf-row";
const HIDDEN = "lima-shelf-hidden";
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const plural = (count, noun = "tab") => `${count} ${noun}${count === 1 ? "" : "s"}`;
const log = message => Services.console.logStringMessage(`[lima] shelf: ${message}`);

/** Each window's Shelf: { shelf, settled, wanted, observer, watching, view }. */
const states = new WeakMap();

const isTab = node => node?.localName === "tab";
/** The tab that stands for a tile: itself, or a split view's first. */
const lead = node => (isTab(node) ? node : node.tabs?.[0] ?? null);
const tabsIn = node => (isTab(node) ? [node] : [...node.tabs ?? []]);
const idOf = (win, node) => (isTab(node) ? LimaZen.tabSyncId(win, node) : node.id);
const inCall = tab => { try { return !!lazy.callProtection(tab); } catch { return false; } };

function savedStart(node) {
  try { return lazy.SessionStore.getCustomTabValue(lead(node), START); } catch { return ""; }
}

function saveStart(tab, value) {
  try {
    if (value) lazy.SessionStore.setCustomTabValue(tab, START, value);
    else lazy.SessionStore.deleteCustomTabValue(tab, START);
  } catch (error) { log(`save: ${error}`); }
}

/** The tiles now: [id, element], in order. */
const tilesOf = win => LimaZen.essentialNodes(win).map(node => [idOf(win, node), node]).filter(([id]) => id);

/** Every first tile keeps its section, and no other tile keeps one. */
function save(win) {
  const starts = startsOf(states.get(win).shelf);
  for (const [id, node] of tilesOf(win)) {
    for (const tab of tabsIn(node)) {
      const want = tab === lead(node) ? starts.get(id) ?? "" : "";
      if (savedStart(tab) !== want) saveStart(tab, want);
    }
  }
}

/** Works out the sections again if the tiles aren't the ones they had. */
function refresh(win, moved = new Set()) {
  const state = states.get(win);
  if (!state || win.closed) return;
  watch(win);
  const tiles = tilesOf(win);
  const order = tiles.map(([id]) => id);
  if (!state.settled) state.shelf = readShelf(tiles.map(([id, node]) => [id, savedStart(node)]));
  else {
    const before = orderOf(state.shelf);
    if (!sameOrder(before, order)) {
      const had = new Set(before);
      const starts = new Map(tiles.filter(([id]) => !had.has(id)).map(([id, node]) => [id, parseStart(savedStart(node))]));
      state.shelf = reconcileShelf(state.shelf, order, { moved, starts });
      // Once Firefox has finished bringing the tab back.
      if (rejoin(state.shelf, starts) !== state.shelf) win.setTimeout(() => {
        if (win.closed || !states.has(win)) return;
        const home = rejoin(state.shelf, starts);
        if (home !== state.shelf) commit(win, home);
      }, 0);
      const here = new Set(order);
      for (const id of before) {
        const gone = here.has(id) ? null : win.document.getElementById(id);
        if (isTab(gone) && !gone.closing && !gone.hasAttribute("zen-essential")) saveStart(gone, "");
      }
      save(win);
    }
    // What another window's Shelf became, once Zen has moved the tiles here too.
    if (state.wanted && sameOrder(orderOf(state.wanted), order)) {
      state.shelf = state.wanted;
      state.wanted = null;
      save(win);
    }
  }
  paint(win);
}

/** Zen keeps the Shelf in one element, but can swap it (a Shelf for each Space). */
function watch(win) {
  const state = states.get(win);
  const section = LimaZen.essentialsSection(win);
  if (!section || state.watching === section) return;
  state.watching = section;
  state.observer.disconnect();
  state.observer.observe(section, { childList: true });
}

/** Whether a closed section still shows this tile: the one you're on (or a
 * Glance over it), one in a call, and one the keyboard is on. */
function staysInSight(win, node) {
  if (!node) return false;
  const { selectedTab } = win.gBrowser;
  return node === selectedTab || node.contains(selectedTab) || node.contains(win.document.activeElement) || tabsIn(node).some(inCall);
}

function paint(win) {
  const state = states.get(win);
  const section = LimaZen.essentialsSection(win);
  if (!state || !section) return;
  const nodes = new Map(tilesOf(win));
  const layout = layOut(state.shelf, id => staysInSight(win, nodes.get(id)));
  const hidden = new Set(layout.hidden);
  const appearing = [];
  for (const [id, node] of nodes) {
    const above = layout.tiles.get(id) ?? 0;
    if (node.hasAttribute(START) !== above > 0) node.toggleAttribute(START, above > 0);
    if (above) node.style.setProperty("--lima-shelf-above", above);
    else node.style.removeProperty("--lima-shelf-above");
    if (node.hasAttribute(HIDDEN) !== hidden.has(id)) {
      node.toggleAttribute(HIDDEN, hidden.has(id));
      if (!hidden.has(id)) appearing.push(node);
    }
  }
  state.view.draw({ shelf: state.shelf, layout, nodes, section, appearing });
}

/** One paint for everything that happens at once. */
function paintSoon(win) {
  const state = states.get(win);
  if (!state || state.painting) return;
  state.painting = true;
  win.queueMicrotask(() => { state.painting = false; if (!win.closed) paint(win); });
}

/** Makes the Shelf be `shelf`: order, sections and what's saved, here and
 * in the other windows that show the same tiles. */
function commit(win, shelf) {
  const state = states.get(win);
  state.wanted = null;
  state.shelf = shelf;
  const byId = new Map(tilesOf(win));
  const nodes = orderOf(shelf).map(id => byId.get(id)).filter(Boolean);
  for (let index = nodes.length - 1; index >= 0; index--) {
    const now = LimaZen.essentialNodes(win);
    const next = nodes[index + 1] ?? null;
    if ((now[now.indexOf(nodes[index]) + 1] ?? null) !== next) LimaZen.moveEssential(win, nodes[index], next);
  }
  // A move Zen refused leaves the tiles as they are: the sections follow them.
  refresh(win);
  save(win);
  for (const other of Services.wm.getEnumerator("navigator:browser")) {
    const there = other === win ? null : states.get(other);
    if (!there?.settled || there.shelf.length && !sameTiles(there.shelf, state.shelf)) continue;
    there.wanted = copyShelf(state.shelf);
    refresh(other);
  }
}
const sameTiles = (a, b) => sameOrder(orderOf(a).toSorted(), orderOf(b).toSorted());

/** Undo: the Shelf as it was, with what's been opened or closed since. */
const goBack = (win, before) => { refresh(win); commit(win, restoreShelf(before, states.get(win).shelf)); };
const say = (win, title, detail = "", undo = null) => lazy.showToast(win, { title, detail, undo });

/** Tab rows (tabs, or a split view's) as the elements that move. */
function movable(tabs) {
  return [...new Set(tabs.map(tab => (tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab)))];
}

const canHold = folder => lazy.allowsFolderRules(folder) && !folder.hasAttribute("lima-notebook") && !folder.hasAttribute("lima-section")
  && !lazy.LimaContainers.containerOfFolder(folder);

export const LimaShelf = {
  name: SHELF.name,

  /** The Shelf's tiles as plain records, in order. */
  tiles(win) {
    const starts = new Set((states.get(win)?.shelf ?? []).filter(section => section.headed).map(section => section.tiles[0]));
    return tilesOf(win).map(([id, node]) => this.record(id, node)).map((tile, index) => ({ ...tile, rowStart: index > 0 && starts.has(tile.id) }));
  },
  record(id, node) {
    const tab = lead(node);
    return { id, title: tab.label, url: lazy.tabURL(tab) ?? "", lastAccessed: tab.lastAccessed };
  },

  /** The sections now (a copy): [{ key, name, closed, headed, tiles }]. */
  sections: win => copyShelf(states.get(win)?.shelf ?? []),
  hasSections: win => hasSections(states.get(win)?.shelf ?? []),
  sectionOfTab(win, tab) {
    const state = states.get(win);
    const [id] = tilesOf(win).find(([, node]) => node === tab || node.contains(tab)) ?? [];
    return id ? state?.shelf[sectionOf(state.shelf, id)] ?? null : null;
  },
  nameOf(win, key) {
    const { shelf } = states.get(win);
    return sectionLabel(shelf, shelf.findIndex(section => section.key === key));
  },
  idOf,

  /** Opens or closes a section. */
  setClosed(win, key, closed) {
    commit(win, changeSection(states.get(win).shelf, key, { closed }));
  },
  setAllClosed(win, closed) {
    commit(win, states.get(win).shelf.map(section => makeSection({ ...section, closed })));
  },

  /** Names a section. `quiet` for one just made, whose own Undo covers it. */
  rename(win, key, name, { quiet = false } = {}) {
    const before = states.get(win).shelf;
    const old = before.find(section => section.key === key);
    if (!old || old.name === cleanName(name)) return false;
    commit(win, changeSection(before, key, { name }));
    if (!quiet) say(win, name ? `Renamed ${cleanName(name)}` : "Name removed", "", () => commit(win, changeSection(states.get(win).shelf, key, { name: old.name })));
    return true;
  },
  /** Types the name in the header itself. */
  startRename(win, key, options) { states.get(win)?.view.rename(key, options); },

  /** Sorts the tiles `by` "name", "site" or "recent", each section by
   * itself (or only the one with `key`), with Undo. */
  sort(win, by = "name", key = null) {
    refresh(win);
    const before = states.get(win).shelf;
    const nodes = new Map(tilesOf(win));
    const count = key ? before.find(section => section.key === key)?.tiles.length ?? 0 : nodes.size;
    const after = before.map(section => (key && section.key !== key ? section
      : { ...section, tiles: sortedShelf(section.tiles.map(id => this.record(id, nodes.get(id))), by) }));
    if (sameOrder(orderOf(before), orderOf(after))) {
      say(win, count > 1 ? "Already in order" : "Nothing to sort");
      return false;
    }
    const what = key ? this.nameOf(win, key) : SHELF.name;
    commit(win, after);
    const label = SORTS.find(([id]) => id === by)?.[1]?.replace("Sort by ", "by ").toLowerCase() ?? "";
    say(win, `${what} sorted ${label}`, plural(count, "tile"), () => goBack(win, before));
    return true;
  },

  /**
   * Puts tabs in section `key` before tile `before` (or at its end), or in a
   * new section (`key` null). Tabs that aren't on the Shelf join it. With
   * Undo, except for a tile moved along its own section, as in Zen. Returns
   * the section's key, or null when nothing changed.
   */
  place(win, tabs, { key = null, before = null, name = "" } = {}) {
    refresh(win);
    const nodes = movable(tabs);
    const earlier = states.get(win).shelf;
    const index = key === null ? null : earlier.findIndex(section => section.key === key);
    const newcomers = nodes.filter(node => !node.hasAttribute("zen-essential"));
    if (index === -1 || !this.makeRoom(win, newcomers)) return null;
    const from = newcomers.map(node => [node, lazy.rows.placeOf(node)]);
    if (newcomers.length) LimaZen.addEssentials(win, newcomers.map(lead));
    const ids = nodes.filter(node => node.hasAttribute("zen-essential")).map(node => idOf(win, node));
    if (!ids.length) return null;
    const made = makeSection().key;
    const anchor = before ? idOf(win, before) : null;
    const after = moveTiles(earlier, ids, { index, before: anchor, name, key: made });
    const settled = key ?? made;
    const along = !newcomers.length && key !== null && ids.every(id => earlier[index].tiles.includes(id));
    if (sameOrder(orderOf(earlier), orderOf(after)) && along) return null;
    commit(win, after);
    if (along) return settled;
    const what = plural(ids.length, newcomers.length ? "tab" : "tile");
    say(win, key === null ? "New section" : this.nameOf(win, key) === "Top of the Shelf" ? `Moved to the top of the ${SHELF.name}` : `Moved to ${this.nameOf(win, key)}`, what, () => {
      const back = from.filter(([node]) => node.isConnected && !node.closing && node.hasAttribute("zen-essential"));
      if (back.length) LimaZen.removeEssentials(win, back.map(([node]) => lead(node)));
      for (const [node, place] of back.toReversed()) lazy.rows.putAt(win, node, place);
      goBack(win, earlier);
    });
    return settled;
  },

  /** Whether Zen would take these tabs on the Shelf; says why not. */
  makeRoom(win, nodes) {
    if (!nodes.length) return true;
    const { limit, have } = LimaZen.essentialRoom(win);
    const count = nodes.reduce((sum, node) => sum + tabsIn(node).length, 0);
    const room = shelfRoom(count, have, limit);
    if (!room.fits) { say(win, "Not enough room", room.words); return false; }
    if (!nodes.every(node => LimaZen.canBeEssential(win, lead(node)))) {
      say(win, `Can't go on the ${SHELF.name}`, "A container's tabs stay in it");
      return false;
    }
    return true;
  },

  /** Moves section `key` before the one now at `to` (or to the end). */
  moveSection(win, key, to) {
    const before = states.get(win).shelf;
    const from = before.findIndex(section => section.key === key);
    const after = moveSection(before, from, to);
    if (from < 0 || sameOrder(before.map(section => section.key), after.map(section => section.key))) return false;
    const name = this.nameOf(win, key);
    commit(win, after);
    say(win, `${name} moved`, "", () => goBack(win, before));
    return true;
  },

  removeSection(win, key) {
    const before = states.get(win).shelf;
    const section = before.find(item => item.key === key);
    if (!section) return false;
    const name = this.nameOf(win, key);
    commit(win, removeSection(before, key));
    say(win, `${name} removed`, `${plural(section.tiles.length, "tile")} kept`, () => goBack(win, before));
    return true;
  },

  /** Whether tiles can go into this folder (not a container's, live or Lima's own). */
  canHold,

  /** Puts Shelf tiles in a folder, at its end, with Undo. */
  moveToFolder(win, tabs, folder) {
    refresh(win);
    const nodes = movable(tabs).filter(node => node.hasAttribute("zen-essential"));
    if (!nodes.length || !canHold(folder)) return false;
    const before = states.get(win).shelf;
    LimaZen.removeEssentials(win, nodes.map(lead));
    for (const node of nodes) lazy.rows.putAt(win, node, { parent: folder.id, space: folder.getAttribute("zen-workspace-id"), pinned: true, before: [], after: [] });
    refresh(win);
    say(win, `Moved to ${folder.label}`, plural(nodes.length), () => this.bringBack(win, nodes.filter(node => node.closest("zen-folder") === folder), before));
    return true;
  },

  /** Undo for tiles that left: on the Shelf again, where they were. */
  bringBack(win, nodes, before) {
    const here = nodes.filter(node => node.isConnected && !node.closing);
    if (here.length) LimaZen.addEssentials(win, here.map(lead));
    goBack(win, before);
  },

  /** A section becomes a folder above the other pinned tabs, with its name
   * and order. A tab in a call isn't moved, so its section waits. */
  turnIntoFolder(win, key) {
    refresh(win);
    const before = states.get(win).shelf;
    const section = before.find(item => item.key === key);
    if (!section) return null;
    const byId = new Map(tilesOf(win));
    const nodes = section.tiles.map(id => byId.get(id)).filter(Boolean);
    if (nodes.some(node => tabsIn(node).some(inCall))) {
      say(win, "Try again after the call", `A tab in ${this.nameOf(win, key)} is in one`);
      return null;
    }
    const pinned = LimaZen.activeSpace(win)?.pinnedTabsContainer;
    const first = [...pinned?.children ?? []].find(node => node.isZenFolder || isTab(node) && !node.hasAttribute("zen-empty-tab") || node.localName === "tab-group");
    LimaZen.removeEssentials(win, nodes.map(lead));
    const folder = win.gZenFolders.createFolder(nodes.map(lead), { label: section.name || "New Folder", workspaceId: LimaZen.activeSpaceId(win),
      renameFolder: !section.name, ...(first ? { insertBefore: first } : {}) });
    refresh(win);
    say(win, `${section.name || "The section"} is a folder`, plural(nodes.length), async () => {
      this.bringBack(win, nodes.filter(node => node.closest("zen-folder") === folder), before);
      await lazy.rows.removeEmptyFolder(win, folder);
    });
    return folder;
  },

  /** Whether a folder can become a section: yours, with tabs, and no
   * container in it (its tabs have to stay there). */
  canShowAsSection(folder) {
    return canHold(folder) && !folder.querySelector("zen-folder[lima-container]") && lazy.rows.contents(folder).length > 0;
  },

  /** A folder becomes a section at the Shelf's end, with its name. Folders
   * inside it can't be kept on the Shelf, so Lima asks first. Undo makes
   * them all again. */
  async showAsSection(win, folder) {
    if (!this.canShowAsSection(folder)) return null;
    const inner = [...folder.querySelectorAll("zen-folder")];
    const rows = node => lazy.rows.contents(node).flatMap(child => (child.isZenFolder ? rows(child) : [child]));
    if (inner.length && !await lazy.ask(win, { title: `Show ${folder.label} on the ${SHELF.name}?`,
      detail: `Sections can't hold folders, so the ${plural(inner.length, "folder")} inside will be flattened: ${plural(rows(folder).length)} in one section.`, confirm: "Show as Section" })) return null;
    if (!folder.isConnected) return null;
    refresh(win);
    const nodes = rows(folder);
    if (nodes.some(node => tabsIn(node).some(inCall))) {
      say(win, "Try again after the call", `A tab in ${folder.label} is in one`);
      return null;
    }
    if (!nodes.length || !this.makeRoom(win, nodes)) return null;
    const before = states.get(win).shelf;
    const tree = [folder, ...folder.querySelectorAll("zen-folder")];
    const saved = tree.map(lazy.rows.describeGroup);
    const from = nodes.map(node => [node, lazy.rows.placeOf(node)]);
    LimaZen.addEssentials(win, nodes.map(lead));
    const { key } = makeSection();
    commit(win, moveTiles(before, nodes.map(node => idOf(win, node)), { name: String(folder.label ?? ""), key }));
    // Innermost first; Zen closes an empty folder with a short animation.
    const removed = (async () => { for (const node of tree.toReversed()) await lazy.rows.removeEmptyFolder(win, node); })().catch(error => log(`folder: ${error}`));
    say(win, `${saved[0].label} is on the ${SHELF.name}`, plural(nodes.length, "tile"), async () => {
      await removed;
      const back = from.filter(([node]) => node.isConnected && !node.closing && node.hasAttribute("zen-essential"));
      if (back.length) LimaZen.removeEssentials(win, back.map(([node]) => lead(node)));
      for (const item of saved) if (!win.document.getElementById(item.id)) lazy.rows.remakeFolder(win, item);
      for (const [node, place] of back.toReversed()) lazy.rows.putAt(win, node, place);
      for (const item of saved.toReversed()) {
        const again = win.document.getElementById(item.id);
        if (again && again.collapsed !== item.collapsed) again.collapsed = item.collapsed;
      }
      goBack(win, before);
    });
    await removed;
    return key;
  },

  /** Fills `list` with the sections `tabs` can go to, and New Section…. */
  fillSections(win, list, tabs) {
    const doc = win.document;
    const { shelf } = states.get(win);
    const here = new Set(tabs.map(tab => this.sectionOfTab(win, tab)?.key));
    const entry = (label, run, { id = "", current = false, icon = "" } = {}) => {
      const item = doc.createXULElement("menuitem");
      if (id) item.id = id;
      item.setAttribute("label", current ? `${label} (current)` : label);
      if (icon) item.setAttribute("image", MENU_ICON(icon));
      item.classList.add("menuitem-iconic", "lima-menuitem");
      item.disabled = current;
      item.addEventListener("command", run);
      return item;
    };
    const items = hasSections(shelf) ? shelf.map((section, index) => entry(sectionLabel(shelf, index), () => this.place(win, tabs, { key: section.key }),
      { current: here.size === 1 && here.has(section.key) })) : [];
    // With every tile in a section there's no one at the top: a tile can go there by itself.
    if (items.length && shelf[0].headed) items.unshift(entry("Top of the Shelf", () => this.toTop(win, tabs)));
    if (items.length) items.push(doc.createXULElement("menuseparator"));
    items.push(entry("New Section…", () => this.newSection(win, tabs), { id: "lima-tabctx-shelf-new", icon: "plus" }));
    list.replaceChildren(...items);
  },

  /** Tiles above every section, when nothing is there yet. */
  toTop(win, tabs) {
    refresh(win);
    const before = states.get(win).shelf;
    const ids = movable(tabs).map(node => idOf(win, node));
    const moving = new Set(ids);
    const rest = before.map(section => ({ ...section, tiles: section.tiles.filter(id => !moving.has(id)) })).filter(section => section.tiles.length);
    commit(win, [makeSection({ headed: false, tiles: ids }), ...rest]);
    say(win, `Moved to the top of the ${SHELF.name}`, plural(ids.length, "tile"), () => goBack(win, before));
  },

  /** A new section at the Shelf's end from `tabs`, ready to be named. */
  newSection(win, tabs) {
    const key = this.place(win, tabs);
    if (key) this.startRename(win, key, { quiet: true });
    return key;
  },

  commands() {
    const win = ctx => ctx?.win;
    const tile = ctx => { const tab = win(ctx)?.gBrowser?.selectedTab; return tab && LimaZen.essentialNodes(win(ctx)).some(node => node === tab || node.contains(tab)) ? tab : null; };
    const section = ctx => { const tab = tile(ctx); const found = tab && this.sectionOfTab(win(ctx), tab); return found?.headed ? found : null; };
    const folder = ctx => { const at = win(ctx)?.gBrowser?.selectedTab?.closest?.("zen-folder"); return at && states.has(win(ctx)) && this.canShowAsSection(at) ? at : null; };
    const some = (ctx, closed) => (states.get(win(ctx))?.shelf ?? []).some(item => item.headed && item.closed === closed);
    const aliases = ["shelf section", "essentials section", "organize shelf", "organize essentials"];
    return [
      { id: "shelf-new-section", title: "New Shelf Section", description: "Start a section on the Shelf with the tile you're on", icon: "plus", order: 7.1,
        aliases: [...aliases, "group essentials"], available: ctx => !!tile(ctx) && states.has(win(ctx)), run: ctx => { this.newSection(ctx.win, [tile(ctx)]); } },
      { id: "shelf-rename-section", title: "Rename Shelf Section", description: "Name the section the tile you're on is in", icon: "type", order: 7.11,
        aliases, available: ctx => !!section(ctx), run: ctx => { this.startRename(ctx.win, section(ctx).key); } },
      { id: "shelf-close-sections", title: "Close All Shelf Sections", description: "Leave one slim line for each section", icon: "minus", order: 7.12,
        aliases: [...aliases, "collapse shelf"], available: ctx => some(ctx, false), run: ctx => { this.setAllClosed(ctx.win, true); } },
      { id: "shelf-open-sections", title: "Open All Shelf Sections", description: "Show every section's tiles", icon: "expand", order: 7.13,
        aliases: [...aliases, "expand shelf"], available: ctx => some(ctx, true), run: ctx => { this.setAllClosed(ctx.win, false); } },
      { id: "shelf-section-to-folder", title: "Turn Shelf Section into Folder", description: "Its tiles become pinned tabs in a folder of the same name", icon: "folder", order: 7.14,
        aliases, available: ctx => !!section(ctx), run: ctx => { this.turnIntoFolder(ctx.win, section(ctx).key); } },
      { id: "shelf-folder-to-section", title: "Show Folder as Shelf Section", description: "The folder you're in becomes a named section of tiles", icon: "list", order: 7.15,
        aliases: ["show as shelf section", "folder to shelf", ...aliases], available: ctx => !!folder(ctx), run: ctx => { this.showAsSection(ctx.win, folder(ctx)); } },
      ...SORTS.map(([by, title], index) => ({
        id: `shelf-sort-${by}`, title: `${title.replace("Sort", "Sort Shelf")}`, description: "Order the tiles at the top of the sidebar; each section keeps its own",
        icon: "list", order: 7.2 + index / 10, aliases: ["sort essentials", "arrange shelf", "organize shelf", "sort shelf"],
        available: ctx => states.has(win(ctx)) && LimaZen.essentialNodes(ctx.win).length > 1,
        run: ctx => { this.sort(ctx.win, by); },
      })),
    ].map(command => ({ group: "Tabs", ...command }));
  },

  install(win) {
    const doc = win.document;
    if (states.has(win) || !LimaZen.available(win) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    const state = { shelf: [], settled: false, wanted: null, watching: null, painting: false };
    states.set(win, state);
    state.view = new lazy.LimaShelfView(win, this);
    state.observer = new win.MutationObserver(records => {
      const left = new Set(records.flatMap(record => [...record.removedNodes]));
      const moved = new Set(records.flatMap(record => [...record.addedNodes]).filter(node => left.has(node) && node.id).map(node => node.id));
      refresh(win, moved);
    });
    this.installMenus(win);
    const container = win.gBrowser.tabContainer;
    // Zen puts a tab you add at the Shelf's end: the section there opens to show it.
    container.addEventListener("TabAddedToEssentials", event => {
      if (!state.settled) return;
      refresh(win);
      const added = this.sectionOfTab(win, event.target);
      if (added?.closed) this.setClosed(win, added.key, false);
    });
    container.addEventListener("TabSelect", () => paintSoon(win));
    container.addEventListener("TabAttrModified", event => { if (event.target.hasAttribute("zen-essential") && hasSections(state.shelf)) paintSoon(win); });
    const strip = doc.getElementById("zen-essentials");
    for (const type of ["focusin", "focusout"]) strip?.addEventListener(type, () => { if (hasSections(state.shelf)) win.setTimeout(() => paintSoon(win), 0); });
    win.addEventListener("unload", () => { state.observer.disconnect(); states.delete(win); }, { once: true });
    (async () => {
      await LimaZen.ready(win);
      if (!states.has(win)) return;
      refresh(win);
      await lazy.SessionStore.promiseAllWindowsRestored;
      if (!states.has(win)) return;
      refresh(win);
      state.settled = true;
      // A new window shows the tiles of the others, and so their sections.
      if (!hasSections(state.shelf)) {
        for (const other of Services.wm.getEnumerator("navigator:browser")) {
          const there = other !== win && states.get(other);
          if (there?.settled && hasSections(there.shelf)) { state.wanted = copyShelf(there.shelf); break; }
        }
      }
      refresh(win);
    })().catch(error => log(`start: ${error}`));
  },

  /** Move to Section ▸ on a tile's menu, and the section headers' own menu. */
  installMenus(win) {
    const doc = win.document;
    const tabMenu = doc.getElementById("tabContextMenu");
    if (tabMenu && !doc.getElementById("lima-tabctx-shelf")) {
      const menu = doc.createXULElement("menu");
      menu.id = "lima-tabctx-shelf";
      menu.setAttribute("label", "Move to Section");
      menu.setAttribute("image", MENU_ICON("list"));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const list = doc.createXULElement("menupopup");
      menu.append(list);
      let tabs = [];
      const remove = doc.getElementById("context_zen-remove-essential");
      if (remove) remove.after(menu); else tabMenu.append(menu);
      tabMenu.addEventListener("popupshowing", event => {
        if (event.target !== tabMenu) return;
        const target = win.TabContextMenu?.contextTab ?? null;
        tabs = target?.multiselected ? [...win.gBrowser.selectedTabs] : [target].filter(Boolean);
        menu.hidden = !tabs.length || !tabs.every(tab => tab.hasAttribute("zen-essential"));
        if (!menu.hidden) this.fillSections(win, list, tabs);
      });
    }
    const popup = doc.createXULElement("menupopup");
    popup.id = "lima-shelf-menu";
    let key = null;
    const item = (id, label, icon, run) => {
      const node = doc.createXULElement("menuitem");
      node.id = id;
      node.setAttribute("label", label);
      if (icon) node.setAttribute("image", MENU_ICON(icon));
      node.classList.add("menuitem-iconic", "lima-menuitem");
      node.addEventListener("command", () => { if (key) run(key); });
      return node;
    };
    const sort = doc.createXULElement("menu");
    sort.id = "lima-shelf-sort";
    sort.setAttribute("label", "Sort");
    sort.setAttribute("image", MENU_ICON("list"));
    sort.classList.add("menu-iconic", "lima-menuitem");
    const sorts = doc.createXULElement("menupopup");
    sorts.append(...SORTS.map(([by, title]) => item(`lima-shelf-sort-${by}`, title.replace("Sort by", "By"), "", at => this.sort(win, by, at))));
    sort.append(sorts);
    popup.append(
      item("lima-shelf-rename", "Rename", "type", at => this.startRename(win, at)), sort, doc.createXULElement("menuseparator"),
      item("lima-shelf-folder", "Turn into Folder", "folder", at => this.turnIntoFolder(win, at)), doc.createXULElement("menuseparator"),
      item("lima-shelf-remove", "Remove Section", "close", at => this.removeSection(win, at)));
    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      const head = (popup.triggerNode ?? popup.anchorNode)?.closest?.(".lima-shelf-head");
      key = head?.dataset.key ?? null;
      const section = states.get(win)?.shelf.find(entry => entry.key === key);
      if (!section) { event.preventDefault(); return; }
      sort.disabled = section.tiles.length < 2;
    });
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);
  },
};
