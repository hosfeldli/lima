/* One-time conversion of saved workspace records and live folders. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { flattenSidebar } from "resource://lima/LimaSidebarLayout.sys.mjs";
import { folderIconURL, setFolderColor, setFolderIcon } from "resource://lima/LimaFolderIcons.sys.mjs";
import { putAt } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionSaver: "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

const WORKSPACE_MAP = "lima.workspaces.sidebar";
const IMPORT_ROOT = "lima.workspaces.bookmarkRoot";
const IMPORT_MAP = "lima.migration.workspaceFolderMap";
const COMPLETE = "lima.migration.workspaceFoldersComplete";
const folders = ["lima-workspace", "lima-agent", "lima-agents", "lima-agents-done", "lima-companion-task", "lima-tabs",
  "lima-tabs-of", "lima-tab-folder", "lima-images", "lima-layout", "lima-status", "lima-motion", "lima-chat-selected", "lima-attention"];
const tabs = ["lima-workspace", "lima-ai", "lima-workspace-chat", "lima-helper-chat", "lima-status", "lima-motion"];
const values = ["lima-workspace", "lima-filed-as", "lima-shared-with"];

let importing;

function objectPref(name) {
  try { return JSON.parse(Services.prefs.getStringPref(name, "{}")) ?? {}; }
  catch { return {}; }
}

function importURL(raw, { webOnly = false } = {}) {
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
    if (!webOnly && url.protocol === "about:" && url.pathname === "lima" &&
        (url.searchParams.has("note") || url.searchParams.get("view") === "image")) return url.href;
  } catch {}
  return null;
}

function currentWindows() {
  return lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .filter(win => !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && !win.closed && !win.limaMini && win.gBrowser && LimaZen.activeSpace(win));
}

function newFolder(win, name, parent, collapsed) {
  const space = parent?.closest("zen-workspace")?.id ?? LimaZen.activeSpaceId(win);
  const folder = win.gZenFolders.createFolder([], { label: name, collapsed, workspaceId: space });
  if (!folder) throw new Error("Could not create a folder for the imported tabs.");
  if (parent) putAt(win, folder, { parent: parent.id, space, pinned: true, before: [], after: [] });
  return folder;
}

function addSavedTabs(win, folder, workspace, record) {
  const added = [];
  const present = new Set([...folder.tabs].map(tab => importURL(tabURL(tab))).filter(Boolean));
  const root = win.document.getElementById(record?.tabs);
  const tabFolder = root?.isZenFolder && folder.contains(root) ? root : folder;
  const paths = new Map([["", tabFolder]]);
  const styles = new Map((workspace.tabFolderStyles ?? []).map(style => [style.path, style]));
  function at(path = "") {
    const name = path.split("/").filter(Boolean).join("/");
    if (paths.has(name)) return paths.get(name);
    const pieces = name.split("/");
    const label = pieces.pop();
    const parent = at(pieces.join("/"));
    const oldID = record?.tabFolders?.[name];
    const previous = oldID && win.document.getElementById(oldID);
    const existing = previous?.isZenFolder && parent.contains(previous) ? previous :
      [...parent.groupContainer.children].find(node => node.isZenFolder && node.label === label);
    const style = styles.get(name);
    const child = existing ?? newFolder(win, label, parent, style?.collapsed === true);
    if (!existing && style?.icon) setFolderIcon(win, child, folderIconURL(style.icon));
    paths.set(name, child);
    return child;
  }
  for (const style of styles.values()) at(style.path);
  for (const saved of workspace.tabs ?? []) {
    const url = importURL(saved.url);
    if (!url || present.has(url)) continue;
    const target = at(saved.folder ?? "");
    const tab = win.gBrowser.addTab(url, { inBackground: true, createLazyBrowser: true, skipAnimation: true,
      lazyTabTitle: saved.label || saved.title, triggeringPrincipal: url.startsWith("about:") ? Services.scriptSecurityManager.getSystemPrincipal() :
        Services.scriptSecurityManager.createNullPrincipal({}) });
    putAt(win, tab, { parent: target.id, space: target.closest("zen-workspace")?.id, pinned: true, before: [], after: [] });
    added.push(tab);
    present.add(url);
  }
  return added;
}

async function bookmarkFolder(parentGuid, name, preferred, used = new Set()) {
  const { bookmarks } = lazy.PlacesUtils;
  const existing = preferred && await bookmarks.fetch(preferred);
  if (existing?.type === bookmarks.TYPE_FOLDER) return existing.guid;
  let known;
  await bookmarks.fetch({ parentGuid }, item => {
    if (!known && item.type === bookmarks.TYPE_FOLDER && item.title === name && !used.has(item.guid)) known = item.guid;
  });
  return known ?? (await bookmarks.insert({ parentGuid, type: bookmarks.TYPE_FOLDER, title: name })).guid;
}

async function importBookmarks(workspace, record, used) {
  if (workspace.parentID) return;
  const pages = workspace.pages;
  if (!(workspace.bookmarks?.length || pages.length)) return;
  const { bookmarks } = lazy.PlacesUtils;
  const root = await bookmarkFolder(bookmarks.menuGuid, "Imported Workspace Bookmarks", Services.prefs.getStringPref(IMPORT_ROOT, ""));
  Services.prefs.setStringPref(IMPORT_ROOT, root);
  const target = await bookmarkFolder(root, workspace.name, record?.bookmarks, used);
  used.add(target);
  const paths = new Map([["", target]]);
  const known = new Set();
  for (const entry of [...workspace.bookmarks ?? [], ...pages.map(link => ({ url: link.reference, title: link.title }))]) {
    const url = importURL(entry.url, { webOnly: true });
    if (!url) continue;
    let parentGuid = target;
    let path = "";
    for (const name of (entry.folder ?? "").split("/").filter(Boolean)) {
      path = path ? path + "/" + name : name;
      if (!paths.has(path)) paths.set(path, await bookmarkFolder(parentGuid, name));
      parentGuid = paths.get(path);
    }
    if (!entry.folder && known.has(url)) continue;
    known.add(url);
    let exists = false;
    await bookmarks.fetch({ parentGuid }, item => { exists ||= item.url?.href === url; });
    if (!exists) await bookmarks.insert({ parentGuid, url, title: entry.title || new URL(url).hostname });
  }
  return target;
}

function ordinaryRows(win) {
  for (const folder of win.document.querySelectorAll("zen-folder")) {
    for (const name of folders) folder.removeAttribute(name);
    folder.querySelector(":scope > .tab-group-label-container .lima-workspace-disclosure")?.remove();
    folder.querySelector(":scope > .lima-workspace-extras")?.remove();
  }
  for (const tab of LimaZen.allTabs(win)) {
    for (const name of tabs) tab.removeAttribute(name);
    for (const key of values) {
      if (lazy.SessionStore.getCustomTabValue(tab, key)) lazy.SessionStore.deleteCustomTabValue(tab, key);
    }
  }
  win.limaRelayoutFolders?.();
}

async function migrate(win) {
  await flattenSidebar(win);
  if (win.closed) return;
  if (Services.prefs.getBoolPref(COMPLETE, false)) {
    ordinaryRows(win);
    return;
  }
  const workspaces = await LimaBridge.request("migration.workspaceFolders");
  if (win.closed) return;
  const old = objectPref(WORKSPACE_MAP);
  const seeded = objectPref(IMPORT_MAP);
  const allWindows = [...new Set([win, ...currentWindows()])];
  const imported = new Map();
  const newTabs = [];
  const reserved = new Set(Object.values(old).map(entry => entry?.bookmarks).filter(Boolean));
  const remaining = new Map(workspaces.map(workspace => [workspace.id, workspace]));
  while (remaining.size) {
    // Parent layout first. A damaged parent reference can be imported at the top level.
    const workspace = [...remaining.values()].find(item => !remaining.has(item.parentID)) ?? remaining.values().next().value;
    const id = workspace.id;
    const record = { ...old[id], ...seeded[id] };
    const existing = allWindows.map(window => {
      const previous = record.folder && window.document.getElementById(record.folder);
      return previous?.isZenFolder ? previous : [...window.document.querySelectorAll("zen-folder[lima-workspace]")]
        .find(folder => folder.getAttribute("lima-workspace") === id);
    }).find(Boolean);
    const parent = imported.get(workspace.parentID);
    const owner = existing?.documentGlobal ?? parent?.documentGlobal ?? win;
    const folder = existing ?? newFolder(owner, workspace.name, parent, true);
    imported.set(id, folder);
    const color = Services.prefs.getStringPref(`lima.sidebar.workspace.${encodeURIComponent(id)}.color`, "");
    if (color && !Services.prefs.prefHasUserValue(`lima.folders.color.${encodeURIComponent(folder.id)}`)) setFolderColor(folder, color);
    seeded[id] = { ...record, folder: folder.id };
    Services.prefs.setStringPref(IMPORT_MAP, JSON.stringify(seeded));
    newTabs.push(...addSavedTabs(owner, folder, workspace, record));
    const bookmark = await importBookmarks(workspace, record, reserved);
    if (bookmark) seeded[id].bookmarks = bookmark;
    Services.prefs.setStringPref(IMPORT_MAP, JSON.stringify(seeded));
    remaining.delete(id);
  }
  for (const window of allWindows) if (!window.closed) ordinaryRows(window);
  if (imported.size) {
    const profileFile = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
    const folderIDs = [...imported.values()].map(folder => folder.id);
    // The session keys tabs by Zen's sync ID, which Zen may not have assigned
    // to a tab opened a moment ago. Without one the tab is saved unkeyed and
    // the check below never finds it, however the workspaces were ordered.
    const tabIDs = newTabs.filter(tab => !tab.closing).map(tab => LimaZen.tabSyncId(tab.documentGlobal, tab));
    if (tabIDs.includes(null)) throw new Error("An imported tab has no Zen sync ID. Lima will retry.");
    Services.prefs.savePrefFile(null);
    await lazy.SessionSaver.run();
    let saved = false;
    for (let attempt = 0; attempt < 40 && !saved && !win.closed; attempt++) {
      const session = await IOUtils.readJSON(profileFile, { decompress: true }).catch(() => null);
      const persisted = new Set(session?.folders?.map(folder => folder.id));
      const persistedTabs = new Set(session?.tabs?.map(tab => tab.zenSyncId));
      saved = folderIDs.every(id => persisted.has(id)) && tabIDs.every(id => persistedTabs.has(id));
      if (!saved) await new Promise(resolve => lazy.setTimeout(resolve, 250));
    }
    if (!saved) throw new Error("The imported folders have not been saved. Lima will retry.");
  }
  // The saved objects remain read-only for export of older files and conversations.
  Services.prefs.setBoolPref(COMPLETE, true);
  Services.prefs.savePrefFile(null);
}

export async function migrateWorkspaceFolders(win) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  if (importing) {
    await importing;
    await flattenSidebar(win);
    if (!win.closed) ordinaryRows(win);
    return;
  }
  importing = migrate(win).finally(() => { importing = null; });
  await importing;
}
