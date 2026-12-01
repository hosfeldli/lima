/* Where sidebar rows are, so a change can be undone exactly.
 *
 * A place names the Space, the folder or group, and the rows on each side by
 * ID, never by number or node: a number is wrong once anything else moves,
 * and a closed tab or removed folder comes back as a different node. */

import { preserveFolderDisclosure } from "resource://lima/LimaFolderDisclosure.sys.mjs";

/** A stable ID for a tab while it's open. Undo gives it to the tab again. */
export function tabId(tab) {
  if (!tab.limaId) tab.limaId = Services.uuid.generateUUID().toString().slice(1, -1);
  return tab.limaId;
}

const isTab = node => node?.localName === "tab";
const isGroup = node => !!node && (node.isZenFolder || node.localName === "tab-group");
const isRow = node => isGroup(node) || isTab(node) && !node.hasAttribute("zen-empty-tab") && !node.hasAttribute("zen-glance-tab");

export const rowKey = node => isGroup(node) ? `group:${node.id}` : `tab:${tabId(node)}`;

/** The folder or group a row is directly in. */
export const parentOf = node => isGroup(node.parentElement?.parentElement) ? node.parentElement.parentElement
  : isGroup(node.parentElement) ? node.parentElement : null;

/** What is directly inside a folder. */
export const contents = folder => [...(folder.groupContainer ?? folder).children].filter(node => isRow(node) && !node.closing);

export function placeOf(node) {
  const rows = [...node.parentElement.children].filter(isRow);
  const at = rows.indexOf(node);
  return {
    key: rowKey(node), parent: parentOf(node)?.id ?? null, space: node.getAttribute("zen-workspace-id"),
    pinned: isTab(node) ? node.pinned : !!node.isZenFolder,
    before: rows.slice(at + 1).map(rowKey), after: rows.slice(0, at).reverse().map(rowKey),
  };
}

/** Which container a row is in. Its order there doesn't matter: this is how
 * Undo can tell that you've since moved it somewhere else. */
export const whereabouts = node => JSON.stringify([parentOf(node)?.id ?? null, node.closest("zen-workspace")?.id ?? null, isTab(node) ? node.pinned : true]);

/** Every row in this window by key. */
export function rowsByKey(win) {
  const tabs = [...(win.gZenWorkspaces?.allStoredTabs ?? win.gBrowser.tabs)].filter(tab => !tab.closing && isRow(tab));
  return new Map([...tabs, ...win.document.querySelectorAll("zen-folder, tab-group")].filter(node => node.isConnected)
    .map(node => [rowKey(node), node]));
}

function container(win, place) {
  const parent = place.parent && win.document.getElementById(place.parent);
  if (isGroup(parent)) return { parent, node: parent.groupContainer ?? parent };
  const manager = win.gZenWorkspaces;
  const space = manager.workspaceElement(place.space) ?? manager.workspaceElement(manager.activeWorkspace);
  return { parent: null, node: place.pinned ? space.pinnedTabsContainer : space.tabsContainer };
}

/** Makes a move through Zen, so its other windows and the saved session
 * follow. Zen announces a folder's move only if its tab numbers changed, and
 * leaving a folder or crossing into the next Space can leave them the same. */
export function moveRow(win, node, insert) {
  let announced = !isGroup(node);
  const heard = () => { announced = true; };
  node.addEventListener("TabGroupMoved", heard);
  try { win.gBrowser.zenHandleTabMove(node, insert); } finally { node.removeEventListener("TabGroupMoved", heard); }
  if (!announced) node.dispatchEvent(new win.CustomEvent("TabGroupMoved", { bubbles: true }));
}

/** Puts a row in its place, between whichever of its neighbours are there.
 * If its folder is gone, it goes to the top level of its Space. */
export function putAt(win, node, place) {
  const { gBrowser } = win;
  if (isTab(node) && node.pinned !== place.pinned) {
    if (place.pinned) gBrowser.pinTab(node); else gBrowser.unpinTab(node);
  }
  const { parent, node: home } = container(win, place);
  if (node.contains(home)) throw new Error("A folder can't go inside itself.");
  const rows = new Map([...home.children].filter(row => isRow(row) && row !== node).map(row => [rowKey(row), row]));
  const next = place.before.map(key => rows.get(key)).find(Boolean);
  const previous = place.after.map(key => rows.get(key)).find(Boolean);
  const space = home.closest("zen-workspace")?.id;
  const insert = () => {
    for (const item of space ? [node, ...node.querySelectorAll("zen-folder, .tabbrowser-tab")] : []) item.setAttribute("zen-workspace-id", space);
    if (next) next.before(node);
    else if (previous) previous.after(node);
    else {
      const end = home.querySelector(":scope > :is(.pinned-tabs-container-separator, #tabbrowser-arrowscrollbox-periphery)");
      if (end) end.before(node); else home.append(node);
    }
  };
  preserveFolderDisclosure(parent?.isZenFolder ? parent : null, () => moveRow(win, node, insert));
}

/** Everything needed to make an empty folder, or a tab group, again. */
export function describeGroup(node) {
  return { id: node.id, label: String(node.label ?? ""), zen: !!node.isZenFolder, color: node.color, icon: node.isZenFolder ? node.iconURL : "",
    collapsed: node.collapsed, place: placeOf(node) };
}

/** Makes a folder again, with its ID, name, icon and open or closed state. */
export function remakeFolder(win, saved) {
  const folder = win.gZenFolders.createFolder([], { id: saved.id, label: saved.label, collapsed: saved.collapsed,
    workspaceId: container(win, saved.place).node.closest("zen-workspace")?.id });
  if (saved.icon) win.gZenFolders.setFolderUserIcon(folder, saved.icon);
  putAt(win, folder, saved.place);
  return folder;
}

/** Removes a folder only while nothing is in it. */
export async function removeEmptyFolder(win, folder) {
  if (!folder?.isConnected || contents(folder).length) return false;
  await folder.delete();
  // Zen removes it after a short animation, which nested folders can miss.
  for (let tries = 0; tries < 10 && folder.isConnected; tries++) await new Promise(resolve => win.setTimeout(resolve, 50));
  if (folder.isConnected && !contents(folder).length) {
    folder.remove();
    win.gBrowser.tabContainer._invalidateCachedTabs();
  }
  return !folder.isConnected;
}
