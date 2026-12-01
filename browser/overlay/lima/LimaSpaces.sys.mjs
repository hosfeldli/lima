/* Browse, for your tabs and folders, and Workspaces, where AI workspaces live.
 *
 * Both are ordinary Zen Spaces. Agents can still work with your tabs when you
 * ask, but a new workspace always starts in the AI Space. Each existing
 * workspace moves there once; one you move back stays where you put it.
 * Both always exist: Settings → Sidebar → Show Spaces controls only adds
 * Zen's controls for making more. */

import { preserveFolderDisclosure } from "resource://lima/LimaFolderDisclosure.sys.mjs";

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

const BACKUP = /^lima-spaces-backup-(\d+)\.json$/;
const isRow = node => node.localName === "tab" || node.isZenFolder || node.localName === "tab-group";
const rowId = node => node.isZenFolder || node.localName === "tab-group" ? `folder:${node.id}` : node.id ? `tab:${node.id}` : null;

/** Records each thing that will move: a workspace, or the whole folder around
 * several. Its neighbours say where it was better than a number, which is
 * wrong as soon as anything else moves. */
async function backUp(win, units) {
  const describe = unit => {
    const rows = [...unit.parentElement.children].filter(isRow);
    const at = rows.indexOf(unit);
    return {
      id: unit.id, label: unit.label, space: unit.getAttribute("zen-workspace-id"),
      parent: unit.group?.isZenFolder ? unit.group.id : null, parentLabel: unit.group?.isZenFolder ? unit.group.label : null,
      before: rows.slice(0, at).reverse().map(rowId).filter(Boolean), after: rows.slice(at + 1).map(rowId).filter(Boolean),
      workspaces: [unit, ...unit.querySelectorAll(WORKSPACE)].filter(node => node.matches(WORKSPACE)).map(node => node.getAttribute("lima-workspace")),
    };
  };
  const path = PathUtils.join(PathUtils.profileDir, `lima-spaces-backup-${Date.now()}.json`);
  await IOUtils.writeJSON(path, { version: 2, savedAt: Date.now(), moved: [...units].map(describe) }, { tmpPath: `${path}.tmp` });
}

/** Everything that was moved, the newest record first. One record that can't
 * be read doesn't hide the others. */
async function records() {
  const files = (await IOUtils.getChildren(PathUtils.profileDir)).map(path => [path, Number(BACKUP.exec(PathUtils.filename(path))?.[1])])
    .filter(([, at]) => at).sort((a, b) => b[1] - a[1]);
  const found = new Map();
  for (const [path] of files) {
    try {
      const saved = await IOUtils.readJSON(path);
      if (saved?.version !== 2 || !Array.isArray(saved.moved)) continue;
      for (const item of saved.moved) if (typeof item?.id === "string" && !found.has(item.id)) found.set(item.id, { ...item, savedAt: saved.savedAt });
    } catch (error) { log(`backup: ${error}`); }
  }
  return found;
}

function place(unit, container, item) {
  const rows = [...container.children].filter(node => isRow(node) && node !== unit);
  const find = id => rows.find(node => rowId(node) === id);
  const next = (item.after ?? []).map(find).find(Boolean);
  if (next) { next.before(unit); return; }
  const previous = (item.before ?? []).map(find).find(Boolean);
  if (previous) { previous.after(unit); return; }
  // Nothing that was beside it is here: last, above the bar.
  const bar = container.querySelector(":scope > .pinned-tabs-container-separator");
  if (bar) bar.before(unit); else container.append(unit);
}

export const LimaSpaces = {
  /** The AI Space's id in this window, or null when there isn't one. */
  aiSpace(win) {
    const id = Services.prefs.getStringPref(AI_PREF, "");
    return id && win?.gZenWorkspaces?.workspaceElement(id) ? id : null;
  },

  /** What people call a Space: Browse, Workspaces, or the name you gave it. */
  label(win, id) {
    const spaces = win?.gZenWorkspaces?.getWorkspaces?.() ?? [];
    const ai = this.aiSpace(win);
    if (id && id === ai) return "Workspaces";
    return spaces.filter(space => space.uuid !== ai).length > 1 ? spaces.find(space => space.uuid === id)?.name ?? "this Space" : "Browse";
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
      const units = new Set(outside.map(unitFor));
      // Nothing moves unless this is saved.
      await backUp(win, units);
      const manager = win.gZenWorkspaces;
      const selected = win.gBrowser.selectedTab;
      const pinned = manager.workspaceElement(space).pinnedTabsContainer;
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

  /** What moved here that's still in Workspaces, for Settings. Anything
   * you've since put somewhere else is already where you want it. */
  async review(win) {
    const space = this.aiSpace(win);
    if (!space) return [];
    return [...(await records()).values()].flatMap(item => {
      const unit = win.document.getElementById(item.id);
      if (!unit?.isZenFolder || unit.closest("zen-workspace")?.id !== space || unit.group?.isZenFolder) return [];
      return [{ id: item.id, label: String(unit.label ?? ""), from: item.parentLabel ?? null, savedAt: item.savedAt, workspaces: (item.workspaces ?? []).length }];
    });
  },

  /** Puts the chosen ones back beside what they were next to. Each still
   * counts as moved once, so Lima won't move it again. */
  async restore(win, ids) {
    const space = this.aiSpace(win);
    const movable = new Set((await this.review(win)).map(item => item.id));
    const saved = await records();
    const manager = win.gZenWorkspaces;
    const selected = win.gBrowser.selectedTab;
    const restored = [];
    for (const id of new Set(ids)) {
      const item = saved.get(id);
      const unit = win.document.getElementById(id);
      if (!space || !item || !movable.has(id) || !unit?.isZenFolder) continue;
      const parent = item.parent && win.document.getElementById(item.parent);
      const folder = parent?.isZenFolder && !parent.closest(WORKSPACE) && parent.closest("zen-workspace")?.id !== space &&
        win.gZenFolders.canDropElement(unit, parent.groupContainer.querySelector(".tabbrowser-tab") ?? parent) ? parent : null;
      const other = manager.getWorkspaces().filter(entry => entry.uuid !== space);
      const target = folder?.closest("zen-workspace")?.id ?? (other.find(entry => entry.uuid === item.space) ?? other[0])?.uuid;
      const container = folder?.groupContainer ?? manager.workspaceElement(target)?.pinnedTabsContainer;
      if (!container) continue;
      preserveFolderDisclosure(folder, () => place(unit, container, item));
      win.gZenFolders.changeFolderToSpace(unit, target, { hasDndSwitch: true });
      for (const node of [unit, ...unit.querySelectorAll("zen-folder, .tabbrowser-tab")]) node.setAttribute("zen-workspace-id", target);
      remember(item.workspaces ?? []);
      restored.push({ unit, target });
    }
    if (restored.length) {
      win.gBrowser.tabContainer._invalidateCachedTabs();
      // The sidebar follows the page you're on.
      const own = restored.find(({ unit }) => unit.contains(selected));
      if (own) await manager.changeWorkspaceWithID(own.target);
      win.limaRelayoutFolders?.();
    }
    return restored.length;
  },
};
