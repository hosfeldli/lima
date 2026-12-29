/* Every use Lima makes of Zen's Spaces manager (gZenWorkspaces) goes
 * through here, so a Zen update that renames or drops one of them fails in
 * one place, and browser/tests/zen_adapter.py fails in CI on the next Zen
 * bump instead of a sidebar feature failing quietly for people.
 *
 * Lima shows one sidebar over Zen's Spaces (they still hold session data),
 * so "space" here means that one sidebar's container. Each function takes
 * the browser window and falls back to plain Firefox behaviour when Zen's
 * manager isn't there (Mini Lima, early startup). */

/** What Lima needs from gZenWorkspaces, by name and kind. */
export const ZEN_WORKSPACES_API = Object.freeze({
  promiseInitialized: "object",
  activeWorkspace: "string",
  activeWorkspaceElement: "object",
  allStoredTabs: "object",
  workspaceElement: "function",
  getWorkspaces: "function",
  getWorkspaceFromId: "function",
  changeWorkspaceWithID: "function",
  moveTabToWorkspace: "function",
  isChangingWorkspace: "boolean",
  getCurrentEssentialsContainer: "function",
});

/** What a Space element must offer: the pinned and temporary containers. */
export const ZEN_SPACE_API = Object.freeze({ pinnedTabsContainer: "object", tabsContainer: "object" });

/** What Lima needs from Zen's Glance (gZenGlanceManager), by name and kind:
 * a container's temporary tabs take a Glance you expand to a full tab. */
export const ZEN_GLANCE_API = Object.freeze({ fullyOpenGlance: "function", getTabOrGlanceParent: "function" });

/** What Lima needs from Zen's window sync (ZenWindowSync), by name and kind. */
export const ZEN_WINDOW_SYNC_API = Object.freeze({ on_TabOpen: "function" });

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ZenWindowSync: "resource:///modules/zen/ZenWindowSync.sys.mjs",
});

const manager = win => win?.gZenWorkspaces ?? null;

function windowSync() {
  try { return lazy.ZenWindowSync ?? null; } catch { return null; }
}

export const LimaZen = {
  /** Names in ZEN_WORKSPACES_API (and the active Space's parts) that are
   * missing or of the wrong kind in this window. Empty when all is well. */
  missing(win) {
    const zen = manager(win);
    if (!zen) return ["gZenWorkspaces"];
    const wrong = [];
    for (const [name, kind] of Object.entries(ZEN_WORKSPACES_API)) {
      let value;
      try { value = zen[name]; } catch { wrong.push(name); continue; }
      if (typeof value !== kind || value === null) wrong.push(name);
    }
    const space = (() => { try { return zen.activeWorkspaceElement; } catch { return null; } })();
    for (const [name, kind] of Object.entries(ZEN_SPACE_API)) if (typeof space?.[name] !== kind || !space[name]) wrong.push(`space.${name}`);
    const sync = windowSync();
    for (const [name, kind] of Object.entries(ZEN_WINDOW_SYNC_API)) if (typeof sync?.[name] !== kind) wrong.push(`ZenWindowSync.${name}`);
    for (const [name, kind] of Object.entries(ZEN_GLANCE_API)) if (typeof win.gZenGlanceManager?.[name] !== kind) wrong.push(`gZenGlanceManager.${name}`);
    if (typeof win.gZenWindowSync?.setPinnedTabState !== "function") wrong.push("gZenWindowSync.setPinnedTabState");
    return wrong;
  },

  /** The tab's Zen sync ID: the id its saved session record (zenSyncId) is
   * keyed by. Zen assigns it from a TabOpen handler queued behind its other
   * window-sync events, and drops the event outright before startup finishes,
   * so a tab opened a moment ago may have none yet. This runs Zen's own TabOpen
   * handling for such a tab now, as Zen does for a window's first tab; the
   * queued handler then sees the id and does nothing. */
  tabSyncId(win, tab) {
    if (!tab.id && !tab.closing) {
      const sync = windowSync();
      if (typeof sync?.on_TabOpen === "function") sync.on_TabOpen({ target: tab }, { ignoreExistingId: true });
    }
    return tab.id || null;
  },

  /** Whether this window has Zen's Spaces at all. */
  available(win) {
    return !!manager(win);
  },

  /** Resolves once Zen has restored its Spaces in this window. */
  ready(win) {
    return manager(win)?.promiseInitialized ?? Promise.resolve();
  },

  /** The id of the Space the sidebar shows. */
  activeSpaceId(win) {
    return manager(win)?.activeWorkspace ?? null;
  },

  /** The element of the Space the sidebar shows, or null. */
  activeSpace(win) {
    return manager(win)?.activeWorkspaceElement ?? null;
  },

  spaceElement(win, id) {
    return id ? manager(win)?.workspaceElement?.(id) ?? null : null;
  },

  spaceName(win, id) {
    try { return id ? manager(win)?.getWorkspaceFromId?.(id)?.name ?? null : null; } catch { return null; }
  },

  /** Every Space record ({ uuid, name, … }). */
  spaces(win) {
    return manager(win)?.getWorkspaces?.() ?? [];
  },

  changeSpace(win, id) {
    return manager(win)?.changeWorkspaceWithID(id);
  },

  /** Every tab in the window, including ones in Spaces it isn't showing. */
  allTabs(win) {
    return manager(win)?.allStoredTabs ?? win.gBrowser.tabs;
  },

  /** Moves a tab into a Space without switching to it (Zen's addTab with a
   * Space id switches, even for a background tab). */
  moveTabToSpace(win, tab, id) {
    const zen = manager(win);
    if (zen && id && tab.getAttribute("zen-workspace-id") !== id) zen.moveTabToWorkspace(tab, id);
  },

  /** True while Zen is switching Spaces (motion holds still meanwhile). */
  isChangingSpace(win) {
    return !!manager(win)?.isChangingWorkspace;
  },

  /** Whether a tab belongs in the sidebar the window shows. Essentials and
   * tabs Zen hasn't tagged with a Space count. */
  inActiveSpace(win, tab) {
    const active = this.activeSpaceId(win);
    return !active || !tab.hasAttribute("zen-workspace-id") || tab.getAttribute("zen-workspace-id") === active || tab.hasAttribute("zen-essential");
  },

  /** The Shelf (Zen's Essentials) the sidebar shows: its section element,
   * or null. With "Separate Essentials for Each Space" each container has
   * its own. */
  essentialsSection(win) {
    try { return manager(win)?.getCurrentEssentialsContainer?.() ?? null; } catch { return null; }
  },

  /** The Shelf's tiles in the order they show. */
  essentialTabs(win) {
    return this.essentialNodes(win).filter(node => node.localName === "tab");
  },

  /** What the Shelf holds, in order: its tiles, and any split view on it
   * (one tile with two pages). Zen's own stand-ins while you drag aren't
   * included. */
  essentialNodes(win) {
    const section = this.essentialsSection(win);
    return [...section?.children ?? []].filter(node => (node.localName === "tab" || node.localName === "tab-group") && node.hasAttribute("zen-essential") && !node.closing);
  },

  /** Puts Shelf tile `tab` before `before` (another tile), or at the end,
   * the way Zen's own drag does: tabbrowser's move, so the session keeps
   * the order. Returns whether it moved. */
  moveEssential(win, tab, before = null) {
    const tiles = this.essentialNodes(win);
    if (!tiles.includes(tab) || (before && !tiles.includes(before)) || tab === before) return false;
    const last = tiles.at(-1);
    try {
      if (before) win.gBrowser.moveTabBefore(tab, before);
      else if (last !== tab) win.gBrowser.moveTabAfter(tab, last);
    } catch {
      return false;
    }
    return true;
  },

  /** How many tiles Zen lets the Shelf hold, and how many it has. */
  essentialRoom(win) {
    return { limit: win?.gZenPinnedTabManager?.maxEssentialTabs ?? 0, have: win?.gBrowser?._numZenEssentialItems ?? 0 };
  },

  /** Whether Zen would take this tab on the Shelf (its limit, and the
   * container it's in when each keeps its own). */
  canBeEssential(win, tab) {
    try { return win.gZenPinnedTabManager.canEssentialBeAdded(tab) !== false; } catch { return false; }
  },

  /** Zen's own Add to Essentials. Returns whether every tab went. */
  addEssentials(win, tabs) {
    return win.gZenPinnedTabManager.addToEssentials([...tabs]) !== false;
  },

  /** Zen's own Remove from Essentials, keeping the tabs pinned (above the
   * other pinned tabs). */
  removeEssentials(win, tabs) {
    win.gZenPinnedTabManager.removeEssentials([...tabs], false);
  },

  /** Takes down what Zen drew for a drag over the pinned tabs, when Lima
   * takes the drag over the Shelf from there. */
  clearDragVisuals(win) {
    try { win.gBrowser.tabContainer.tabDragAndDrop.clearDragOverVisuals(); } catch {}
  },

  /** Whether compact mode has the sidebar hidden right now (no hover, no
   * flash, no open popup). */
  sidebarHidden(win) {
    const doc = win.document;
    if (doc.documentElement.getAttribute("zen-compact-mode") !== "true") return false;
    const toolbox = doc.getElementById("navigator-toolbox");
    return !toolbox?.matches("[zen-has-hover], [zen-user-show], [zen-compact-mode-active], [flash-popup], [has-popup-menu]");
  },

  /** Shows a sidebar compact mode hides for `ms`, with Zen's own flash
   * (the sidebar slides in as when a tab opens), then lets it hide again.
   * A later call replaces the time left; `ms` 1 ends it. Nothing in split
   * view, as in Zen. */
  revealSidebar(win, ms) {
    const compact = win.gZenCompactModeManager;
    if (win.document.documentElement.getAttribute("zen-compact-mode") !== "true" || typeof compact?.flashSidebar !== "function") return false;
    try { compact.flashSidebar(ms); return true; } catch { return false; }
  },

  /** The tab a Glance preview was opened over (Zen's own answer), or the
   * tab itself when it isn't a Glance. */
  glanceParent(win, tab) {
    try { return win?.gZenGlanceManager?.getTabOrGlanceParent?.(tab) ?? tab; } catch { return tab; }
  },

  /** Calls `expanded(tab, parent)` each time Zen turns a Glance preview
   * into a full tab of its own (not into a split view), right after Zen has
   * put it beside the tab it was opened over. Zen sends no event for this,
   * so its function is wrapped once per window. Returns whether it could. */
  onGlanceExpanded(win, expanded) {
    const glance = win?.gZenGlanceManager;
    if (typeof glance?.fullyOpenGlance !== "function" || glance.limaExpanded) return !!glance?.limaExpanded;
    const original = glance.fullyOpenGlance;
    glance.limaExpanded = true;
    glance.fullyOpenGlance = function (options = {}, ...rest) {
      const tab = win.gBrowser.selectedTab;
      const parent = tab?.hasAttribute?.("zen-glance-tab") ? LimaZen.glanceParent(win, tab) : null;
      // Zen moves and prepares the tab before its first await.
      const result = original.call(this, options, ...rest);
      if (parent && parent !== tab && !options?.forSplit && !tab.hasAttribute("zen-glance-tab")) {
        try { expanded(tab, parent); } catch (error) { Services.console.logStringMessage(`[lima] glance expanded: ${error}`); }
      }
      return result;
    };
    return true;
  },

  /** Makes the page a pinned tab shows now the one it's pinned to, as Zen's
   * "Replace Pinned URL with Current" does (without its toast). */
  async setPinnedPage(win, tab) {
    try { await win?.gZenWindowSync?.setPinnedTabState?.(tab); } catch {}
    try { win?.gZenPinnedTabManager?.resetPinChangedUrl?.(tab); } catch {}
  },

  /** Temporary tab groups (not split views) in the shown Space. */
  temporaryGroups(win, selector = "") {
    return [...this.activeSpace(win)?.querySelectorAll(`.zen-workspace-normal-tabs-section tab-group:not([split-view-group])${selector}`) ?? []];
  },
};
