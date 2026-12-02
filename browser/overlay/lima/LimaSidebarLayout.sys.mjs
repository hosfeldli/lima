/* Keep Zen's internal tab containers behind a single browsing sidebar. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { contents, moveRow } from "resource://lima/LimaSidebarPlaces.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionSaver: "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const MIGRATED_GROUPS = "lima.migratedGroupDisclosure";
const rememberedByWindow = new WeakMap();

function migratedGroups(win) {
  let state = rememberedByWindow.get(win);
  if (state) return state;
  try { state = new Map(JSON.parse(lazy.SessionStore.getCustomWindowValue(win, MIGRATED_GROUPS) || "[]")); }
  catch { state = new Map(); }
  const persist = () => lazy.SessionStore.setCustomWindowValue(win, MIGRATED_GROUPS, JSON.stringify([...state]));
  const update = event => {
    const group = event.target;
    if (!state.has(group.id)) return;
    if (event.type === "TabGroupRemoved") {
      if (group.isConnected) return;
      state.delete(group.id);
    } else state.set(group.id, group.collapsed);
    persist();
  };
  for (const type of ["TabGroupCollapse", "TabGroupExpand", "TabGroupRemoved"]) {
    win.addEventListener(type, update, true);
  }
  const tracking = { state, persist };
  rememberedByWindow.set(win, tracking);
  return tracking;
}

const installed = new WeakSet();
const visiblePins = new WeakSet();
const sidebarMigrations = new WeakMap();
const SPACE_MIGRATION = "lima.migration.unifiedSidebar";
let legacyGroupDisclosure;

export function readLegacyGroupDisclosure() {
  const prefs = Services.prefs;
  if (prefs.getBoolPref(SPACE_MIGRATION, false) ||
      !["lima.spaces.ai", "lima.sidebar.container", "lima.sidebar.hasUsedSpaces"].some(name => prefs.prefHasUserValue(name))) return;
  // Zen can expand a restored group while selecting a window's first tab.
  // Capture the saved disclosure before startup writes the new live state.
  legacyGroupDisclosure ??= IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4"), { decompress: true })
    .then(session => new Map((session.groups ?? []).filter(group => group.id && typeof group.collapsed === "boolean")
      .map(group => [group.id, group.collapsed]))).catch(() => new Map());
}

export function disableSpaceRouting() {
  const { gZenSpaceRoutingManager } = ChromeUtils.importESModule(
    "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs");
  // Keep saved rules on disk. Old space targets should never move a new tab
  // out of Lima's sidebar, even during startup or external navigation.
  // Zen's little window would also take links from other apps before Mini
  // Lima sees them.
  // Override: Lima hides Spaces, so a routing rule could send a tab to a space you can't see.
  gZenSpaceRoutingManager.routeUri = () => "most-recent-space";
}

const spaceCommand = /^cmd_zen(?:Workspace(?:Forward|Backward|Switch\d+)|Ctx(?:Delete|Share)Workspace|Unload(?:AllOther)?Workspace|OpenSpaceRoutingSettings|(?:OpenWorkspaceCreation|ManageWorkspaces|ChangeWorkspace(?:Tab|Name|Icon)))$/;
const spaceMenu = "#zen-spaces-menubar, #context_zenWorkspaces, #context_zenChangeFolderSpace, #zen-workspaces-button";

// Override: Lima keeps one sidebar without Spaces, so Zen's space commands and keys are off.
export function hideSpaceControls(win) {
  if (installed.has(win)) return;
  installed.add(win);
  const doc = win.document;
  for (const node of doc.querySelectorAll(spaceMenu)) node.hidden = true;
  for (const node of doc.querySelectorAll("[command], command")) {
    if (!spaceCommand.test(node.getAttribute("command") ?? node.id)) continue;
    node.setAttribute("disabled", "true");
    if (node.localName.startsWith("menu")) node.hidden = true;
  }
  doc.addEventListener("command", event => {
    const command = event.target.getAttribute?.("command") || event.target.id;
    if (spaceCommand.test(command)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

export function flattenSidebar(win) {
  if (!sidebarMigrations.has(win)) {
    sidebarMigrations.set(win, migrateSidebar(win).catch(error => {
      sidebarMigrations.delete(win);
      throw error;
    }));
  }
  return sidebarMigrations.get(win);
}

async function migrateSidebar(win) {
  if (!LimaZen.available(win) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  await win.gZenStartup?.promiseInitialized;
  await lazy.SessionStore.promiseInitialized;
  await LimaZen.ready(win);
  if (win.closed) return;

  restoreMigratedDisclosure(win);
  const stored = Services.prefs.getStringPref("lima.sidebar.container", "");
  const ai = Services.prefs.getStringPref("lima.spaces.ai", "");
  const spaces = LimaZen.spaces(win);
  const current = LimaZen.activeSpaceId(win);
  const active = LimaZen.spaceElement(win, stored && stored !== ai ? stored : "") ??
    LimaZen.spaceElement(win, current !== ai ? current : "") ??
    LimaZen.spaceElement(win, spaces.find(space => space.uuid !== ai)?.uuid ?? current);
  if (!active?.pinnedTabsContainer || !active?.tabsContainer) return;
  const selected = win.gBrowser.selectedTab;
  if (active.id !== LimaZen.activeSpaceId(win)) await LimaZen.changeSpace(win, active.id);
  if (win.closed) return;
  Services.prefs.setStringPref("lima.sidebar.container", active.id);
  if (active.collapsiblePins && !visiblePins.has(active)) {
    visiblePins.add(active);
    const expand = () => {
      if (active.hasCollapsedPinnedTabs) active.collapsiblePins.collapsed = false;
    };
    expand();
    // Zen reapplies the saved collapse state in a deferred restore callback.
    const restore = new win.MutationObserver(expand);
    restore.observe(active, { attributes: true, attributeFilter: ["collapsedpinnedtabs"] });
    win.addEventListener("unload", () => restore.disconnect(), { once: true });
  }

  const disclosure = await legacyGroupDisclosure;
  if (win.closed) return;
  const moved = moveLegacySpaceRows(win, active, spaces.map(space => LimaZen.spaceElement(win, space.uuid)).filter(Boolean), disclosure);
  if (moved) {
    if (selected?.isConnected && selected.getAttribute("zen-workspace-id") === active.id && !selected.hasAttribute("zen-empty-tab")) {
      win.gBrowser.selectedTab = selected;
    }
    await lazy.SessionSaver.run();
  }
  if (disclosure) Services.prefs.setBoolPref(SPACE_MIGRATION, true);
}

function restoreMigratedDisclosure(win) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  for (const [id, collapsed] of migratedGroups(win).state) {
    const group = win.document.getElementById(id);
    if (group?.localName === "tab-group" && !group.contains(win.gBrowser.selectedTab)) {
      group.collapsed = collapsed;
    }
  }
}

/** Move live top-level rows in reading order. Moving the group node preserves
 * its member tabs, collapsed state, folder decorations and split-view identity. */
function moveLegacySpaceRows(win, destination, sources, savedDisclosure) {
  let moved = 0;
  const groupStates = lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? null : migratedGroups(win);
  for (const source of sources) {
    if (source === destination) continue;
    for (const key of ["pinnedTabsContainer", "tabsContainer"]) {
      const target = destination[key];
      if (!source[key] || !target) continue;
      const end = target.querySelector(":scope > :is(.pinned-tabs-container-separator, #tabbrowser-arrowscrollbox-periphery)");
      for (const row of contents(source[key])) {
        if (row.hasAttribute("zen-essential")) continue;
        const collapsed = savedDisclosure?.get(row.id) ?? row.collapsed;
        moveRow(win, row, () => {
          const members = [row, ...row.querySelectorAll("zen-folder, tab-group, .tabbrowser-tab")];
          for (const member of members) member.setAttribute("zen-workspace-id", destination.id);
          target.insertBefore(row, end);
        });
        if (groupStates && row.localName === "tab-group" && !row.hasAttribute("split-view-group") && !row.contains(win.gBrowser.selectedTab)) {
          groupStates.state.set(row.id, collapsed);
          if (row.collapsed !== collapsed) row.collapsed = collapsed;
        }
        moved++;
      }
    }
  }
  if (moved) {
    if (groupStates?.state.size) groupStates.persist();
    win.gBrowser.tabContainer._invalidateCachedTabs();
    win.limaRelayoutFolders?.();
  }
  return moved;
}

/** Keeps one of Lima's own buttons where it belongs in Zen's customizable
 * toolbars. Customize mode and Zen's layout rebuilds put back only the
 * widgets in the saved layout, so a button Lima added drifted to the far end
 * of its row and couldn't be dragged back. Lima's buttons stay out of the
 * saved layout, step aside while you customize, and return beside their
 * anchor whenever the row changes. `place` puts the node where it belongs
 * (doing nothing when it's already there) and returns the parent to watch. */
export function keepInPlace(win, node, place) {
  const doc = win.document;
  node.setAttribute("skipintoolbarset", "true");
  let watched = null;
  let frame = 0;
  const observer = new win.MutationObserver(() => schedule());
  const settle = () => {
    frame = 0;
    if (win.closed || doc.documentElement.hasAttribute("customizing")) return;
    let parent = null;
    try { parent = place(); } catch (error) { dump(`[lima] keepInPlace ${node.id}: ${error}\n`); }
    if (parent === watched) return;
    observer.disconnect();
    watched = parent;
    if (parent) observer.observe(parent, { childList: true });
  };
  const schedule = () => { if (!frame && !win.closed) frame = win.requestAnimationFrame(settle); };
  const aside = () => { observer.disconnect(); watched = null; node.remove(); };
  win.addEventListener("beforecustomization", aside, true);
  win.addEventListener("aftercustomization", schedule, true);
  win.addEventListener("unload", () => {
    observer.disconnect();
    if (frame) win.cancelAnimationFrame(frame);
  }, { once: true });
  settle();
}
