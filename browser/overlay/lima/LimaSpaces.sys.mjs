/* Browse, for your tabs and folders, and Workspaces, where AI workspaces live.
 *
 * Both are ordinary Zen Spaces. Agents can still work with your tabs when you
 * ask, but a new workspace always starts in the AI Space. Ones made before
 * it existed move only if you choose, in a review Lima opens once
 * (about:lima?view=layout, also in Settings → Sidebar).
 * Both always exist: Settings → Sidebar → Show Spaces controls only adds
 * Zen's controls for making more. */

import { preserveFolderDisclosure } from "resource://lima/LimaFolderDisclosure.sys.mjs";
import { moveRow, placeOf, putAt } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { whyAsk } from "resource://lima/ui/layout-review.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  SessionSaver: "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

const AI_PREF = "lima.spaces.ai";
const MOVED_PREF = "lima.spaces.movedWorkspaces";
const WORKSPACE = "zen-folder[lima-workspace]:not([lima-agent])";
/** Whether the review was shown: "" (no), "shown", "later" or "done". */
const REVIEW_PREF = "lima.spaces.review";
export const REVIEW_PAGE = "about:lima?view=layout";
const AI_ICON = "resource://lima-ui/icons/menu/workspace.svg";
let preparing = null;
let moving = false;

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
  const record = { version: 2, savedAt: Date.now(), state: "moving", moved: [...units].map(describe) };
  await IOUtils.writeJSON(path, record, { tmpPath: `${path}.tmp`, flush: true });
  return { path, record };
}

async function backupFiles() {
  return (await IOUtils.getChildren(PathUtils.profileDir)).map(path => [path, Number(BACKUP.exec(PathUtils.filename(path))?.[1])])
    .filter(([, at]) => at).sort((a, b) => b[1] - a[1]).map(([path]) => path);
}

/** Everything that was moved, the newest record first. One record that can't
 * be read doesn't hide the others. */
async function records() {
  const found = new Map();
  for (const path of await backupFiles()) {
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

const topLevel = space => ({ parent: null, space, pinned: true, before: [], after: [] });

/** Workspaces outside the AI Space that haven't moved before. */
function waiting(win, space) {
  const done = moved();
  return [...win.document.querySelectorAll(WORKSPACE)].filter(folder => !folder.group?.closest?.("zen-folder[lima-workspace]") &&
    !done.has(folder.getAttribute("lima-workspace")) && folder.closest("zen-workspace") && folder.closest("zen-workspace").id !== space);
}

const workspacesIn = unit => [unit, ...unit.querySelectorAll(WORKSPACE)].filter(node => node.matches(WORKSPACE));

/** Moves units whose places are already saved. The record says "moving" until
 * the new places are saved too, so a crash part-way through can be finished
 * at the next start. These are the same folders, so nothing is duplicated. */
async function moveUnits(win, space, units, { path, record }) {
  const manager = win.gZenWorkspaces;
  const selected = win.gBrowser.selectedTab;
  const finished = [];
  let failure = null;
  for (const unit of units) {
    const from = unit.closest("zen-workspace")?.id;
    const before = placeOf(unit);
    try {
      win.gZenFolders.changeFolderToSpace(unit, space, { hasDndSwitch: true });
      putAt(win, unit, topLevel(space));
      finished.push(unit);
    } catch (error) {
      failure = error;
      log(`move: ${error}`);
      // Zen may have changed its Space already, so put it back.
      try {
        if (unit.getAttribute("zen-workspace-id") !== from) win.gZenFolders.changeFolderToSpace(unit, from, { hasDndSwitch: true });
        putAt(win, unit, before);
      } catch (undo) { log(`move back: ${undo}`); }
      if (unit.closest("zen-workspace")?.id === space) finished.push(unit);
    }
  }
  win.gBrowser.tabContainer._invalidateCachedTabs();
  // If you're looking at a page that moved, the sidebar follows it.
  if (finished.some(unit => unit.contains(selected))) await manager.changeWorkspaceWithID(space);
  win.limaRelayoutFolders?.();
  let saved = false;
  try {
    await lazy.SessionSaver.run();
    // Zen's own file is written alongside, with nothing to wait for.
    await new Promise(resolve => win.setTimeout(resolve, 1500));
    saved = true;
  } catch (error) { log(`save: ${error}`); }
  // If the session couldn't be saved, a crash could still lose the move, so
  // it stays "moving" and unremembered, and the next start finishes it (or
  // finds it already there). One that failed and went back isn't retried: it
  // waits in the review.
  if (saved) {
    remember(finished.flatMap(workspacesIn).map(node => node.getAttribute("lima-workspace")));
    Services.prefs.savePrefFile(null);
  }
  const kept = record.moved.filter(item => finished.some(unit => unit.id === item.id));
  await IOUtils.writeJSON(path, { ...record, ...(saved ? { state: "done" } : { moved: kept }) }, { tmpPath: `${path}.tmp`, flush: true })
    .catch(error => log(`backup: ${error}`));
  Services.obs.notifyObservers(null, "lima-spaces-changed");
  log(`moved ${finished.length} of ${units.length} to the AI Space`);
  if (failure) throw new Error(finished.length < units.length
    ? `${units.length - finished.length} of ${units.length} couldn’t be moved, so they’re back where they were: ${failure.message ?? failure}`
    : `Everything moved, but something may be out of order: ${failure.message ?? failure}`);
  return finished.length;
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
      // Lima may have closed after making it but before noting its ID.
      const space = manager.getWorkspaces().find(item => item.name === "Workspaces" && item.icon === AI_ICON) ??
        await manager.createAndSaveWorkspace("Workspaces", AI_ICON, true);
      if (!space) return;
      for (let tries = 0; tries < 50 && !manager.workspaceElement(space.uuid); tries++) {
        await new Promise(resolve => win.setTimeout(resolve, 100));
      }
      if (!manager.workspaceElement(space.uuid)) throw new Error("Zen didn't show the new Space.");
      Services.prefs.setStringPref(AI_PREF, space.uuid);
      Services.prefs.savePrefFile(null);
      Services.obs.notifyObservers(null, "lima-spaces-changed");
    })().finally(() => { preparing = null; });
    await preparing;
    return this.aiSpace(win);
  },

  /** A workspace made in the AI Space needs no move later. */
  placed(id) {
    if (!moved().has(id)) remember([id]);
  },

  /** What could move to the AI Space, and where each thing is. The ones with
   * a `reason` aren't clear, and stay unless you choose them. */
  plan(win) {
    const space = this.aiSpace(win);
    if (!space || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return [];
    const others = win.gZenWorkspaces.getWorkspaces().filter(item => item.uuid !== space);
    const browse = Services.prefs.getStringPref("lima.sidebar.container", "");
    const main = others.find(item => item.uuid === browse) ?? others[0];
    return [...new Set(waiting(win, space).map(unitFor))].map(unit => {
      const parent = unit.group?.isZenFolder ? unit.group : null;
      const own = others.find(item => item.uuid === unit.closest("zen-workspace")?.id);
      const spaceName = own?.name ?? null;
      const ownFolders = [...unit.querySelectorAll("zen-folder")].filter(folder => !folder.closest("zen-folder[lima-workspace]") && !folder.querySelector(WORKSPACE)).length;
      const where = { parentLabel: parent ? String(parent.label ?? "") : null, ownFolders, spaceName, mainSpace: own === main };
      return { id: unit.id, label: String(unit.label ?? ""), folder: !unit.matches(WORKSPACE), ...where, reason: whyAsk(where),
        workspaces: workspacesIn(unit).map(node => String(node.label ?? "")) };
    });
  },

  /** Once Lima has shown every workspace: finishes a move that a crash
   * interrupted, then opens the review, once, if there's anything in it.
   * Nothing moves unless you choose it. A new profile never sees it. */
  async offer(win) {
    const space = this.aiSpace(win);
    if (!space || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return false;
    await this.recover(win).catch(error => log(`recover: ${error}`));
    // Already there: an earlier version moved these, or you did.
    const there = [...win.document.getElementById(space)?.querySelectorAll(WORKSPACE) ?? []].map(node => node.getAttribute("lima-workspace"));
    if (there.some(id => !moved().has(id))) remember(there);
    if (Services.prefs.getStringPref(REVIEW_PREF, "") || !this.plan(win).length) return false;
    Services.prefs.setStringPref(REVIEW_PREF, "shown");
    Services.prefs.savePrefFile(null);
    // The walkthrough keeps the window, with the review ready behind it.
    const background = /^about:lima\?view=welcome/.test(win.gBrowser.selectedBrowser.currentURI.spec);
    lazy.LimaTabs.openOrFocus(win, REVIEW_PAGE, { background });
    return true;
  },

  /** Finishes a move you chose, if Lima stopped before it was saved. */
  async recover(win) {
    const space = this.aiSpace(win);
    if (!space || moving) return 0;
    moving = true;
    try {
      let finished = 0;
      for (const path of await backupFiles()) {
        const record = await IOUtils.readJSON(path).catch(() => null);
        if (record?.version !== 2 || record.state !== "moving" || !Array.isArray(record.moved)) continue;
        const open = new Map(this.plan(win).map(item => [item.id, item]));
        const same = item => {
          const unit = win.document.getElementById(item.id);
          return open.has(item.id) && JSON.stringify(workspacesIn(unit).map(node => node.getAttribute("lima-workspace")).sort()) === JSON.stringify([...item.workspaces ?? []].sort());
        };
        // Anything that no longer matches what you chose waits for the review.
        const units = record.moved.filter(same).map(item => win.document.getElementById(item.id));
        finished += await moveUnits(win, space, units, { path, record });
      }
      return finished;
    } finally { moving = false; }
  },

  /** Moves the things you chose. Their places are saved first, and if that
   * fails nothing moves. Each is checked again, so choosing something that
   * has since moved (here or in another window) does nothing. */
  async move(win, ids) {
    const space = this.aiSpace(win);
    if (!space || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Workspaces isn’t ready yet. Try again in a moment.");
    if (moving) throw new Error("Lima is already moving workspaces.");
    moving = true;
    try {
      const chosen = new Set(ids);
      const units = () => this.plan(win).filter(item => chosen.has(item.id)).map(item => win.document.getElementById(item.id));
      let count = 0;
      if (units().length) {
        let saved;
        try { saved = await backUp(win, units()); } catch (error) {
          throw new Error(`Nothing moved, because Lima couldn’t save where things are now. ${error.message ?? error}`);
        }
        const recorded = new Set(saved.record.moved.map(item => item.id));
        count = await moveUnits(win, space, units().filter(unit => recorded.has(unit.id)), saved);
      }
      Services.prefs.setStringPref(REVIEW_PREF, "done");
      return count;
    } finally { moving = false; }
  },

  /** Not now. Everything stays and works where it is. Lima won't ask again,
   * and the review stays in Settings → Sidebar. */
  later() {
    Services.prefs.setStringPref(REVIEW_PREF, "later");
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
      win.gZenFolders.changeFolderToSpace(unit, target, { hasDndSwitch: true });
      for (const node of [unit, ...unit.querySelectorAll("zen-folder, .tabbrowser-tab")]) node.setAttribute("zen-workspace-id", target);
      preserveFolderDisclosure(folder, () => moveRow(win, unit, () => place(unit, container, item)));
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
