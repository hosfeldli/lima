/* Zen stores its tabs in internal containers. Present one Browse sidebar in
 * Lima; the Workspaces space (LimaSpaces) is never merged into it. */
import { LimaSpaces } from "resource://lima/LimaSpaces.sys.mjs";
import { preserveSpaceLayout } from "resource://lima/LimaSidebarSpaces.sys.mjs";

const installed = new WeakSet();
const visiblePins = new WeakSet();

export function disableSpaceRouting() {
  const { gZenSpaceRoutingManager } = ChromeUtils.importESModule(
    "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs");
  // Keep saved rules on disk. Old space targets should never move a new tab
  // out of Lima's sidebar, even during startup or external navigation.
  gZenSpaceRoutingManager.routeUri = (_url, options) =>
    options?.fromExternal && gZenSpaceRoutingManager.getDefaultExternalRoute() === "little-window"
      ? "little-window" : "most-recent-space";
}

export async function flattenSidebar(win) {
  const manager = win.gZenWorkspaces;
  if (!manager) return;
  await win.gZenStartup?.promiseInitialized;
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  await SessionStore.promiseInitialized;
  if (win.closed) return;

  if (!installed.has(win)) {
    installed.add(win);
    win.document.addEventListener("command", event => {
      const command = event.target.getAttribute?.("command") || event.target.id;
      const enabled = win.document.documentElement.hasAttribute("lima-spaces");
      if (command === "cmd_zenOpenSpaceRoutingSettings" || (!enabled &&
          /^cmd_zen(?:Workspace(?:Forward|Backward|Switch\d+)|OpenWorkspaceCreation|ManageWorkspaces|ChangeWorkspaceTab)$/.test(command))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  if (preserveSpaceLayout()) return;
  const stored = Services.prefs.getStringPref("lima.sidebar.container", "");
  const ai = LimaSpaces.aiSpace(win);
  const id = stored !== ai && manager.workspaceElement(stored) ? stored
    : manager.activeWorkspace !== ai ? manager.activeWorkspace
    : manager.getWorkspaces().find(space => space.uuid !== ai)?.uuid;
  if (id !== manager.activeWorkspace && manager.activeWorkspace !== ai) await manager.changeWorkspaceWithID(id);
  if (!id || win.closed || preserveSpaceLayout()) return;
  Services.prefs.setStringPref("lima.sidebar.container", id);
  const active = manager.workspaceElement(id);
  if (active?.collapsiblePins && !visiblePins.has(active)) {
    visiblePins.add(active);
    const expand = () => {
      if (!win.document.documentElement.hasAttribute("lima-spaces") && active.hasCollapsedPinnedTabs) active.collapsiblePins.collapsed = false;
    };
    expand();
    // Zen reapplies the saved collapse state in a deferred restore callback.
    const restore = new win.MutationObserver(expand);
    restore.observe(active, { attributes: true, attributeFilter: ["collapsedpinnedtabs"] });
    win.addEventListener("unload", () => restore.disconnect(), { once: true });
  }
  const pinned = active?.pinnedTabsContainer;
  if (!pinned) return;
  const tabs = [...manager.allStoredTabs].filter(tab =>
    !tab.closing && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab") &&
    tab.getAttribute("zen-workspace-id") && tab.getAttribute("zen-workspace-id") !== id &&
    tab.getAttribute("zen-workspace-id") !== ai);
  const folders = new Set(manager.getWorkspaces().filter(space => space.uuid !== id && space.uuid !== ai).flatMap(space =>
    [...(manager.workspaceElement(space.uuid)?.pinnedTabsContainer?.children ?? [])].filter(item => item.isZenFolder)));
  const ungrouped = [];
  for (const tab of tabs) {
    let group = tab.group;
    while (group?.group?.isZenFolder) group = group.group;
    if (group?.isZenFolder) folders.add(group);
    else ungrouped.push(tab);
  }
  for (const folder of folders) {
    if (folder.parentElement === pinned) continue;
    pinned.insertBefore(folder, pinned.lastChild);
    win.gZenFolders.changeFolderToSpace(folder, id, { hasDndSwitch: true });
  }
  if (ungrouped.length) manager.moveTabsToWorkspace(ungrouped, id);
  if (folders.size) win.gBrowser.tabContainer._invalidateCachedTabs();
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
