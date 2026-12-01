/* Browse, for your tabs and folders, and Workspaces, where AI workspaces live.
 *
 * Both are ordinary Zen Spaces. Agents can still work with your tabs when you
 * ask, but a new workspace always starts in the AI Space. Each existing
 * workspace moves there once; one you move back stays where you put it.
 * Both always exist: Settings → Sidebar → Show Spaces controls only adds
 * Zen's controls for making more. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

const AI_PREF = "lima.spaces.ai";
const MOVED_PREF = "lima.spaces.movedWorkspaces";
const WORKSPACE = "zen-folder[lima-workspace]:not([lima-agent])";
let preparing = null;

const log = message => dump(`[lima] spaces: ${message}\n`);

function moved() {
  try { return new Set(JSON.parse(Services.prefs.getStringPref(MOVED_PREF, "[]"))); } catch { return new Set(); }
}

function remember(ids) {
  Services.prefs.setStringPref(MOVED_PREF, JSON.stringify([...new Set([...moved(), ...ids])]));
}

const realTab = node => node.localName === "tab" && !node.hasAttribute("zen-empty-tab");

/** What moves with a workspace: the outermost folder around it that holds
 * nothing but workspaces, or the workspace alone, so your tabs stay put. */
function unitFor(workspace) {
  let unit = workspace;
  for (let parent = workspace.group; parent?.isZenFolder; parent = parent.group) {
    if (parent.matches("[lima-workspace]") || parent.allItemsRecursive.some(item => realTab(item) && !item.closest(WORKSPACE))) break;
    unit = parent;
  }
  return unit;
}

async function backUp(win, folders) {
  const describe = folder => ({
    id: folder.id, label: folder.label, workspace: folder.getAttribute("lima-workspace"),
    space: folder.getAttribute("zen-workspace-id"), parent: folder.group?.id ?? null, collapsed: folder.collapsed,
    index: [...folder.parentElement.children].indexOf(folder),
  });
  const path = PathUtils.join(PathUtils.profileDir, `lima-spaces-backup-${Date.now()}.json`);
  await IOUtils.writeJSON(path, { savedAt: new Date().toISOString(), active: win.gZenWorkspaces.activeWorkspace,
    folders: folders.map(describe) });
}

export const LimaSpaces = {
  /** The AI Space's id in this window, or null when there isn't one. */
  aiSpace(win) {
    const id = Services.prefs.getStringPref(AI_PREF, "");
    return id && win?.gZenWorkspaces?.workspaceElement(id) ? id : null;
  },

  /** Makes the AI Space if needed, without leaving the Space you're in. */
  async prepare(win) {
    const manager = win?.gZenWorkspaces;
    if (!manager?.workspaceEnabled || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    await win.gZenStartup?.promiseInitialized;
    await lazy.SessionStore.promiseInitialized;
    await manager.promiseInitialized;
    if (win.closed) return null;
    const existing = this.aiSpace(win);
    if (existing) return existing;
    preparing ??= (async () => {
      const space = await manager.createAndSaveWorkspace("Workspaces", "resource://lima-ui/icons/menu/workspace.svg", true);
      if (!space) return;
      for (let tries = 0; tries < 50 && !manager.workspaceElement(space.uuid); tries++) {
        await new Promise(resolve => win.setTimeout(resolve, 100));
      }
      if (!manager.workspaceElement(space.uuid)) throw new Error("Zen didn't show the new Space.");
      Services.prefs.setStringPref(AI_PREF, space.uuid);
      Services.obs.notifyObservers(null, "lima-spaces-changed");
    })().finally(() => { preparing = null; });
    await preparing;
    return this.aiSpace(win);
  },

  /** A workspace made in the AI Space needs no move later. */
  placed(id) {
    if (!moved().has(id)) remember([id]);
  },

  /** Moves each workspace made before the AI Space existed there, once. */
  async migrate(win) {
    const space = this.aiSpace(win);
    if (!space) return 0;
    const done = moved();
    const waiting = [...win.document.querySelectorAll(WORKSPACE)].filter(folder =>
      !done.has(folder.getAttribute("lima-workspace")) && !folder.group?.closest?.("zen-folder[lima-workspace]"));
    const outside = waiting.filter(folder => folder.getAttribute("zen-workspace-id") !== space);
    if (outside.length) {
      await backUp(win, outside);
      const manager = win.gZenWorkspaces;
      const selected = win.gBrowser.selectedTab;
      const pinned = manager.workspaceElement(space).pinnedTabsContainer;
      const units = new Set(outside.map(unitFor));
      for (const unit of units) {
        pinned.insertBefore(unit, pinned.lastChild);
        win.gZenFolders.changeFolderToSpace(unit, space, { hasDndSwitch: true });
        // Zen updates the folders that hold tabs; empty ones need it too.
        for (const node of [unit, ...unit.querySelectorAll("zen-folder, .tabbrowser-tab")]) node.setAttribute("zen-workspace-id", space);
      }
      win.gBrowser.tabContainer._invalidateCachedTabs();
      // If you're looking at a page that moved, the sidebar follows it.
      if ([...units].some(unit => unit.contains(selected))) await manager.changeWorkspaceWithID(space);
      win.limaRelayoutFolders?.();
      log(`moved ${outside.length} workspaces to the AI Space`);
    }
    if (waiting.length) remember(waiting.map(folder => folder.getAttribute("lima-workspace")));
    return outside.length;
  },
};
